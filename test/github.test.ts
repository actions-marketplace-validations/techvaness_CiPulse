import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { apiUrl, createClient, GitHubError, redact, type FetchLike } from '../src/github.js';
import { respond } from './helpers.js';

const TOKEN = 'ghp_SECRETsecretSECRETsecret1234567890';
const tmp: string[] = [];
afterEach(() => {
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true });
});

function errorOf(p: Promise<unknown>): Promise<GitHubError> {
  return p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as GitHubError,
  );
}

describe('apiUrl', () => {
  it('resolves paths against api.github.com', () => {
    expect(apiUrl('repos/a/b')).toBe('https://api.github.com/repos/a/b');
    expect(apiUrl('/repos/a/b?x=1')).toBe('https://api.github.com/repos/a/b?x=1');
  });
  it('keeps a protocol-relative path on api.github.com', () => {
    expect(new URL(apiUrl('//evil.example/x')).host).toBe('api.github.com');
  });
  it.each([
    'https://evil.example/repos/a/b',
    'http://api.github.com/repos',
    'https://api.github.com.evil.example/x',
    'https://user:pw@api.github.com/x',
  ])('refuses %s', (u) => {
    expect(() => apiUrl(u)).toThrow(/outside api.github.com/);
  });
});

describe('client', () => {
  it('sends the token only as a header and follows Link pagination up to the limit', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetch: FetchLike = async (url, init) => {
      seen.push({ url, headers: init.headers });
      const page = Number(new URL(url).searchParams.get('page') ?? '1');
      const link = page < 3 ? { link: `<https://api.github.com/items?page=${page + 1}>; rel="next"` } : undefined;
      return respond(200, { items: [page * 10, page * 10 + 1] }, link);
    };
    const c = createClient({ token: TOKEN, fetch, cacheDir: null });
    expect(await c.paginate('items', 'items', 5)).toEqual([10, 11, 20, 21, 30]);
    expect(seen).toHaveLength(3);
    expect(seen[0]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen.every((s) => !s.url.includes(TOKEN))).toBe(true);
  });

  it('refuses a Link header that points away from api.github.com', async () => {
    const fetch: FetchLike = async () =>
      respond(200, { items: [1] }, { link: '<https://evil.example/steal>; rel="next"' });
    const c = createClient({ token: TOKEN, fetch, cacheDir: null });
    await expect(c.paginate('items', 'items', 10)).rejects.toThrow(/outside api.github.com/);
  });

  it('keeps at most `concurrency` requests in flight', async () => {
    let active = 0;
    let peak = 0;
    const fetch: FetchLike = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return respond(200, {});
    };
    const c = createClient({ token: TOKEN, fetch, cacheDir: null, concurrency: 8 });
    await Promise.all(Array.from({ length: 30 }, (_, i) => c.get(`x/${i}`)));
    expect(peak).toBe(8);
  });

  it('revalidates with the ETag and serves the cached body on 304', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cipulse-cache-'));
    tmp.push(dir);
    const sent: Record<string, string>[] = [];
    let calls = 0;
    const fetch: FetchLike = async (_url, init) => {
      sent.push(init.headers);
      calls += 1;
      return calls === 1 ? respond(200, { v: 1 }, { etag: 'W/"abc"' }) : respond(304, '');
    };
    const c = createClient({ token: TOKEN, fetch, cacheDir: dir });
    expect(await c.get('x')).toEqual({ v: 1 });
    expect(await c.get('x')).toEqual({ v: 1 });
    expect(sent[1]!['If-None-Match']).toBe('W/"abc"');
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).not.toContain(TOKEN);
  });

  it('serves an immutable answer from the cache without asking GitHub again', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cipulse-cache-'));
    tmp.push(dir);
    let calls = 0;
    const fetch: FetchLike = async () => {
      calls += 1;
      return respond(200, { jobs: [1] }, { etag: '"e1"' });
    };
    const c = createClient({ token: TOKEN, fetch, cacheDir: dir });
    await c.paginate('jobs', 'jobs', 10, { immutable: true });
    expect(await c.paginate('jobs', 'jobs', 10, { immutable: true })).toEqual([1]);
    expect(calls).toBe(1);
    await c.get('jobs');
    expect(calls).toBe(2); // a normal request still revalidates
  });

  it('waits for the rate limit to reset, then retries', async () => {
    const waits: number[] = [];
    let calls = 0;
    const now = 1_000_000_000_000;
    const fetch: FetchLike = async () => {
      calls += 1;
      return calls === 1
        ? respond(
            403,
            { message: 'API rate limit exceeded' },
            { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 30) },
          )
        : respond(200, { ok: true });
    };
    const c = createClient({
      token: TOKEN,
      fetch,
      cacheDir: null,
      now: () => now,
      sleep: async (ms) => void waits.push(ms),
    });
    expect(await c.get('x')).toEqual({ ok: true });
    expect(waits).toEqual([31_000]);
  });

  it('honours Retry-After on a secondary rate limit', async () => {
    const waits: number[] = [];
    let calls = 0;
    const fetch: FetchLike = async () => (++calls === 1 ? respond(429, {}, { 'retry-after': '7' }) : respond(200, {}));
    const c = createClient({ token: TOKEN, fetch, cacheDir: null, sleep: async (ms) => void waits.push(ms) });
    await c.get('x');
    expect(waits).toEqual([7000]);
  });

  it('gives up when the reset is too far away', async () => {
    const fetch: FetchLike = async () =>
      respond(
        403,
        { message: 'rate limit' },
        { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Date.now() / 1000 + 3600) },
      );
    const c = createClient({ token: TOKEN, fetch, cacheDir: null, sleep: async () => {} });
    const e = await errorOf(c.get('x'));
    expect(e.kind).toBe('rate-limit');
    expect(e.message).toMatch(/resets at/);
  });

  it('turns 401 and 404 into plain errors without the token', async () => {
    const c401 = createClient({
      token: TOKEN,
      fetch: async () => respond(401, { message: `bad credentials ${TOKEN}` }),
      cacheDir: null,
    });
    const e1 = await errorOf(c401.get('x'));
    expect(e1.kind).toBe('auth');
    expect(e1.message).not.toContain(TOKEN);

    const c404 = createClient({
      token: TOKEN,
      fetch: async () => respond(404, { message: 'Not Found' }),
      cacheDir: null,
    });
    const e2 = await errorOf(c404.get('repos/a/b'));
    expect(e2.kind).toBe('not-found');
    expect(e2.message).toContain('/repos/a/b');
  });

  it('redacts the token from an API message and from a network error', async () => {
    const c403 = createClient({
      token: TOKEN,
      fetch: async () => respond(403, { message: `token ${TOKEN} lacks scope` }),
      cacheDir: null,
    });
    const e1 = await errorOf(c403.get('x'));
    expect(e1.message).toContain('***');
    expect(e1.message).not.toContain(TOKEN);

    const fetch: FetchLike = async () => {
      throw new Error(`socket hang up for Bearer ${TOKEN} (${encodeURIComponent(TOKEN)})`);
    };
    const cNet = createClient({ token: TOKEN, fetch, cacheDir: null, sleep: async () => {} });
    const e2 = await errorOf(cNet.get('x'));
    expect(e2.kind).toBe('network');
    expect(e2.message).not.toContain(TOKEN);
  });

  it('retries a 502 twice before failing', async () => {
    let calls = 0;
    const fetch: FetchLike = async () => (++calls < 3 ? respond(502, 'bad gateway') : respond(200, { ok: 1 }));
    const c = createClient({ token: TOKEN, fetch, cacheDir: null, sleep: async () => {} });
    expect(await c.get('x')).toEqual({ ok: 1 });
    expect(calls).toBe(3);
  });
});

describe('redact', () => {
  it('replaces the raw, URL-encoded and base64 forms', () => {
    const t = 'abc+def/ghi=';
    const s = `${t} ${encodeURIComponent(t)} ${Buffer.from(t).toString('base64')}`;
    expect(redact(s, t)).toBe('*** *** ***');
  });
  it('leaves text alone without a token', () => {
    expect(redact('hello', undefined)).toBe('hello');
  });
});
