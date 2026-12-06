import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const API_HOST = 'api.github.com';
const API = `https://${API_HOST}/`;

/** The slice of the Fetch API cipulse uses, so tests can inject recorded responses. */
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; method?: string; body?: string },
) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

export type ErrorKind = 'auth' | 'not-found' | 'rate-limit' | 'network' | 'api';

/** Every error the client throws. Its message never contains the token. */
export class GitHubError extends Error {
  constructor(
    message: string,
    readonly kind: ErrorKind,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GitHubError';
  }
}

export interface ClientOptions {
  token: string;
  fetch?: FetchLike;
  /** Where ETag responses are kept. null switches the cache off. */
  cacheDir?: string | null;
  /** Requests in flight at once. */
  concurrency?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Longest wait for a rate limit to reset before giving up. */
  maxWaitMs?: number;
  userAgent?: string;
  /**
   * The API root, `https://api.github.com/` by default; `https://gitlab.com/api/v4/` for GitLab. Every request must
   * stay under it: the token never goes anywhere else.
   */
  base?: string;
  /** The auth and media headers for a token. Default: GitHub's. An empty token sends no auth header. */
  headers?: (token: string) => Record<string, string>;
  /** What to tell the user when the token is rejected (401). */
  tokenHelp?: string;
}

export interface RequestOptions {
  /**
   * The answer can never change (the jobs of a finished run attempt), so a cached copy is used without asking
   * GitHub again. Everything else is revalidated with its ETag.
   */
  immutable?: boolean;
  /** Never read or write the disk cache: for job logs, which can hold output nobody wants kept on disk. */
  noStore?: boolean;
}

export interface Client {
  get<T>(apiPath: string, opts?: RequestOptions): Promise<T>;
  /** Follows `Link: rel="next"` until `limit` items of `key` are collected or pages run out. */
  paginate<T>(apiPath: string, key: string, limit: number, opts?: RequestOptions): Promise<T[]>;
  /** A response that is not JSON, such as a GitLab job log. */
  text(apiPath: string, opts?: RequestOptions): Promise<string>;
  /**
   * A write (POST or PATCH), used only by the GitHub Action to open, update and close its one issue. Never cached,
   * and never retried after a network error or a 5xx: the write may have happened, and a retry would duplicate it.
   */
  send<T>(method: 'POST' | 'PATCH', apiPath: string, body: unknown): Promise<T>;
}

export function defaultCacheDir(): string {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'cipulse');
}

/** Replaces every occurrence of the token (and its common encodings) with `***`. */
export function redact(text: string, token: string | undefined): string {
  if (!token || token.length < 4) return text;
  let out = text;
  for (const form of [token, encodeURIComponent(token), Buffer.from(token).toString('base64')]) {
    out = out.split(form).join('***');
  }
  return out;
}

/** Resolves a path against the API root and refuses anything that would leave it (api.github.com by default). */
export function apiUrl(apiPath: string, base: string = API): string {
  const root = new URL(base);
  const refuse = () =>
    new GitHubError(`Refusing a request outside ${root.host}${root.pathname === '/' ? '' : root.pathname}.`, 'api');
  if (/^[a-z][a-z0-9+.-]*:/i.test(apiPath) && !apiPath.startsWith(base)) throw refuse();
  const url = new URL(apiPath.startsWith(base) ? apiPath : apiPath.replace(/^\/+/, ''), base);
  if (
    url.protocol !== 'https:' ||
    url.host !== root.host ||
    url.username ||
    url.password ||
    !url.pathname.startsWith(root.pathname)
  ) {
    throw refuse();
  }
  return url.toString();
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function nextLink(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (m) return m[1]!;
  }
  return null;
}

function limiter(n: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: (() => void)[] = [];
  return async (fn) => {
    if (active >= n) await new Promise<void>((resolve) => queue.push(resolve));
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      queue.shift()?.();
    }
  };
}

interface CacheEntry {
  etag: string;
  body: string;
  link: string | null;
}

export function createClient(opts: ClientOptions): Client {
  const { token } = opts;
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const maxWaitMs = opts.maxWaitMs ?? 5 * 60_000;
  const cacheDir = opts.cacheDir === undefined ? defaultCacheDir() : opts.cacheDir;
  const limit = limiter(Math.max(1, opts.concurrency ?? 8));
  const base = opts.base ?? API;
  const host = new URL(base).host;
  const authHeaders = opts.headers ?? githubHeaders;
  const tokenHelp = opts.tokenHelp ?? 'Set GITHUB_TOKEN or GH_TOKEN, or run `gh auth login`.';

  const cacheFile = (url: string): string | null =>
    cacheDir ? path.join(cacheDir, `${createHash('sha256').update(url).digest('hex')}.json`) : null;

  function readCache(url: string): CacheEntry | null {
    const f = cacheFile(url);
    if (!f) return null;
    try {
      const e = JSON.parse(readFileSync(f, 'utf8')) as CacheEntry;
      return typeof e.etag === 'string' && typeof e.body === 'string' ? e : null;
    } catch {
      return null;
    }
  }

  function writeCache(url: string, entry: CacheEntry): void {
    const f = cacheFile(url);
    if (!f) return;
    try {
      mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
      writeFileSync(f, JSON.stringify(entry), { mode: 0o600 });
    } catch {
      // A cache that cannot be written only costs speed.
    }
  }

  const clean = (s: string): string => redact(s, token);

  async function request(
    url: string,
    ro: RequestOptions = {},
    write?: { method: 'POST' | 'PATCH'; body: string },
  ): Promise<{ body: string; link: string | null }> {
    const cached = write || ro.noStore ? null : readCache(url);
    if (cached && ro.immutable) return { body: cached.body, link: cached.link };
    const headers: Record<string, string> = { ...authHeaders(token), 'User-Agent': opts.userAgent ?? 'cipulse' };
    if (cached) headers['If-None-Match'] = cached.etag;
    if (write) headers['Content-Type'] = 'application/json';

    for (let attempt = 0; ; attempt++) {
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await limit(() => doFetch(url, write ? { headers, ...write } : { headers }));
      } catch (e) {
        if (attempt < 2 && !write) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        const why = e instanceof Error ? e.message : String(e);
        throw new GitHubError(clean(`Could not reach ${host}: ${why}`), 'network');
      }
      if (res.status === 304 && cached) return { body: cached.body, link: cached.link };
      if (res.status >= 200 && res.status < 300) {
        const body = await res.text();
        const link = res.headers.get('link');
        const etag = res.headers.get('etag');
        if (etag && !write && !ro.noStore) writeCache(url, { etag, body, link });
        return { body, link };
      }
      const text = await res.text().catch(() => '');
      let apiMessage: string;
      try {
        apiMessage = String((JSON.parse(text) as { message?: unknown }).message ?? '');
      } catch {
        apiMessage = text.slice(0, 200);
      }
      const where = new URL(url).pathname;

      // GitHub sends x-ratelimit-*, GitLab ratelimit-*; both send retry-after on a 429.
      const remaining = res.headers.get('x-ratelimit-remaining') ?? res.headers.get('ratelimit-remaining');
      const retryAfter = res.headers.get('retry-after');
      const limited =
        res.status === 429 ||
        (res.status === 403 && (remaining === '0' || retryAfter !== null || /rate limit/i.test(apiMessage)));
      if (limited) {
        const reset = Number(res.headers.get('x-ratelimit-reset') ?? res.headers.get('ratelimit-reset'));
        const waitMs = retryAfter
          ? Number(retryAfter) * 1000
          : remaining === '0' && reset
            ? reset * 1000 - now() + 1000
            : 60_000 * (attempt + 1);
        if (attempt < 3 && waitMs <= maxWaitMs) {
          await sleep(Math.max(waitMs, 0));
          continue;
        }
        const when = reset ? ` It resets at ${new Date(reset * 1000).toISOString()}.` : '';
        throw new GitHubError(clean(`${host} rate limit reached.${when}`), 'rate-limit', res.status);
      }
      if (res.status >= 500 && attempt < 2 && !write) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 401) {
        throw new GitHubError(`${host} rejected the token (401). ${tokenHelp}`, 'auth', 401);
      }
      if (res.status === 404) {
        throw new GitHubError(
          clean(`Not found: ${where}. It does not exist, or the token cannot read it.`),
          'not-found',
          404,
        );
      }
      throw new GitHubError(
        clean(`${host} answered ${res.status} for ${where}${apiMessage ? `: ${apiMessage}` : ''}`),
        res.status === 403 ? 'auth' : 'api',
        res.status,
      );
    }
  }

  const url = (apiPath: string): string => apiUrl(apiPath, base);

  async function get<T>(apiPath: string, ro?: RequestOptions): Promise<T> {
    const { body } = await request(url(apiPath), ro);
    try {
      return JSON.parse(body) as T;
    } catch {
      throw new GitHubError(`${host} sent a response that is not JSON for ${new URL(url(apiPath)).pathname}.`, 'api');
    }
  }

  async function text(apiPath: string, ro?: RequestOptions): Promise<string> {
    return (await request(url(apiPath), ro)).body;
  }

  async function paginate<T>(apiPath: string, key: string, max: number, ro?: RequestOptions): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = url(apiPath);
    while (next && out.length < max) {
      const { body, link }: { body: string; link: string | null } = await request(next, ro);
      // GitHub wraps a page in an object (`key`); GitLab sends the array itself (key '').
      const parsed = JSON.parse(body) as unknown;
      const page = key ? (parsed as Record<string, unknown>)[key] : parsed;
      if (!Array.isArray(page) || page.length === 0) break;
      out.push(...(page as T[]));
      const n = nextLink(link);
      next = n ? url(n) : null;
    }
    return out.slice(0, max);
  }

  async function send<T>(method: 'POST' | 'PATCH', apiPath: string, payload: unknown): Promise<T> {
    const { body } = await request(url(apiPath), {}, { method, body: JSON.stringify(payload) });
    try {
      return JSON.parse(body) as T;
    } catch {
      throw new GitHubError(`${host} sent a response that is not JSON for ${new URL(url(apiPath)).pathname}.`, 'api');
    }
  }

  return { get, paginate, send, text };
}
