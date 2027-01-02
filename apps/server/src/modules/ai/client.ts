/*
 * F15 (ADR 0294): optional AI with an endpoint the instance administration chooses – OpenAI-compatible (OpenAI,
 * Mistral, Ollama, vLLM, LM Studio …), Azure OpenAI or the Claude API. No credits, no Werft service in between.
 * The address is set by the instance administration only, so a local model (http, internal network) is allowed.
 */
import { config } from '../../app/config.js';
import { AppError } from '../../app/errors.js';
import { unseal } from '../administration/vault.js';

export type AiKind = 'openai' | 'azure' | 'anthropic';
export interface AiConn {
  kind: AiKind;
  baseUrl: string;
  model: string;
  key: string | null;
}
/** ADR 0330: groups of functions with an optional model of their own (same endpoint and key) */
export type AiUse = 'assistant' | 'reading' | 'writing' | 'planning' | 'routine';
let conn: AiConn | null = null;
let models: Partial<Record<AiUse, string>> = {};
/** The connection for a group of functions: its own model if one is set, otherwise the default model */
export const aiConn = (use?: AiUse): AiConn | null => {
  if (!conn) return null;
  const m = use ? models[use]?.trim() : '';
  return m ? { ...conn, model: m } : conn;
};
export function applyAi(saved: { kind: AiKind; baseUrl: string; model: string; models?: Partial<Record<AiUse, string>>; keySealed: string | null } | null | undefined) {
  models = {};
  if (!saved) {
    conn = null;
    return;
  }
  try {
    conn = { kind: saved.kind, baseUrl: saved.baseUrl, model: saved.model, key: saved.keySealed ? unseal<string>(saved.keySealed) : null };
    models = Object.fromEntries(Object.entries(saved.models ?? {}).filter(([, v]) => typeof v === 'string' && v.trim())) as Partial<Record<AiUse, string>>;
  } catch {
    conn = null;
  }
}
export const normalizeAiBase = (raw: string) => {
  const u = new URL(raw.trim());
  if (u.username || u.password) throw new AppError(400, 'bad_request', 'Zugangsdaten gehören nicht in die Adresse.');
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new AppError(400, 'bad_request', 'Bitte eine http(s)-Adresse angeben.');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
};

export class AiError extends AppError {
  constructor(status: 409 | 502 | 504, message: string, readonly upstreamStatus?: number) {
    super(status, 'ai', message);
  }
}

/** Provider's own reason for a refusal (OpenAI/Azure/Claude put it in `error.message`) – short, never the request */
export function providerReason(raw: string): string {
  try {
    const j = JSON.parse(raw) as { error?: { message?: unknown } | string; message?: unknown };
    const m = typeof j.error === 'string' ? j.error : typeof j.error?.message === 'string' ? j.error.message : typeof j.message === 'string' ? j.message : '';
    return m.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-…').replace(/\s+/g, ' ').trim().slice(0, 240);
  } catch {
    return '';
  }
}

/**
 * Newer OpenAI models (reasoning models, GPT-5 and later) refuse `max_tokens` and any `temperature` but the default.
 * They want `max_completion_tokens`, which also covers the hidden reasoning – so the budget is larger.
 */
export function needsModernParams(status: number, reason: string): boolean {
  return status === 400 && /max_tokens|max_completion_tokens|temperature|unsupported (parameter|value)/i.test(reason);
}

/** Claude: the model refuses a sampling parameter (deprecated or not supported) */
export function dropsSampling(reason: string): boolean {
  return /\b(temperature|top_p|top_k)\b/i.test(reason);
}

function endpoint(c: AiConn) {
  let headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': `Werft/${config.version}` };
  if (c.kind === 'anthropic') return { url: `${c.baseUrl}/v1/messages`, headers: { ...headers, 'anthropic-version': '2023-06-01', ...(c.key ? { 'x-api-key': c.key } : {}) } };
  headers = { ...headers, ...(c.key ? (c.kind === 'azure' ? { 'api-key': c.key } : { authorization: `Bearer ${c.key}` }) : {}) };
  return { url: c.kind === 'azure' ? `${c.baseUrl}/chat/completions?api-version=2024-10-21` : `${c.baseUrl}/chat/completions`, headers };
}

/** ADR 0331: model names the endpoint offers (OpenAI-compatible and Claude: GET …/models; Azure has no such list) */
export async function listModels(c: Omit<AiConn, 'model'>): Promise<string[] | null> {
  if (c.kind === 'azure') return null;
  const base: Record<string, string> = { 'user-agent': `Werft/${config.version}` };
  const url = c.kind === 'anthropic' ? `${c.baseUrl}/v1/models?limit=1000` : `${c.baseUrl}/models`;
  const headers = c.kind === 'anthropic' ? { ...base, 'anthropic-version': '2023-06-01', ...(c.key ? { 'x-api-key': c.key } : {}) } : { ...base, ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) };
  let res: Response;
  try {
    res = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new AiError((e as Error).name === 'TimeoutError' ? 504 : 502, 'Die KI-Schnittstelle ist nicht erreichbar.');
  }
  if (res.status === 401 || res.status === 403) throw new AiError(502, 'Die KI-Schnittstelle lehnt den Zugang ab – bitte Schlüssel in der Verwaltung prüfen.', res.status);
  if (!res.ok) {
    const reason = providerReason(await res.text().catch(() => ''));
    throw new AiError(502, reason ? `Die KI-Schnittstelle antwortet mit Fehler ${res.status}: ${reason}` : `Die KI-Schnittstelle antwortet mit Fehler ${res.status}.`);
  }
  const data = (await res.json().catch(() => null)) as { data?: { id?: unknown }[]; models?: { name?: unknown; model?: unknown }[] } | null;
  // OpenAI/Claude: data[].id; Ollama (own API): models[].name
  const ids = [...(data?.data ?? []).map((m) => m.id), ...(data?.models ?? []).map((m) => m.model ?? m.name)];
  return ids.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 120).slice(0, 500);
}

/** ADR 0319: the provider does not take tool definitions (many local models) – callers fall back to a plain search */
export class AiNoTools extends Error {}

/** One request with the shared error handling (0.306.1: retry with the parameters newer OpenAI models expect) */
async function request(c: AiConn, body: Record<string, unknown>, maxTokens: number, tools = false): Promise<unknown> {
  const { url, headers } = endpoint(c);
  const send = async (b: Record<string, unknown>) => {
    try {
      return await fetch(url, { method: 'POST', headers, body: JSON.stringify(b), redirect: 'error', signal: AbortSignal.timeout(180_000) });
    } catch (e) {
      throw new AiError((e as Error).name === 'TimeoutError' ? 504 : 502, 'Die KI-Schnittstelle ist nicht erreichbar.');
    }
  };
  let res = await send(body);
  // Newer Claude models reject sampling parameters ("`temperature` is deprecated for this model"): send again without
  // them. Claude keeps max_tokens – it is required there.
  if (res.status === 400 && c.kind === 'anthropic') {
    const reason = providerReason(await res.clone().text().catch(() => ''));
    if (dropsSampling(reason)) {
      const { temperature: _t, top_p: _p, top_k: _k, ...rest } = body;
      res = await send(rest);
    }
  }
  if (res.status === 400 && c.kind !== 'anthropic') {
    const reason = providerReason(await res.clone().text().catch(() => ''));
    if (needsModernParams(400, reason)) {
      const { max_tokens: _m, temperature: _t, ...rest } = body;
      res = await send({ ...rest, max_completion_tokens: Math.max(4000, maxTokens * 4) });
    }
  }
  if (tools && (res.status === 400 || res.status === 422 || res.status === 404)) {
    const reason = providerReason(await res.clone().text().catch(() => ''));
    if (/tool|function/i.test(reason)) throw new AiNoTools(reason);
  }
  if (res.status === 401 || res.status === 403) throw new AiError(502, 'Die KI-Schnittstelle lehnt den Zugang ab – bitte Schlüssel in der Verwaltung prüfen.', res.status);
  if (res.status === 429) {
    const reason = providerReason(await res.text().catch(() => ''));
    if (/quota|billing|credit/i.test(reason)) throw new AiError(502, `Beim KI-Dienst ist das Guthaben bzw. Kontingent aufgebraucht: ${reason}`, res.status);
    throw new AiError(502, 'Die KI-Schnittstelle ist gerade ausgelastet – bitte später noch einmal.', res.status);
  }
  if (!res.ok) {
    const reason = providerReason(await res.text().catch(() => ''));
    throw new AiError(502, reason ? `Die KI-Schnittstelle antwortet mit Fehler ${res.status}: ${reason}` : `Die KI-Schnittstelle antwortet mit Fehler ${res.status}.`);
  }
  return res.json().catch(() => null);
}

/** One completion: system + user message → text. Low temperature, bounded length, 120 s. */
export async function complete(system: string, userText: string, maxTokens = 900, c: AiConn | null = conn,
  onUsage?: (input: number, output: number) => Promise<void>): Promise<string> {
  if (!c) throw new AiError(409, 'Keine KI-Schnittstelle eingerichtet.');
  const body =
    c.kind === 'anthropic'
      ? { model: c.model, max_tokens: maxTokens, temperature: 0.2, system, messages: [{ role: 'user', content: userText }] }
      : { model: c.model, max_tokens: maxTokens, temperature: 0.2, messages: [{ role: 'system', content: system }, { role: 'user', content: userText }] };
  const data = (await request(c, body, maxTokens)) as { content?: { type: string; text?: string }[]; choices?: { message?: { content?: string } }[] } | null;
  if (onUsage) {
    const usage = (data as { usage?: Record<string, unknown> } | null)?.usage;
    const valid = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
    const input = c.kind === 'anthropic' ? usage?.input_tokens : usage?.prompt_tokens;
    const output = c.kind === 'anthropic' ? usage?.output_tokens : usage?.completion_tokens;
    if (valid(input) && valid(output)) await onUsage(input, output);
  }
  const text = c.kind === 'anthropic' ? (data?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('') : (data?.choices?.[0]?.message?.content ?? '');
  if (!text.trim()) throw new AiError(502, 'Die KI-Schnittstelle hat keine Antwort geliefert.');
  // callers cut their own results; task lists from long notes need room (ADR 0369)
  return text.trim().slice(0, 60_000);
}

/* ---------- ADR 0319: conversation with tools (assistant) ---------- */

export interface AiTool {
  name: string;
  description: string;
  /** JSON schema of the arguments */
  parameters: Record<string, unknown>;
}
export interface AiTurn {
  role: 'user' | 'assistant';
  text: string;
}

/**
 * Conversation with tools: the model may call tools (read only, run by Werft with the person's rights) up to
 * `maxRounds` times; then it has to answer. Returns the final text and how many tool calls ran.
 */
export async function converse(system: string, turns: AiTurn[], tools: AiTool[], run: (name: string, args: Record<string, unknown>) => Promise<string>, opts: { beforeRound?: () => Promise<void>; maxRounds?: number; maxTokens?: number; c?: AiConn | null } = {}): Promise<{ text: string; calls: number }> {
  const c = opts.c === undefined ? conn : opts.c;
  if (!c) throw new AiError(409, 'Keine KI-Schnittstelle eingerichtet.');
  // 0.371.5: room for longer answers (a one- to two-page summary needs ~3,000 tokens)
  const maxTokens = opts.maxTokens ?? 4000;
  const maxRounds = opts.maxRounds ?? 8;
  let calls = 0;
  const parse = (raw: unknown): Record<string, unknown> => {
    if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
    try {
      return JSON.parse(String(raw ?? '{}')) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  if (c.kind === 'anthropic') {
    type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown };
    const messages: { role: 'user' | 'assistant'; content: unknown }[] = turns.map((t) => ({ role: t.role, content: t.text }));
    const defs = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    for (let round = 0; ; round++) {
      if (round) await opts.beforeRound?.();
      const last = round >= maxRounds;
      // last round: tools stay defined (the history holds tool calls) but may not be used – the model has to answer
      const data = (await request(c, { model: c.model, max_tokens: maxTokens, temperature: 0.2, system, messages, tools: defs, ...(last ? { tool_choice: { type: 'none' } } : {}) }, maxTokens, true)) as { content?: Block[]; stop_reason?: string } | null;
      const blocks = data?.content ?? [];
      const uses = blocks.filter((b) => b.type === 'tool_use');
      if (!uses.length || last) {
        const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('').trim();
        if (!text) throw new AiError(502, data?.stop_reason === 'max_tokens' ? 'Die Antwort der KI war zu lang und wurde abgebrochen. Bitte frag nach einem kürzeren Ergebnis oder teil die Frage auf.' : 'Die KI-Schnittstelle hat keine Antwort geliefert.');
        return { text: text.slice(0, 20_000), calls };
      }
      messages.push({ role: 'assistant', content: blocks });
      const results: { type: string; tool_use_id?: string; content?: string; text?: string }[] = [];
      for (const u of uses) {
        calls++;
        results.push({ type: 'tool_result', tool_use_id: u.id, content: await run(u.name ?? '', parse(u.input)).catch((e: Error) => `Fehler: ${e.message}`) });
      }
      // before the last round: say it plainly, so the model writes its answer from what it found
      if (round + 1 >= maxRounds) results.push({ type: 'text', text: FINAL_NUDGE });
      messages.push({ role: 'user', content: results });
    }
  }
  type Call = { id: string; type: 'function'; function: { name: string; arguments: string } };
  const messages: Record<string, unknown>[] = [{ role: 'system', content: system }, ...turns.map((t) => ({ role: t.role, content: t.text }))];
  const defs = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
  for (let round = 0; ; round++) {
    if (round) await opts.beforeRound?.();
    const last = round >= maxRounds;
    const data = (await request(c, { model: c.model, max_tokens: maxTokens, temperature: 0.2, messages, tools: defs, tool_choice: last ? 'none' : 'auto' }, maxTokens, true)) as { choices?: { message?: { content?: string | null; tool_calls?: Call[] } }[] } | null;
    const msg = data?.choices?.[0]?.message;
    const toolCalls = msg?.tool_calls ?? [];
    if (!toolCalls.length || last) {
      const text = (msg?.content ?? '').trim();
      if (!text) throw new AiError(502, 'Die KI-Schnittstelle hat keine Antwort geliefert.');
      return { text: text.slice(0, 20_000), calls };
    }
    messages.push({ role: 'assistant', content: msg?.content ?? null, tool_calls: toolCalls });
    for (const tc of toolCalls) {
      calls++;
      messages.push({ role: 'tool', tool_call_id: tc.id, content: await run(tc.function.name, parse(tc.function.arguments)).catch((e: Error) => `Fehler: ${e.message}`) });
    }
    if (round + 1 >= maxRounds) messages.push({ role: 'user', content: FINAL_NUDGE });
  }
}

/** 0.371.5: the tool rounds are used up – answer now instead of searching further */
const FINAL_NUDGE = 'Keine weiteren Werkzeuge mehr: Antworte jetzt mit dem, was du gefunden hast, und sag, falls etwas fehlt.';
