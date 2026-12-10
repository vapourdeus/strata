import type { AgentModelId, AgentRunnerStatus, ReasoningEffort } from '../../src/types/strata';
import { RUNNERS } from '../../src/data/mockData';
import { MODEL_CATALOG, modelLabel } from '../../src/lib/models';
import type { AuthService } from '../auth/oauth';
import type { Config } from '../config';
import type { Store } from '../db/store';
import { recordRunEvent } from '../agents/timeline';
import {
  prepareMultimodalPayload,
  readAttachmentBase64,
  type PreparedMultimodal,
  type ResolvedAttachment,
} from '../files/attachments';
import { streamLines, tidyCopy, uid } from '../util';
import { actingMember, limitEnds, providerOf, QUOTA_RE, type AccountPool, type AiAccount } from './accounts';
import { estimateCostUsd, recordUsage } from './pricing';

const CHAT_NO_TOOL_XML_RULE =
  'In chat mode you have no Bash, shell, or filesystem tools. Never emit <invoke>, <function_calls>, or raw tool-call XML. Answer directly using the provided context and attachments, and emit fenced ```strata-action JSON blocks when asked to make workspace changes.';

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
  /** Whose AI accounts to try first. Defaults to the person making the request. */
  memberId?: string;
  /** Optional explicit AI account id (or 'machine' for this computer's default CLI) to try first. */
  accountId?: string;
  /** Optional reasoning effort override; falls back to the provider's saved preference. */
  reasoning?: ReasoningEffort;
  /** Optional explicit model ID picked by this user in the UI; overrides workspace-wide modelPrefs. */
  model?: string;
  /** Optional project context for usage attribution. */
  projectId?: string;
  /** Optional task context for usage attribution and run timeline recording. */
  taskId?: string;
  /** Resolved file/media attachments to deliver natively (or via bounded text/PDF extraction). */
  attachments?: ResolvedAttachment[];
}

/** One way to reach a provider: a stored account or the machine's default sign-in. */
interface Attempt {
  backend: Backend;
  accountId?: string;
  key?: string;
  env?: Record<string, string>;
}

export const FULL_PERMS_NOTICE = 'Running with full permissions because auto mode is not available.';

export interface RunResult {
  text: string;
  backend: Backend;
  error?: string;
  /** True when answered by the built-in local placeholder runner (no live model or edits). */
  simulated?: boolean;
  /** The stored account that answered, when one did. */
  accountId?: string;
  /** Set when a task run had to fall back from auto mode to full permissions. */
  permissionNotice?: string;
  /** Captured token usage, estimated cost, and duration for this run. */
  usage?: {
    inputTokens: number;
    outputTokens: number;
    estimated: boolean;
    costUsd: number;
    durationMs: number;
    model: string;
  };
}

type FetchFn = typeof fetch;

const MODEL_ENV: Record<AgentModelId, { env: string; cli: string; api: string }> = {
  'claude-opus': { env: 'STRATA_CLAUDE_MODEL', cli: 'claude-opus-5-5', api: 'claude-opus-5-5' },
  fable: { env: 'STRATA_FABLE_MODEL', cli: 'claude-fable-5-2', api: 'claude-fable-5-2' },
  codex: { env: 'STRATA_CODEX_MODEL', cli: '', api: 'gpt-6.2-sol' },
  gemini: { env: 'STRATA_GEMINI_MODEL', cli: '', api: 'gemini-3.1-pro-preview' },
};

/** Build Anthropic Messages content blocks (used by both Anthropic API and Claude CLI stream-json stdin). */
export function buildAnthropicContent(prepared: PreparedMultimodal): string | Array<Record<string, unknown>> {
  if (!prepared.nativeImages.length && !prepared.nativePdfs.length) return prepared.promptText;
  const blocks: Array<Record<string, unknown>> = [];
  for (const img of prepared.nativeImages) {
    blocks.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mimeType, data: readAttachmentBase64(img) },
    });
  }
  for (const pdf of prepared.nativePdfs) {
    blocks.push({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: readAttachmentBase64(pdf) },
    });
  }
  blocks.push({ type: 'text', text: prepared.promptText });
  return blocks;
}

/** Build OpenAI Responses API `input` field with native `input_image` and `input_file` blocks. */
export function buildOpenAiInput(prepared: PreparedMultimodal): string | Array<Record<string, unknown>> {
  if (!prepared.nativeImages.length && !prepared.nativePdfs.length) return prepared.promptText;
  const content: Array<Record<string, unknown>> = [];
  for (const img of prepared.nativeImages) {
    content.push({
      type: 'input_image',
      image_url: `data:${img.mimeType};base64,${readAttachmentBase64(img)}`,
    });
  }
  for (const pdf of prepared.nativePdfs) {
    content.push({
      type: 'input_file',
      filename: pdf.name,
      file_data: `data:application/pdf;base64,${readAttachmentBase64(pdf)}`,
    });
  }
  content.push({ type: 'input_text', text: prepared.promptText });
  return [{ role: 'user', content }];
}

/** Build Gemini `contents[0].parts` array with native `inlineData` for images and PDFs. */
export function buildGeminiParts(prepared: PreparedMultimodal): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  for (const img of prepared.nativeImages) {
    parts.push({ inlineData: { mimeType: img.mimeType, data: readAttachmentBase64(img) } });
  }
  for (const pdf of prepared.nativePdfs) {
    parts.push({ inlineData: { mimeType: 'application/pdf', data: readAttachmentBase64(pdf) } });
  }
  parts.push({ text: prepared.promptText });
  return parts;
}

/** Parse one line of `claude -p --output-format stream-json` output. */
export function parseClaudeLine(line: string): { delta?: string; final?: string; error?: string; usage?: { inputTokens: number; outputTokens: number } } {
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
    const u = ev.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined;
    const usage =
      u && (typeof u.input_tokens === 'number' || typeof u.output_tokens === 'number')
        ? {
            inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
            outputTokens: u.output_tokens ?? 0,
          }
        : undefined;
    if (ev.is_error) return { error: String(ev.result ?? 'Claude returned an error'), ...(usage ? { usage } : {}) };
    return { final: typeof ev.result === 'string' ? ev.result : undefined, ...(usage ? { usage } : {}) };
  }
  return {};
}

/** Parse one line of `codex exec --json` output (handles both current and older event shapes). */
export function parseCodexLine(line: string): { delta?: string; final?: string; error?: string; usage?: { inputTokens: number; outputTokens: number } } {
  let ev: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    ev = JSON.parse(line);
  } catch {
    return {};
  }
  if (ev.type === 'turn.completed' && ev.usage) {
    const u = ev.usage as { input_tokens?: number; output_tokens?: number };
    if (typeof u.input_tokens === 'number' || typeof u.output_tokens === 'number') {
      return { usage: { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0 } };
    }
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
    private prefs: () => Promise<Partial<Record<AgentModelId, string>>> = async () => ({}),
    private accounts?: AccountPool,
    /** Reasoning effort picked per provider in the model picker, keyed by runner id. */
    private reasoningPrefs: () => Promise<Partial<Record<AgentModelId, ReasoningEffort>>> = async () => ({}),
    private store?: Store
  ) {}

  private async reasoning(id: AgentModelId, override?: ReasoningEffort): Promise<ReasoningEffort> {
    if (override) return override;
    const saved = (await this.reasoningPrefs())[id === 'fable' ? 'claude-opus' : id];
    return saved ?? 'medium';
  }

  /** Turn a stored account into an attempt, when this machine can use it. */
  private async attemptFor(a: AiAccount): Promise<Attempt | undefined> {
    if (a.kind === 'api-key' && a.secret) {
      return { backend: a.provider === 'claude' ? 'anthropic-api' : a.provider === 'codex' ? 'openai-api' : 'gemini-api', accountId: a.id, key: a.secret };
    }
    if (a.kind === 'claude-token' && a.secret && (await this.auth.cli('claude')).ok) return { backend: 'claude-cli', accountId: a.id, env: { CLAUDE_CODE_OAUTH_TOKEN: a.secret } };
    if (a.kind === 'codex-home' && a.home && (await this.auth.cli('codex')).ok) return { backend: 'codex-cli', accountId: a.id, env: { CODEX_HOME: a.home } };
    return undefined;
  }

  /** The person's own accounts, then shared accounts, then the default sign-in. */
  private async attempts(runnerId: AgentModelId, memberId?: string, preferredAccountId?: string): Promise<Attempt[]> {
    if (this.config.runnerMode === 'local') return [{ backend: 'local' }];
    const provider = providerOf(runnerId);
    const out: Attempt[] = [];
    const usable = (await this.accounts?.usable(provider, memberId ?? actingMember.getStore())) ?? [];
    if (preferredAccountId && preferredAccountId !== 'machine') {
      const picked = usable.find((a) => a.id === preferredAccountId);
      if (picked) {
        const at = await this.attemptFor(picked);
        if (at) out.push(at);
      }
    }
    const def = await this.backendFor(runnerId);
    if (preferredAccountId === 'machine' && def !== 'local') {
      out.push({ backend: def });
    }
    for (const a of usable) {
      if (a.id === preferredAccountId) continue;
      const at = await this.attemptFor(a);
      if (at) out.push(at);
    }
    if (preferredAccountId !== 'machine' && def !== 'local' && (!this.accounts?.defaultLimitedUntil(provider) || !out.length)) {
      out.push({ backend: def });
    }
    return out.length ? out : [{ backend: 'local' }];
  }

  /** An explicit per-request model wins, then the workspace pref, then env override, then built-in default. */
  private async model(id: AgentModelId, kind: 'cli' | 'api', override?: string) {
    if (override?.trim()) return override.trim();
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
        const reasoning = await this.reasoning(p.runnerId);
        const custom = known.has(selected) || live.includes(selected) ? [] : [{ id: selected, label: modelLabel(selected), note: 'Custom' }];
        return { ...p, models: [...p.models, ...extra, ...custom], live: live.length > 0, selected, reasoning };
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
        const attempts = await this.attempts(r.id);
        const backend = attempts[0].backend;
        const model = (await this.model(r.id, 'api')) || undefined;
        const reasoning = await this.reasoning(r.id);
        return { ...r, name: model ? modelLabel(model) : r.name, model, reasoning, backend, available: backend !== 'local', ...(await this.limits(r.id)) };
      })
    );
  }

  /** How many accounts can serve this runner, and when the limit lifts if every one is at it. */
  private async limits(runnerId: AgentModelId): Promise<{ accounts?: number; limitedUntil?: string }> {
    if (this.config.runnerMode === 'local' || !this.accounts) return {};
    const provider = providerOf(runnerId);
    const now = Date.now();
    const stored = await this.accounts.forStatus(provider, actingMember.getStore());
    const hasDefault = (await this.backendFor(runnerId)) !== 'local';
    const accounts = stored.length + (hasDefault ? 1 : 0);
    if (!accounts) return {};
    const ends = stored.map((a) => (a.limitedUntil && a.limitedUntil > now ? a.limitedUntil : 0));
    const defEnd = hasDefault ? (this.accounts.defaultLimitedUntil(provider) ?? 0) : Infinity;
    const allLimited = ends.every((e) => e > 0) && defEnd > 0;
    if (!allLimited) return { accounts };
    const soonest = Math.min(...ends.filter(Boolean), defEnd === Infinity ? Infinity : defEnd);
    return { accounts, limitedUntil: new Date(soonest).toISOString() };
  }

  async run(req: RunRequest): Promise<RunResult> {
    const startedAt = Date.now();
    const runId = uid('run');
    const effectiveSystem =
      req.mode === 'chat'
        ? req.system
          ? `${req.system}\n\n${CHAT_NO_TOOL_XML_RULE}`
          : CHAT_NO_TOOL_XML_RULE
        : req.system;
    const effectiveReq: RunRequest = { ...req, system: effectiveSystem };
    const fullPrompt = effectiveSystem ? `${effectiveSystem}\n\n---\n\n${req.prompt}` : req.prompt;
    const provider = providerOf(req.runnerId);
    const resolvedModel = (await this.model(req.runnerId, 'api', req.model)) || req.runnerId;
    const memberId = req.memberId ?? actingMember.getStore();
    if (req.taskId && this.store) {
      await recordRunEvent(this.store, req.taskId, {
        kind: 'started',
        runId,
        runnerId: req.runnerId,
        model: resolvedModel,
        summary: `Started ${req.mode === 'task' ? 'task' : 'chat'} run with ${modelLabel(resolvedModel)}`,
      }).catch(() => undefined);
    }

    const recordCompletion = async (opts: {
      finalText: string;
      backend: Backend;
      accountId?: string;
      reported?: { inputTokens: number; outputTokens: number };
      ok: boolean;
      simulated?: boolean;
      error?: string;
    }) => {
      const durationMs = Math.max(0, Date.now() - startedAt);
      const estimated = !opts.reported;
      const inputTokens = opts.reported ? opts.reported.inputTokens : Math.ceil(fullPrompt.length / 4);
      const outputTokens = opts.reported ? opts.reported.outputTokens : Math.ceil(opts.finalText.length / 4);
      const costUsd = estimateCostUsd(resolvedModel, inputTokens, outputTokens);
      if (this.store) {
        await recordUsage(this.store, {
          projectId: req.projectId,
          taskId: req.taskId,
          runnerId: req.runnerId,
          model: resolvedModel,
          backend: opts.backend,
          accountId: opts.accountId,
          memberId,
          inputTokens,
          outputTokens,
          estimated,
          costUsd,
          durationMs,
          ok: opts.ok,
          ...(opts.simulated ? { simulated: true } : {}),
        }).catch(() => undefined);
        if (req.taskId) {
          await recordRunEvent(this.store, req.taskId, {
            kind: opts.error ? 'error' : 'finished',
            runId,
            runnerId: req.runnerId,
            model: resolvedModel,
            durationMs,
            summary: opts.error ? `Run failed: ${opts.error.slice(0, 180)}` : `Completed run (${inputTokens + outputTokens} tokens)`,
          }).catch(() => undefined);
        }
      }
      return { inputTokens, outputTokens, estimated, costUsd, durationMs, model: resolvedModel };
    };

    const attempts = await this.attempts(req.runnerId, req.memberId, req.accountId);
    let text = '';
    const push = (d: string) => {
      if (req.signal?.aborted) return;
      text += d;
      req.onDelta?.(d);
    };
    let lastError = '';
    for (let i = 0; i < attempts.length; i++) {
      if (req.signal?.aborted) {
        const cleaned = tidyCopy(text.trim());
        const usage = await recordCompletion({ finalText: cleaned, backend: attempts[i].backend, accountId: attempts[i].accountId, ok: false, error: 'Cancelled' });
        return { text: cleaned, backend: attempts[i].backend, error: 'Cancelled', usage };
      }
      const at = attempts[i];
      let error: string | undefined;
      try {
        const res = await this.dispatch(at, effectiveReq, fullPrompt, push);
        if (req.signal?.aborted) {
          const cleaned = tidyCopy(text.trim());
          const usage = await recordCompletion({ finalText: cleaned, backend: at.backend, accountId: at.accountId, reported: res.usage, ok: false, error: 'Cancelled' });
          return { text: cleaned, backend: at.backend, error: 'Cancelled', usage };
        }
        if (res.error && !text && !res.final) error = res.error;
        else {
          if (res.final && !text) push(res.final);
          else if (res.final && res.final.length > text.length) text = res.final;
          const cleaned = tidyCopy(text.trim());
          const simulated = at.backend === 'local';
          const usage = await recordCompletion({
            finalText: cleaned,
            backend: at.backend,
            accountId: at.accountId,
            reported: res.usage,
            ok: true,
            simulated,
          });
          return {
            text: cleaned,
            backend: at.backend,
            ...(simulated ? { simulated: true } : {}),
            ...(at.accountId ? { accountId: at.accountId } : {}),
            ...(res.permissionNotice ? { permissionNotice: res.permissionNotice } : {}),
            usage,
          };
        }
      } catch (e) {
        if (req.signal?.aborted) {
          const cleaned = tidyCopy(text.trim());
          const usage = await recordCompletion({ finalText: cleaned, backend: at.backend, accountId: at.accountId, ok: false, error: 'Cancelled' });
          return { text: cleaned, backend: at.backend, error: 'Cancelled', usage };
        }
        error = (e as Error).message;
      }
      lastError = error ?? 'failed';
      // A usage limit moves on to the next account, as long as nothing has streamed yet.
      if (QUOTA_RE.test(lastError) && at.backend !== 'local') await this.accounts?.markLimited(at.accountId, provider, limitEnds(lastError));
      if (text || !QUOTA_RE.test(lastError)) break;
    }
    if (req.signal?.aborted) {
      const cleaned = tidyCopy(text.trim());
      const usage = await recordCompletion({ finalText: cleaned, backend: 'local', ok: false, simulated: true, error: 'Cancelled' });
      return { text: cleaned, backend: 'local', error: 'Cancelled', usage };
    }
    // Never leave the user without an answer: fall back to the local runner.
    const fallback = this.local(req);
    const note = `${req.model ? modelLabel(req.model) : (RUNNERS[req.runnerId]?.name ?? 'Agent')} could not be reached (${lastError.slice(0, 160)}). Local fallback answer:\n\n`;
    if (!text) push(note + fallback);
    const cleaned = tidyCopy(text.trim());
    const usage = await recordCompletion({ finalText: cleaned, backend: 'local', ok: false, simulated: true, error: lastError });
    return { text: cleaned, backend: 'local', simulated: true, error: lastError, usage };
  }

  private async dispatch(
    at: Attempt,
    req: RunRequest,
    fullPrompt: string,
    push: (d: string) => void
  ): Promise<{ final?: string; error?: string; permissionNotice?: string; usage?: { inputTokens: number; outputTokens: number } }> {
    switch (at.backend) {
      case 'claude-cli':
        return this.claudeCli(req, fullPrompt, push, at.env);
      case 'codex-cli':
        return this.codexCli(req, fullPrompt, push, at.env);
      case 'gemini-cli':
        return this.geminiCli(req, fullPrompt, push);
      case 'anthropic-api':
        return this.anthropicApi(req, push, at.key);
      case 'openai-api':
        return this.openaiApi(req, push, at.key);
      case 'gemini-api':
        return this.geminiApi(req, push, at.key);
      default:
        return { final: this.local(req) };
    }
  }

  private local(req: RunRequest): string {
    if (req.fallback) return req.fallback();
    const name = RUNNERS[req.runnerId]?.name ?? 'Agent';
    return `${name} (local mode) read your request: "${req.prompt.slice(0, 200)}". Connect a CLI session or API key in Setup guide for full answers.`;
  }

  private async claudeCli(req: RunRequest, prompt: string, push: (d: string) => void, env?: Record<string, string>) {
    const effort = await this.reasoning(req.runnerId, req.reasoning);
    const model = await this.model(req.runnerId, 'cli', req.model);
    const prepared = await prepareMultimodalPayload(prompt, req.attachments, { nativeImages: true, nativePdfs: true });
    const useStreamJsonInput = prepared.nativeImages.length > 0 || prepared.nativePdfs.length > 0;
    const stdinPayload = useStreamJsonInput
      ? `${JSON.stringify({ type: 'user', message: { role: 'user', content: buildAnthropicContent(prepared) } })}\n`
      : prepared.promptText;

    const runOnce = async (taskModeFlag: 'auto' | 'bypassPermissions') => {
      const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', model, '--effort', effort];
      if (useStreamJsonInput) args.push('--input-format', 'stream-json');
      if (req.mode === 'task') {
        args.push('--permission-mode', taskModeFlag);
      } else {
        // Chat mode stays read-only with tools disabled so Claude never enters plan mode while emitting strata-action blocks.
        args.push('--tools', '');
      }
      let final: string | undefined;
      let error: string | undefined;
      let usage: { inputTokens: number; outputTokens: number } | undefined;
      let streamed = false;
      const out = await streamLines('claude', args, {
        env,
        cwd: req.cwd,
        input: stdinPayload,
        signal: req.signal,
        onLine: (line) => {
          const r = parseClaudeLine(line);
          if (r.delta) {
            streamed = true;
            push(r.delta);
          }
          if (r.final) final = r.final;
          if (r.error) error = r.error;
          if (r.usage) usage = r.usage;
        },
      });
      if (out.code !== 0 && !final) error = error ?? (out.stderr.trim().slice(0, 300) || `claude exited with ${out.code}`);
      return { final, error, usage, code: out.code, streamed };
    };

    if (req.mode !== 'task') {
      const r = await runOnce('auto');
      return { final: r.final, error: r.error, ...(r.usage ? { usage: r.usage } : {}) };
    }

    // Task mode: try `--permission-mode auto` first; if the CLI rejects it, fall back to bypassPermissions with a clear notice.
    const first = await runOnce('auto');
    const autoRejected =
      !first.streamed &&
      !first.final &&
      first.code !== 0 &&
      !!first.error &&
      /auto|permission[- ]mode|invalid|unknown|not available|unsupported|unrecognized/i.test(first.error);
    if (!autoRejected) {
      return { final: first.final, error: first.error, ...(first.usage ? { usage: first.usage } : {}) };
    }
    const fallback = await runOnce('bypassPermissions');
    return { final: fallback.final, error: fallback.error, ...(fallback.usage ? { usage: fallback.usage } : {}), permissionNotice: FULL_PERMS_NOTICE };
  }

  private async codexCli(req: RunRequest, prompt: string, push: (d: string) => void, env?: Record<string, string>) {
    const effort = await this.reasoning(req.runnerId, req.reasoning);
    const codexEffort = effort === 'max' ? 'xhigh' : effort;
    const prepared = await prepareMultimodalPayload(prompt, req.attachments, { nativeImages: false, nativePdfs: false, imagePaths: true });
    const args = ['exec', '--json', '--skip-git-repo-check', '-c', `model_reasoning_effort=${codexEffort}`];
    let permissionNotice: string | undefined;
    if (req.mode === 'task') {
      if (process.platform === 'win32') {
        // On Windows, Codex's workspace-write sandbox (including --approve-for-me) hangs npm install indefinitely.
        args.push('-s', 'danger-full-access');
        permissionNotice = FULL_PERMS_NOTICE;
      } else {
        // On macOS/Linux, --approve-for-me implies workspace-write (and rejects -s workspace-write when passed alongside it).
        args.push('--approve-for-me', '-c', 'sandbox_workspace_write.network_access=true');
      }
    } else {
      args.push('-s', 'read-only');
    }
    const model = req.model?.trim() || (await this.prefs()).codex || this.config.env.STRATA_CODEX_MODEL;
    if (model) args.push('-m', model);
    if (req.cwd) args.push('-C', req.cwd);
    for (const imgPath of prepared.imagePaths) args.push('-i', imgPath);
    args.push('-');
    let final: string | undefined;
    let error: string | undefined;
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    const out = await streamLines('codex', args, {
      env,
      cwd: req.cwd,
      input: prepared.promptText,
      signal: req.signal,
      onLine: (line) => {
        const r = parseCodexLine(line);
        if (r.delta) push(r.delta);
        if (r.final) final = final ? `${final}\n\n${r.final}` : r.final;
        if (r.error) error = r.error;
        if (r.usage) usage = r.usage;
      },
    });
    if (out.code !== 0 && !final) error = error ?? (out.stderr.trim().slice(0, 300) || `codex exited with ${out.code}`);
    return { final, error, ...(usage ? { usage } : {}), ...(permissionNotice ? { permissionNotice } : {}) };
  }

  private async geminiCli(req: RunRequest, prompt: string, push: (d: string) => void) {
    const geminiModel = req.model?.trim() || (await this.prefs()).gemini || this.config.env.STRATA_GEMINI_MODEL;
    const prepared = await prepareMultimodalPayload(prompt, req.attachments, { nativeImages: false, nativePdfs: false });
    const args = [...(geminiModel ? ['-m', geminiModel] : [])];
    let permissionNotice: string | undefined;
    if (req.mode === 'task') {
      args.push('--yolo');
      permissionNotice = FULL_PERMS_NOTICE;
    }
    args.push('-p', '-');
    const out = await streamLines('gemini', args, { cwd: req.cwd, input: prepared.promptText, signal: req.signal, onLine: (l) => push(`${l}\n`) });
    return out.code === 0 ? { ...(permissionNotice ? { permissionNotice } : {}) } : { error: out.stderr.slice(0, 300) || 'gemini failed' };
  }

  private async anthropicApi(req: RunRequest, push: (d: string) => void, keyOverride?: string) {
    const key = keyOverride ?? (await this.auth.apiKey('claude'));
    const effort = await this.reasoning(req.runnerId, req.reasoning);
    const budget = effort === 'max' ? 16000 : effort === 'high' ? 8000 : effort === 'medium' ? 2048 : 0;
    const prepared = await prepareMultimodalPayload(req.prompt, req.attachments, { nativeImages: true, nativePdfs: true });
    const res = await this.fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: req.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: await this.model(req.runnerId, 'api', req.model),
        max_tokens: budget ? budget + 4096 : 4096,
        ...(budget ? { thinking: { type: 'enabled', budget_tokens: budget } } : {}),
        stream: true,
        system: req.system,
        messages: [{ role: 'user', content: buildAnthropicContent(prepared) }],
      }),
    });
    if (!res.ok) return { error: `Anthropic API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    let inputTokens = 0;
    let outputTokens = 0;
    let sawUsage = false;
    for await (const data of sse(res)) {
      try {
        const ev = JSON.parse(data);
        if (ev.type === 'message_start' && ev.message?.usage) {
          inputTokens += ev.message.usage.input_tokens ?? 0;
          sawUsage = true;
        }
        if (ev.type === 'message_delta' && ev.usage) {
          outputTokens = ev.usage.output_tokens ?? outputTokens;
          sawUsage = true;
        }
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') push(ev.delta.text);
      } catch {
        /* keep-alive lines */
      }
    }
    return sawUsage ? { usage: { inputTokens, outputTokens } } : {};
  }

  private async openaiApi(req: RunRequest, push: (d: string) => void, keyOverride?: string) {
    const key = keyOverride ?? (await this.auth.apiKey('codex'));
    const effort = await this.reasoning(req.runnerId, req.reasoning);
    const prepared = await prepareMultimodalPayload(req.prompt, req.attachments, { nativeImages: true, nativePdfs: true });
    const res = await this.fetchFn('https://api.openai.com/v1/responses', {
      method: 'POST',
      signal: req.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: await this.model(req.runnerId, 'api', req.model),
        reasoning: { effort: effort === 'max' ? 'high' : effort },
        instructions: req.system,
        input: buildOpenAiInput(prepared),
        stream: true,
      }),
    });
    if (!res.ok) return { error: `OpenAI API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    for await (const data of sse(res)) {
      try {
        const ev = JSON.parse(data);
        if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') push(ev.delta);
        if (ev.type === 'response.completed' && ev.response?.usage) {
          const u = ev.response.usage as { input_tokens?: number; output_tokens?: number };
          usage = { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0 };
        }
      } catch {
        /* ignore */
      }
    }
    return usage ? { usage } : {};
  }

  private async geminiApi(req: RunRequest, push: (d: string) => void, keyOverride?: string) {
    const key = keyOverride ?? (await this.auth.apiKey('gemini'));
    const model = await this.model(req.runnerId, 'api', req.model);
    const effort = await this.reasoning(req.runnerId, req.reasoning);
    const thinkingBudget = effort === 'max' ? 16384 : effort === 'high' ? 8192 : effort === 'medium' ? 2048 : 0;
    const prepared = await prepareMultimodalPayload(req.prompt, req.attachments, { nativeImages: true, nativePdfs: true });
    const res = await this.fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        signal: req.signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key ?? '' },
        body: JSON.stringify({
          systemInstruction: req.system ? { parts: [{ text: req.system }] } : undefined,
          contents: [{ role: 'user', parts: buildGeminiParts(prepared) }],
          generationConfig: { thinkingConfig: { thinkingBudget } },
        }),
      }
    );
    if (!res.ok) return { error: `Gemini API ${res.status}: ${(await res.text()).slice(0, 200)}` };
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    for await (const data of sse(res)) {
      try {
        const ev = JSON.parse(data);
        const t = ev.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('');
        if (t) push(t);
        if (ev.usageMetadata) {
          usage = {
            inputTokens: ev.usageMetadata.promptTokenCount ?? 0,
            outputTokens: ev.usageMetadata.candidatesTokenCount ?? 0,
          };
        }
      } catch {
        /* ignore */
      }
    }
    return usage ? { usage } : {};
  }
}
