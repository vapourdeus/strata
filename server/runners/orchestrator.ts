import type { AgentModelId, AgentRunnerStatus } from '../../src/types/strata';
import { RUNNERS } from '../../src/lib/runners';
import { MODEL_CATALOG, modelLabel } from '../../src/lib/models';
import type { AuthService } from '../auth/oauth';
import type { Config } from '../config';
import { streamLines, tidyCopy } from '../util';

export type Backend = AgentRunnerStatus['backend'];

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

  async backendFor(id: AgentModelId): Promise<Backend> {
    if (this.config.runnerMode === 'local') return 'local';
    const provider = id === 'codex' ? 'codex' : id === 'gemini' ? 'gemini' : 'claude';
    const cred = await this.auth.credential(provider);
    const key = await this.auth.apiKey(provider);
    const preferKey = cred?.method === 'api-key';
    if (provider === 'claude') {
      if (!preferKey && (await this.auth.cli('claude')).ok) return 'claude-cli';
      if (key) return 'anthropic-api';
    } else if (provider === 'codex') {
      if (!preferKey && (await this.auth.cli('codex')).ok) return 'codex-cli';
      if (key) return 'openai-api';
    } else {
      if (key) return 'gemini-api';
      if ((await this.auth.cli('gemini')).ok) return 'gemini-cli';
    }
    return 'local';
  }

  /** The runner as people see it: its static details named after the model it uses now. */
  async runner(id: AgentModelId) {
    const model = await this.model(id, 'api');
    return { ...RUNNERS[id], name: model ? modelLabel(model) : RUNNERS[id].name };
  }

  async runners(): Promise<AgentRunnerStatus[]> {
    return Promise.all(
      Object.values(RUNNERS).map(async (r) => {
        const backend = await this.backendFor(r.id);
        const model = (await this.model(r.id, 'api')) || undefined;
        return { ...r, name: model ? modelLabel(model) : r.name, model, backend, available: backend !== 'local' };
      })
    );
  }

  async run(req: RunRequest): Promise<RunResult> {
    const backend = await this.backendFor(req.runnerId);
    const fullPrompt = req.system ? `${req.system}\n\n---\n\n${req.prompt}` : req.prompt;
    let text = '';
    const push = (d: string) => {
      text += d;
      req.onDelta?.(d);
    };
    try {
      let res: { final?: string; error?: string };
      switch (backend) {
        case 'claude-cli':
          res = await this.claudeCli(req, fullPrompt, push);
          break;
        case 'codex-cli':
          res = await this.codexCli(req, fullPrompt, push);
          break;
        case 'gemini-cli':
          res = await this.geminiCli(req, fullPrompt, push);
          break;
        case 'anthropic-api':
          res = await this.anthropicApi(req, push);
          break;
        case 'openai-api':
          res = await this.openaiApi(req, push);
          break;
        case 'gemini-api':
          res = await this.geminiApi(req, push);
          break;
        default:
          res = { final: this.local(req) };
      }
      if (res.error && !text && !res.final) throw new Error(res.error);
      if (res.final && !text) push(res.final);
      else if (res.final && res.final.length > text.length) text = res.final;
      return { text: tidyCopy(text.trim()), backend };
    } catch (e) {
      // Never leave the user without an answer: fall back to the local runner.
      const fallback = this.local(req);
      const note = `${RUNNERS[req.runnerId]?.name ?? 'Agent'} could not be reached (${(e as Error).message.slice(0, 160)}). Local fallback answer:\n\n`;
      if (!text) push(note + fallback);
      return { text: tidyCopy(text.trim()), backend: 'local', error: (e as Error).message };
    }
  }

  private local(req: RunRequest): string {
    if (req.fallback) return req.fallback();
    const name = RUNNERS[req.runnerId]?.name ?? 'Agent';
    return `${name} (local mode) read your request: "${req.prompt.slice(0, 200)}". Connect a CLI session or API key in Setup guide for full answers.`;
  }

  private async claudeCli(req: RunRequest, prompt: string, push: (d: string) => void) {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', await this.model(req.runnerId, 'cli')];
    args.push('--permission-mode', req.mode === 'task' ? 'acceptEdits' : 'plan');
    let final: string | undefined;
    let error: string | undefined;
    const out = await streamLines('claude', args, {
      cwd: req.cwd,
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

  private async codexCli(req: RunRequest, prompt: string, push: (d: string) => void) {
    const args = ['exec', '--json', '--skip-git-repo-check', '-s', req.mode === 'task' ? 'workspace-write' : 'read-only'];
    const model = (await this.prefs()).codex || this.config.env.STRATA_CODEX_MODEL;
    if (model) args.push('-m', model);
    if (req.cwd) args.push('-C', req.cwd);
    args.push('-');
    let final: string | undefined;
    let error: string | undefined;
    const out = await streamLines('codex', args, {
      cwd: req.cwd,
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

  private async geminiCli(req: RunRequest, prompt: string, push: (d: string) => void) {
    const geminiModel = (await this.prefs()).gemini || this.config.env.STRATA_GEMINI_MODEL;
    const out = await streamLines('gemini', [...(geminiModel ? ['-m', geminiModel] : []), '-p', '-'], { cwd: req.cwd, input: prompt, signal: req.signal, onLine: (l) => push(`${l}\n`) });
    return out.code === 0 ? {} : { error: out.stderr.slice(0, 300) || 'gemini failed' };
  }

  private async anthropicApi(req: RunRequest, push: (d: string) => void) {
    const key = await this.auth.apiKey('claude');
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

  private async openaiApi(req: RunRequest, push: (d: string) => void) {
    const key = await this.auth.apiKey('codex');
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

  private async geminiApi(req: RunRequest, push: (d: string) => void) {
    const key = await this.auth.apiKey('gemini');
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
