import type { AgentModelId, AgentRunnerStatus } from '../../src/types/strata';
import { RUNNERS } from '../../src/lib/runners';
import { MODEL_CATALOG, modelLabel } from '../../src/lib/models';
import { AI_PROVIDERS, type AiProvider, type AuthService } from '../auth/oauth';
import { actingMember } from '../access/acting';
import type { Config } from '../config';
import { streamLines, tidyCopy } from '../util';

export type Backend = AgentRunnerStatus['backend'];

/** Errors that mean "this account is out of quota", as worded by the CLIs and APIs. */
export const LIMIT_RE = /usage limit|rate limit|rate_limit|quota|insufficient_quota|credit balance|\b429\b/i;

/** One way to run a model: a specific account, or the environment fallback. */
interface Candidate {
  backend: Backend;
  accountId?: string;
  apiKey?: string;
  env?: Record<string, string>;
}

const providerFor = (id: AgentModelId): AiProvider => (id === 'codex' ? 'codex' : id === 'gemini' ? 'gemini' : 'claude');
const CLI_BACKEND: Record<AiProvider, Backend> = { claude: 'claude-cli', codex: 'codex-cli', gemini: 'gemini-cli' };
const API_BACKEND: Record<AiProvider, Backend> = { claude: 'anthropic-api', codex: 'openai-api', gemini: 'gemini-api' };

export interface RunRequest {
  runnerId: AgentModelId;
  prompt: string;
  /** Project context placed ahead of the prompt. */
  system?: string;
  /** `chat` is read-only; `task` may edit files inside `cwd` (an isolated worktree). */
  mode?: 'chat' | 'task';
  cwd?: string;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
  /** Used by the local fallback to produce a sensible offline answer. */
  fallback?: () => string;
}

export interface RunResult {
  text: string;
  backend: Backend;
  error?: string;
}

type FetchFn = typeof fetch;

const MODEL_ENV: Record<AgentModelId, { env: string; cli: string; api: string }> = {
  'claude-opus': { env: 'STRATA_CLAUDE_MODEL', cli: 'claude-opus-5-5', api: 'claude-opus-5-5' },
  fable: { env: 'STRATA_FABLE_MODEL', cli: 'claude-fable-5-2', api: 'claude-fable-5-2' },
  codex: { env: 'STRATA_CODEX_MODEL', cli: '', api: 'gpt-6.2-sol' },
  gemini: { env: 'STRATA_GEMINI_MODEL', cli: '', api: 'gemini-3.1-pro-preview' },
};

/** Parse one line of `claude -p --output-format stream-json` output. */
export function parseClaudeLine(line: string): { delta?: string; final?: string; error?: string } {
  let ev: Record<string, unknown>;
  try {
    ev = JSON.parse(line);
  } catch {
    return {};
  }
  if (ev.type === 'stream_event') {
    const inner = ev.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
    if (inner?.type === 'content_block_delta' && inner.delta?.type === 'text_delta') return { delta: inner.delta.text };
    return {};
  }
  if (ev.type === 'result') {
    if (ev.is_error) return { error: String(ev.result ?? 'Claude returned an error') };
    return { final: typeof ev.result === 'string' ? ev.result : undefined };
  }
  return {};
}

/** Parse one line of `codex exec --json` output (handles both current and older event shapes). */
export function parseCodexLine(line: string): { delta?: string; final?: string; error?: string } {
  let ev: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    ev = JSON.parse(line);
  } catch {
    return {};
  }
  const item = ev.item;
  if (ev.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') return { final: item.text };
  if (ev.type === 'error' || ev.type === 'turn.failed') return { error: String(ev.message ?? ev.error?.message ?? 'Codex failed') };
  const msg = ev.msg;
  if (msg?.type === 'agent_message_delta' && typeof msg.delta === 'string') return { delta: msg.delta };
  if (msg?.type === 'agent_message' && typeof msg.message === 'string') return { final: msg.message };
  return {};
}

/** Parse a server-sent-events stream body into `data:` payloads. */
async function* sse(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
}

/**
 * Runs Claude, Codex, Gemini and Fable inside Strata. Prefers a signed-in local CLI, then an
 * API key, then a deterministic local fallback so the workspace keeps working offline.
 */
export class Orchestrator {
  constructor(
    private auth: AuthService,
    private config: Config,
    private fetchFn: FetchFn = fetch,
    /** Models picked per provider in the model picker, keyed by runner id. */
    private prefs: () => Promise<Partial<Record<AgentModelId, string>>> = async () => ({})
  ) {}

  /** The picked model wins, then the env override, then the built-in default. Empty means the CLI default. */
  private async model(id: AgentModelId, kind: 'cli' | 'api') {
    if (id !== 'fable') {
      const picked = (await this.prefs())[id];
      if (picked) return picked;
    }
    return this.config.env[MODEL_ENV[id].env] || MODEL_ENV[id][kind];
  }

  private liveCache = new Map<AgentModelId, { at: number; ids: string[] }>();

  /** Ask the provider which models this key can use. Cached for ten minutes; empty without a key. */
  async liveModels(id: AgentModelId): Promise<string[]> {
    const hit = this.liveCache.get(id);
    if (hit && Date.now() - hit.at < 600_000) return hit.ids;
    if (this.config.runnerMode === 'local') return [];
    const provider = id === 'codex' ? 'codex' : id === 'gemini' ? 'gemini' : 'claude';
    const key = await this.auth.apiKey(provider).catch(() => undefined);
    if (!key) return [];
    let ids: string[] = [];
    try {
      const signal = AbortSignal.timeout(6000);
      if (provider === 'claude') {
        const r = await this.fetchFn('https://api.anthropic.com/v1/models?limit=100', { signal, headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
        if (r.ok) ids = ((await r.json()).data ?? []).map((m: { id: string }) => m.id);
      } else if (provider === 'codex') {
        const r = await this.fetchFn('https://api.openai.com/v1/models', { signal, headers: { authorization: `Bearer ${key}` } });
        if (r.ok)
          ids = ((await r.json()).data ?? [])
            .map((m: { id: string }) => m.id)
            .filter((m: string) => /^(gpt-|o\d|codex)/.test(m) && !/(audio|realtime|tts|transcribe|image|search|embedding|moderation)/.test(m))
            .sort()
            .reverse();
      } else {
        const r = await this.fetchFn('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { signal, headers: { 'x-goog-api-key': key } });
        if (r.ok)
          ids = ((await r.json()).models ?? [])
            .filter((m: { supportedGenerationMethods?: string[] }) => m.supportedGenerationMethods?.includes('generateContent'))
            .map((m: { name: string }) => m.name.replace(/^models\//, ''))
            .filter((m: string) => m.startsWith('gemini') && !/(embedding|tts|image|audio|live)/.test(m));
      }
    } catch {
      ids = [];
    }
    this.liveCache.set(id, { at: Date.now(), ids });
    return ids;
  }

  /** Every provider with its models (live list merged into the curated one) and the picked model. */
  async catalog() {
    return Promise.all(
      MODEL_CATALOG.map(async (p) => {
        const live = await this.liveModels(p.runnerId);
        const known = new Set(p.models.map((m) => m.id));
        const extra = live.filter((id) => !known.has(id)).map((id) => ({ id, label: modelLabel(id) }));
        const selected = (await this.model(p.runnerId, 'api')) || p.defaultModel;
        const custom = known.has(selected) || live.includes(selected) ? [] : [{ id: selected, label: modelLabel(selected), note: 'Custom' }];
        return { ...p, models: [...p.models, ...extra, ...custom], live: live.length > 0, selected };
      })
    );
  }

  /**
   * Accounts that can run `id` right now for the person asking: their own first, then shared
   * ones, then the server's own CLI login if nothing is shared, then the env key.
   */
  async candidates(id: AgentModelId, memberId = actingMember.getStore()?.id): Promise<Candidate[]> {
    if (this.config.runnerMode === 'local') return [];
    const provider = providerFor(id);
    const meta = AI_PROVIDERS[provider];
    const [accounts, cli] = await Promise.all([this.auth.usableAccounts(provider, memberId), this.auth.cli(meta.cli)]);
    const now = Date.now();
    const out: Candidate[] = [];
    for (const a of accounts) {
      if (a.limitedUntil && a.limitedUntil > now) continue;
      if (a.method === 'api-key' && a.apiKey) out.push({ backend: API_BACKEND[provider], accountId: a.id, apiKey: a.apiKey });
      else if (a.method === 'cli' && cli.ok) out.push({ backend: CLI_BACKEND[provider], accountId: a.id, env: a.configDir && meta.dirEnv ? { [meta.dirEnv]: a.configDir } : undefined });
      else if (a.method === 'token' && cli.ok && meta.tokenEnv && a.apiKey && a.configDir && meta.dirEnv)
        out.push({ backend: CLI_BACKEND[provider], accountId: a.id, env: { [meta.tokenEnv]: a.apiKey, [meta.dirEnv]: a.configDir } });
    }
    // Nothing shared yet: a CLI already signed in on this server still works for everyone.
    if (!accounts.some((a) => !a.memberId) && cli.ok) out.push({ backend: CLI_BACKEND[provider] });
    const envKey = this.config.env[meta.keyEnv];
    if (envKey) out.push({ backend: API_BACKEND[provider], apiKey: envKey });
    return out;
  }

  /** The runner as people see it: its static details named after the model it uses now. */
  async runner(id: AgentModelId) {
    const model = await this.model(id, 'api');
    return { ...RUNNERS[id], name: model ? modelLabel(model) : RUNNERS[id].name };
  }

  async runners(): Promise<AgentRunnerStatus[]> {
    const now = Date.now();
    return Promise.all(
      Object.values(RUNNERS).map(async (r) => {
        const [cands, accounts] = await Promise.all([this.candidates(r.id), this.auth.usableAccounts(providerFor(r.id))]);
        const limited = accounts.length > 0 && accounts.every((a) => a.limitedUntil && a.limitedUntil > now);
        const model = (await this.model(r.id, 'api')) || undefined;
        return { ...r, name: model ? modelLabel(model) : r.name, model, backend: cands[0]?.backend ?? 'local', available: cands.length > 0, accounts: cands.length, limited };
      })
    );
  }

  private exec(c: Candidate, req: RunRequest, prompt: string, push: (d: string) => void): Promise<{ final?: string; error?: string }> {
    switch (c.backend) {
      case 'claude-cli':
        return this.claudeCli(req, prompt, push, c.env);
      case 'codex-cli':
        return this.codexCli(req, prompt, push, c.env);
      case 'gemini-cli':
        return this.geminiCli(req, prompt, push, c.env);
      case 'anthropic-api':
        return this.anthropicApi(req, push, c.apiKey ?? '');
      case 'openai-api':
        return this.openaiApi(req, push, c.apiKey ?? '');
      case 'gemini-api':
        return this.geminiApi(req, push, c.apiKey ?? '');
      default:
        return Promise.resolve({ final: this.local(req) });
    }
  }

  async run(req: RunRequest): Promise<RunResult> {
    const fullPrompt = req.system ? `${req.system}\n\n---\n\n${req.prompt}` : req.prompt;
    let text = '';
    const push = (d: string) => {
      text += d;
      req.onDelta?.(d);
    };
    let lastError: Error | undefined;
    for (const cand of await this.candidates(req.runnerId)) {
      try {
        const res = await this.exec(cand, req, fullPrompt, push);
        if (res.error && !text && !res.final) throw new Error(res.error);
        if (res.final && !text) push(res.final);
        else if (res.final && res.final.length > text.length) text = res.final;
        return { text: tidyCopy(text.trim()), backend: cand.backend };
      } catch (e) {
        lastError = e as Error;
        // Out of quota before any output: park this account and continue on the next one.
        if (!text && cand.accountId && LIMIT_RE.test(lastError.message)) {
          await this.auth.markLimited(cand.accountId);
          continue;
        }
        break;
      }
    }
    if (!lastError) {
      push(this.local(req));
      return { text: tidyCopy(text.trim()), backend: 'local' };
    }
    // Never leave the user without an answer: fall back to the local runner.
    const note = `${RUNNERS[req.runnerId]?.name ?? 'Agent'} could not be reached (${lastError.message.slice(0, 160)}). Local fallback answer:\n\n`;
    if (!text) push(note + this.local(req));
    return { text: tidyCopy(text.trim()), backend: 'local', error: lastError.message };
  }

  private local(req: RunRequest): string {
    if (req.fallback) return req.fallback();
    const name = RUNNERS[req.runnerId]?.name ?? 'Agent';
    return `${name} (local mode) read your request: "${req.prompt.slice(0, 200)}". Connect a CLI session or API key in Setup guide for full answers.`;
  }

  private async claudeCli(req: RunRequest, prompt: string, push: (d: string) => void, env?: Record<string, string>) {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', await this.model(req.runnerId, 'cli')];
    args.push('--permission-mode', req.mode === 'task' ? 'acceptEdits' : 'plan');
    let final: string | undefined;
    let error: string | undefined;
    const out = await streamLines('claude', args, {
      cwd: req.cwd,
      env,
      input: prompt,
      signal: req.signal,
      onLine: (line) => {
        const r = parseClaudeLine(line);
        if (r.delta) push(r.delta);
        if (r.final) final = r.final;
        if (r.error) error = r.error;
      },
    });
    if (out.code !== 0 && !final) error = error ?? (out.stderr.trim().slice(0, 300) || `claude exited with ${out.code}`);
    return { final, error };
  }

  private async codexCli(req: RunRequest, prompt: string, push: (d: string) => void, env?: Record<string, string>) {
    const args = ['exec', '--json', '--skip-git-repo-check', '-s', req.mode === 'task' ? 'workspace-write' : 'read-only'];
    const model = (await this.prefs()).codex || this.config.env.STRATA_CODEX_MODEL;
    if (model) args.push('-m', model);
    if (req.cwd) args.push('-C', req.cwd);
    args.push('-');
    let final: string | undefined;
    let error: string | undefined;
    const out = await streamLines('codex', args, {
      cwd: req.cwd,
      env,
      input: prompt,
      signal: req.signal,
      onLine: (line) => {
        const r = parseCodexLine(line);
        if (r.delta) push(r.delta);
        if (r.final) final = final ? `${final}\n\n${r.final}` : r.final;
        if (r.error) error = r.error;
      },
    });
    if (out.code !== 0 && !final) error = error ?? (out.stderr.trim().slice(0, 300) || `codex exited with ${out.code}`);
    return { final, error };
  }

  private async geminiCli(req: RunRequest, prompt: string, push: (d: string) => void, env?: Record<string, string>) {
    const geminiModel = (await this.prefs()).gemini || this.config.env.STRATA_GEMINI_MODEL;
    const out = await streamLines('gemini', [...(geminiModel ? ['-m', geminiModel] : []), '-p', '-'], { cwd: req.cwd, env, input: prompt, signal: req.signal, onLine: (l) => push(`${l}\n`) });
    return out.code === 0 ? {} : { error: out.stderr.slice(0, 300) || 'gemini failed' };
  }

  private async anthropicApi(req: RunRequest, push: (d: string) => void, key: string) {
    const res = await this.fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: req.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: await this.model(req.runnerId, 'api'),
        max_tokens: 4096,
        stream: true,
        system: req.system,
        messages: [{ role: 'user', content: req.prompt }],
      }),
    });
    if (!res.ok) return { error: `Anthropic API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    for await (const data of sse(res)) {
      try {
        const ev = JSON.parse(data);
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') push(ev.delta.text);
      } catch {
        /* keep-alive lines */
      }
    }
    return {};
  }

  private async openaiApi(req: RunRequest, push: (d: string) => void, key: string) {
    const res = await this.fetchFn('https://api.openai.com/v1/responses', {
      method: 'POST',
      signal: req.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: await this.model(req.runnerId, 'api'), instructions: req.system, input: req.prompt, stream: true }),
    });
    if (!res.ok) return { error: `OpenAI API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    for await (const data of sse(res)) {
      try {
        const ev = JSON.parse(data);
        if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') push(ev.delta);
      } catch {
        /* ignore */
      }
    }
    return {};
  }

  private async geminiApi(req: RunRequest, push: (d: string) => void, key: string) {
    const model = await this.model(req.runnerId, 'api');
    const res = await this.fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        signal: req.signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key ?? '' },
        body: JSON.stringify({
          systemInstruction: req.system ? { parts: [{ text: req.system }] } : undefined,
          contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
        }),
      }
    );
    if (!res.ok) return { error: `Gemini API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    for await (const data of sse(res)) {
      try {
        const ev = JSON.parse(data);
        const t = ev.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('');
        if (t) push(t);
      } catch {
        /* ignore */
      }
    }
    return {};
  }
}
