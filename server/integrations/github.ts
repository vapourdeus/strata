/* Native GitHub adapter: repo info, pull request creation, two-way sync, CI checks, reviews and direct merges. */
const API = 'https://api.github.com';

export function parseRepo(url?: string): { owner: string; repo: string } | null {
  if (!url) return null;
  const m = url.trim().match(/github\.com[/:]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:[/#?].*)?$/i) ?? url.trim().match(/^([\w.-]+)\/([\w.-]+)$/);
  return m ? { owner: m[1], repo: m[2] } : null;
}

export interface PullSummary {
  number: number;
  title: string;
  head: string;
  base?: string;
  sha: string;
  merged: boolean;
  state: string;
  url: string;
  mergeable?: boolean | null;
  mergeableState?: string;
}

export interface PullReviewItem {
  id: string;
  state: string;
  body: string;
  user: string;
  submittedAt: string;
}

export interface PullReviewComment {
  id: string;
  body: string;
  path?: string;
  line?: number | null;
  user: string;
  createdAt: string;
}

export interface RepoInfo {
  owner: string;
  repo: string;
  defaultBranch: string;
  htmlUrl: string;
  cloneUrl: string;
  private: boolean;
}

export class GitHubClient {
  constructor(
    private token: string,
    private fetchFn: typeof fetch = fetch
  ) {}

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.fetchFn(`${API}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'strata',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
    const body = await res.text();
    if (!res.ok) {
      let msg = body.slice(0, 200);
      try {
        msg = (JSON.parse(body) as { message?: string }).message ?? msg;
      } catch {
        /* keep raw */
      }
      throw Object.assign(new Error(`GitHub ${res.status}: ${msg}`), { status: res.status, githubMessage: msg });
    }
    return (body ? JSON.parse(body) : {}) as T;
  }

  async getRepo(owner: string, repo: string): Promise<RepoInfo> {
    const r = await this.call<{ name: string; owner: { login: string }; default_branch: string; html_url: string; clone_url: string; private: boolean }>(
      `/repos/${owner}/${repo}`
    );
    return {
      owner: r.owner?.login ?? owner,
      repo: r.name ?? repo,
      defaultBranch: r.default_branch || 'main',
      htmlUrl: r.html_url || `https://github.com/${owner}/${repo}`,
      cloneUrl: r.clone_url || `https://github.com/${owner}/${repo}.git`,
      private: !!r.private,
    };
  }

  async createRepo(name: string, isPrivate = true, description = ''): Promise<RepoInfo> {
    const r = await this.call<{ name: string; owner: { login: string }; default_branch?: string; html_url: string; clone_url: string; private: boolean }>(
      `/user/repos`,
      {
        method: 'POST',
        body: JSON.stringify({ name, private: isPrivate, description, auto_init: false }),
      }
    );
    return {
      owner: r.owner?.login ?? '',
      repo: r.name ?? name,
      defaultBranch: r.default_branch || 'main',
      htmlUrl: r.html_url,
      cloneUrl: r.clone_url,
      private: !!r.private,
    };
  }

  async pulls(owner: string, repo: string, state: 'open' | 'all' = 'open'): Promise<PullSummary[]> {
    const list = await this.call<
      {
        number: number;
        title: string;
        head: { ref: string; sha: string };
        base?: { ref: string };
        merged_at: string | null;
        state: string;
        html_url: string;
        mergeable?: boolean | null;
        mergeable_state?: string;
      }[]
    >(`/repos/${owner}/${repo}/pulls?state=${state}&per_page=100`);
    return list.map((p) => ({
      number: p.number,
      title: p.title,
      head: p.head.ref,
      base: p.base?.ref,
      sha: p.head.sha,
      merged: !!p.merged_at,
      state: p.state,
      url: p.html_url,
      mergeable: p.mergeable,
      mergeableState: p.mergeable_state,
    }));
  }

  async pullDetail(owner: string, repo: string, number: number): Promise<PullSummary> {
    const p = await this.call<{
      number: number;
      title: string;
      head: { ref: string; sha: string };
      base?: { ref: string };
      merged_at: string | null;
      merged?: boolean;
      state: string;
      html_url: string;
      mergeable?: boolean | null;
      mergeable_state?: string;
    }>(`/repos/${owner}/${repo}/pulls/${number}`);
    return {
      number: p.number,
      title: p.title,
      head: p.head.ref,
      base: p.base?.ref,
      sha: p.head.sha,
      merged: !!(p.merged_at || p.merged),
      state: p.state,
      url: p.html_url,
      mergeable: p.mergeable,
      mergeableState: p.mergeable_state,
    };
  }

  /** Status of all check runs and commit statuses on the head commit. */
  async checksStatus(owner: string, repo: string, sha: string): Promise<'passing' | 'running' | 'failing'> {
    const [runs, status] = await Promise.all([
      this.call<{ check_runs: { status: string; conclusion: string | null }[] }>(`/repos/${owner}/${repo}/commits/${sha}/check-runs?per_page=100`),
      this.call<{ state: string; total_count: number }>(`/repos/${owner}/${repo}/commits/${sha}/status`),
    ]);
    const list = runs.check_runs ?? [];
    if (list.some((r) => r.status === 'completed' && !['success', 'neutral', 'skipped'].includes(r.conclusion ?? ''))) {
      return 'failing';
    }
    if (status.total_count > 0 && ['failure', 'error'].includes(status.state)) {
      return 'failing';
    }
    if (list.some((r) => r.status !== 'completed') || (status.total_count > 0 && status.state === 'pending')) {
      return 'running';
    }
    return 'passing';
  }

  /** True when every check run and commit status on the head commit has passed. */
  async checksPassing(owner: string, repo: string, sha: string): Promise<boolean> {
    return (await this.checksStatus(owner, repo, sha)) === 'passing';
  }

  async reviews(owner: string, repo: string, number: number): Promise<PullReviewItem[]> {
    const list = await this.call<{ id: number | string; state: string; body?: string | null; user?: { login?: string }; submitted_at?: string }[]>(
      `/repos/${owner}/${repo}/pulls/${number}/reviews`
    );
    return list.map((r) => ({
      id: `rev-${r.id}`,
      state: r.state,
      body: (r.body ?? '').trim(),
      user: r.user?.login ?? 'reviewer',
      submittedAt: r.submitted_at ?? '',
    }));
  }

  async reviewComments(owner: string, repo: string, number: number): Promise<PullReviewComment[]> {
    const list = await this.call<{ id: number | string; body?: string | null; path?: string; line?: number | null; original_line?: number | null; user?: { login?: string }; created_at?: string }[]>(
      `/repos/${owner}/${repo}/pulls/${number}/comments?per_page=100`
    );
    return list.map((c) => ({
      id: `rc-${c.id}`,
      body: (c.body ?? '').trim(),
      path: c.path,
      line: c.line ?? c.original_line ?? null,
      user: c.user?.login ?? 'reviewer',
      createdAt: c.created_at ?? '',
    }));
  }

  async approvals(owner: string, repo: string, number: number): Promise<string[]> {
    const revs = await this.reviews(owner, repo, number);
    return [...new Set(revs.filter((r) => r.state === 'APPROVED').map((r) => r.user))];
  }

  async merge(owner: string, repo: string, number: number, method: 'merge' | 'squash' | 'rebase' = 'squash'): Promise<{ merged: boolean; sha?: string; message: string }> {
    try {
      return await this.call(`/repos/${owner}/${repo}/pulls/${number}/merge`, { method: 'PUT', body: JSON.stringify({ merge_method: method }) });
    } catch (e) {
      const err = e as Error & { status?: number; githubMessage?: string };
      if (err.status && [405, 409, 422].includes(err.status)) {
        return { merged: false, message: err.githubMessage || err.message };
      }
      throw e;
    }
  }

  async createPull(owner: string, repo: string, head: string, base: string, title: string, body: string): Promise<PullSummary> {
    const p = await this.call<{ number: number; title: string; head: { ref: string; sha: string }; base?: { ref: string }; state: string; html_url: string }>(
      `/repos/${owner}/${repo}/pulls`,
      {
        method: 'POST',
        body: JSON.stringify({ head, base, title, body }),
      }
    );
    return {
      number: p.number,
      title: p.title,
      head: p.head.ref,
      base: p.base?.ref ?? base,
      sha: p.head.sha,
      merged: false,
      state: p.state,
      url: p.html_url,
    };
  }

  async listIssues(
    owner: string,
    repo: string,
    opts: { state?: 'open' | 'closed' | 'all'; labels?: string } = {}
  ): Promise<{ number: number; title: string; body: string; state: 'open' | 'closed'; url: string; labels: string[] }[]> {
    const params = new URLSearchParams({ state: opts.state ?? 'all', per_page: '100' });
    if (opts.labels) params.set('labels', opts.labels);
    const list = await this.call<
      {
        number: number;
        title: string;
        body?: string | null;
        state: string;
        html_url: string;
        pull_request?: unknown;
        labels?: { name?: string }[];
      }[]
    >(`/repos/${owner}/${repo}/issues?${params.toString()}`);
    return list
      .filter((i) => !i.pull_request)
      .map((i) => ({
        number: i.number,
        title: i.title,
        body: (i.body ?? '').trim(),
        state: i.state === 'closed' ? 'closed' : 'open',
        url: i.html_url,
        labels: (i.labels ?? []).map((l) => l.name ?? '').filter(Boolean),
      }));
  }

  async createIssue(
    owner: string,
    repo: string,
    title: string,
    body?: string,
    labels?: string[]
  ): Promise<{ number: number; title: string; body: string; state: 'open' | 'closed'; url: string }> {
    const i = await this.call<{ number: number; title: string; body?: string | null; state: string; html_url: string }>(
      `/repos/${owner}/${repo}/issues`,
      {
        method: 'POST',
        body: JSON.stringify({ title, ...(body ? { body } : {}), ...(labels?.length ? { labels } : {}) }),
      }
    );
    return {
      number: i.number,
      title: i.title,
      body: (i.body ?? '').trim(),
      state: i.state === 'closed' ? 'closed' : 'open',
      url: i.html_url,
    };
  }

  async updateIssue(
    owner: string,
    repo: string,
    number: number,
    patch: { state?: 'open' | 'closed'; title?: string; body?: string }
  ): Promise<{ number: number; title: string; body: string; state: 'open' | 'closed'; url: string }> {
    const i = await this.call<{ number: number; title: string; body?: string | null; state: string; html_url: string }>(
      `/repos/${owner}/${repo}/issues/${number}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
    return {
      number: i.number,
      title: i.title,
      body: (i.body ?? '').trim(),
      state: i.state === 'closed' ? 'closed' : 'open',
      url: i.html_url,
    };
  }
}
