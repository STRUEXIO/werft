import { Hono } from 'hono';
import { identityProviderInput } from '@werft/contracts';
import { requireUser, type AppEnv } from '../../app/context.js';
import { parseJson } from '../../app/errors.js';
import { requireInstanceAdmin } from '../workspaces/policy.js';
import { providers } from './repository.js';
import { loginProviders, providerDto, saveProvider } from './service.js';

export const identity = new Hono<AppEnv>();
identity.get('/admin/identity-providers', async (c) => {
  requireInstanceAdmin(requireUser(c));
  return c.json({ items: (await providers()).map(providerDto) });
});
identity.put('/admin/identity-providers', async (c) => {
  const user = requireUser(c);
  requireInstanceAdmin(user);
  const result = await saveProvider(user, await parseJson(c, identityProviderInput));
  return c.json(result.body, result.status);
});
identity.get('/me/identity-providers', async (c) => c.json({ items: await loginProviders(requireUser(c).id) }));
