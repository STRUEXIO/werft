import { AsyncLocalStorage } from 'node:async_hooks';
import type { ProjectSnapshotDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { db, type Tx } from '../../platform/db/index.js';
import { currentRequest } from '../../platform/request.js';
import { FULL_ACCESS } from '../access/service.js';
import { requireProject } from './policy.js';
import { readSnapshot } from './service.js';

type Grant = Awaited<ReturnType<typeof requireProject>>;
interface SharedRead { result?: Promise<ProjectSnapshotDto> }
type Load = (tx: Tx, shared: SharedRead) => Promise<ProjectSnapshotDto | null>;
interface Batch {
  loads: Load[];
  results: Promise<PromiseSettledResult<ProjectSnapshotDto | null>[]>;
}

const waiting = new Map<string, Batch>();
const options = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

function unrestricted({ role, access }: Grant) {
  // Fail closed on new profile attributes, including user-specific task scopes.
  return role === 'member' && access.full && access.general && access.sees === FULL_ACCESS.sees &&
    Object.keys(access).every(key => Object.hasOwn(FULL_ACCESS, key));
}

function start(key: string): Batch {
  const loads: Load[] = [];
  const detach = () => {
    if (waiting.get(key)?.loads === loads) waiting.delete(key);
  };
  const results = db.transaction(async tx => {
    // Admit callers only while waiting for the connection, never after the first read.
    detach();
    const shared: SharedRead = {};
    return Promise.allSettled(loads.map(load => load(tx, shared)));
  }, options).finally(detach);
  const batch = { loads, results };
  waiting.set(key, batch);
  return batch;
}

export async function projectSnapshot(user: SessionUser, projectId: string): Promise<ProjectSnapshotDto> {
  const key = projectId + ':' + (currentRequest()?.lang ?? '');
  const batch = waiting.get(key) ?? start(key);
  // Preserve the caller's channel, preview and policy context inside the shared transaction.
  const load: Load = AsyncLocalStorage.bind(async (tx: Tx, shared: SharedRead) => {
    const grant = await requireProject(user, projectId, 'member', tx);
    const read = () => readSnapshot(tx, grant.project, grant.role, grant.access);
    if (batch.loads.length === 1) return read();
    // Restricted readers get a fresh transaction outside the batch.
    if (!unrestricted(grant)) return null;
    return shared.result ??= read();
  });
  const index = batch.loads.push(load) - 1;
  if (batch.loads.length === 16) waiting.delete(key);
  const result = (await batch.results)[index]!;
  if (result.status === 'rejected') throw result.reason;
  if (result.value) {
    if (batch.loads.length === 1) return result.value;
    // A membership may have changed while other readers finished.
    if (unrestricted(await requireProject(user, projectId))) return result.value;
  }
  return db.transaction(async tx => {
    const grant = await requireProject(user, projectId, 'member', tx);
    return readSnapshot(tx, grant.project, grant.role, grant.access);
  }, options);
}
