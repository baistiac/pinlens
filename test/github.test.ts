import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import {
  FetchLike,
  GitHubClient,
  MemoryCacheStore,
  RateLimitInfo,
  ResponseLike,
} from '../src/github';
import { inspectPinnedSha, pickPinTagLabel } from '../src/resolver';

const FIXTURES_DIR = path.resolve(__dirname, '../../test/fixtures');

function loadFixture(name: string): unknown {
  const fullPath = path.join(FIXTURES_DIR, name);
  return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
}

function makeResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): ResponseLike {
  const lowerHeaders = new Map<string, string>();
  for (const [k, v] of Object.entries(headers)) {
    lowerHeaders.set(k.toLowerCase(), v);
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => lowerHeaders.get(name.toLowerCase()) ?? null,
    },
    json: async () => body,
  };
}

describe('github client (recorded fixtures + rate limit)', () => {
  const releaseLatest = loadFixture('checkout-release-latest.json');
  const matchingRefs = loadFixture('checkout-matching-refs-tags.json');
  const gitRefV7 = loadFixture('checkout-git-ref-v7.json');
  const gitRefV603 = loadFixture('checkout-git-ref-v6.0.3.json');
  const gitTagV603 = loadFixture('checkout-git-tag-v6.0.3.json');
  const commitMain = loadFixture('checkout-commit-main.json');
  const rateLimitBody = loadFixture('rate-limit-403.json');

  function createCheckoutFixtureFetch(calls: string[]): FetchLike {
    return async (url: string) => {
      calls.push(url);
      if (url.endsWith('/repos/actions/checkout/releases/latest')) {
        return makeResponse(200, releaseLatest, { 'x-ratelimit-remaining': '55' });
      }
      if (url.endsWith('/repos/actions/checkout/git/matching-refs/tags')) {
        return makeResponse(200, matchingRefs, { 'x-ratelimit-remaining': '54' });
      }
      if (url.endsWith('/repos/actions/checkout/git/ref/tags/v7')) {
        return makeResponse(200, gitRefV7, { 'x-ratelimit-remaining': '53' });
      }
      if (url.endsWith('/repos/actions/checkout/git/ref/tags/v6.0.3')) {
        return makeResponse(200, gitRefV603, { 'x-ratelimit-remaining': '52' });
      }
      if (
        url.endsWith(
          '/repos/actions/checkout/git/tags/9f698171ed81b15d1823a05fc7211befd50c8ae0'
        )
      ) {
        return makeResponse(200, gitTagV603, { 'x-ratelimit-remaining': '51' });
      }
      if (url.endsWith('/repos/actions/checkout/commits/main')) {
        return makeResponse(200, commitMain, { 'x-ratelimit-remaining': '50' });
      }
      return makeResponse(404, { message: 'Not Found' });
    };
  }

  it('loads recorded actions/checkout fixtures, resolves latest release and picks most specific tag', async () => {
    const calls: string[] = [];
    const client = new GitHubClient({ fetch: createCheckoutFixtureFetch(calls) });

    const meta = await client.getRepoMetadata('actions', 'checkout');
    assert.strictEqual(meta.status, 'ok');
    assert.strictEqual(meta.latestRelease?.tagName, 'v7.0.1');
    assert.strictEqual(
      meta.latestRelease?.commitSha,
      '3d3c42e5aac5ba805825da76410c181273ba90b1'
    );

    // Pinning v7 resolves to v7.0.1 commit and picks v7.0.1 as most specific tag
    const resolvedV7 = await client.resolveRefToCommit('actions', 'checkout', 'v7', meta);
    assert.strictEqual(resolvedV7.status, 'ok');
    assert.strictEqual(resolvedV7.commitSha, '3d3c42e5aac5ba805825da76410c181273ba90b1');
    assert.strictEqual(pickPinTagLabel('v7', resolvedV7.commitSha!, meta.tags), 'v7.0.1');

    // Inspecting v4.2.2 SHA shows it is outdated relative to v7.0.1
    const v422Inspection = inspectPinnedSha(
      { ref: '11bd71901bbe5b1630ceea73d27597364c9af683' },
      meta
    );
    assert.strictEqual(v422Inspection.status, 'outdated');
    assert.strictEqual(v422Inspection.isOutdated, true);
    assert.strictEqual(v422Inspection.bestTagForSha, 'v4.2.2');
    assert.strictEqual(v422Inspection.latestTag, 'v7.0.1');

    // Inspecting v7.0.1 SHA shows up to date with both v7.0.1 and v7
    const v7Inspection = inspectPinnedSha(
      { ref: '3d3c42e5aac5ba805825da76410c181273ba90b1' },
      meta
    );
    assert.strictEqual(v7Inspection.status, 'up-to-date');
    assert.strictEqual(v7Inspection.isOutdated, false);
    assert.deepStrictEqual(v7Inspection.tagsForSha, ['v7.0.1', 'v7']);

    // Second call uses cache (no extra network calls)
    const countAfterFirst = calls.length;
    const cached = await client.getRepoMetadata('actions', 'checkout');
    assert.strictEqual(cached.status, 'ok');
    assert.strictEqual(calls.length, countAfterFirst);
  });

  it('dereferences real annotated tag v6.0.3 to its underlying commit SHA', async () => {
    const calls: string[] = [];
    const client = new GitHubClient({ fetch: createCheckoutFixtureFetch(calls) });

    const meta = await client.getRepoMetadata('actions', 'checkout');
    const resolved = await client.resolveRefToCommit('actions', 'checkout', 'v6.0.3', meta);

    assert.strictEqual(resolved.status, 'ok');
    // Tag object SHA was 9f698171..., dereferenced commit SHA must be df4cb1c0...
    assert.strictEqual(resolved.commitSha, 'df4cb1c069e1874edd31b4311f1884172cec0e10');
    assert.ok(
      calls.some((u) =>
        u.endsWith('/git/tags/9f698171ed81b15d1823a05fc7211befd50c8ae0')
      )
    );
  });

  it('falls back to /commits/{ref} for branch refs like main', async () => {
    const calls: string[] = [];
    const client = new GitHubClient({ fetch: createCheckoutFixtureFetch(calls) });

    const resolved = await client.resolveRefToCommit('actions', 'checkout', 'main');
    assert.strictEqual(resolved.status, 'ok');
    assert.strictEqual(resolved.commitSha, 'f548e57e544e1ff5a4c46bf1e1b8685f8e4a348a');
  });

  it('deduplicates concurrent requests for the same repository', async () => {
    let releaseCalls = 0;
    let refsCalls = 0;
    const slowFetch: FetchLike = async (url: string) => {
      await new Promise((r) => setTimeout(r, 15));
      if (url.endsWith('/releases/latest')) {
        releaseCalls++;
        return makeResponse(200, releaseLatest);
      }
      if (url.endsWith('/git/matching-refs/tags')) {
        refsCalls++;
        return makeResponse(200, matchingRefs);
      }
      return makeResponse(404, {});
    };

    const client = new GitHubClient({ fetch: slowFetch });
    const [m1, m2, m3] = await Promise.all([
      client.getRepoMetadata('actions', 'checkout'),
      client.getRepoMetadata('actions', 'checkout'),
      client.getRepoMetadata('actions', 'checkout'),
    ]);

    assert.strictEqual(m1.status, 'ok');
    assert.strictEqual(m2.status, 'ok');
    assert.strictEqual(m3.status, 'ok');
    assert.strictEqual(releaseCalls, 1);
    assert.strictEqual(refsCalls, 1);
  });

  it('respects cache TTL expiration', async () => {
    let nowMs = 1_000_000;
    const calls: string[] = [];
    const client = new GitHubClient({
      fetch: createCheckoutFixtureFetch(calls),
      cache: new MemoryCacheStore(),
      getCacheTtlMs: () => 60_000,
      now: () => nowMs,
    });

    await client.getRepoMetadata('actions', 'checkout');
    const callsAfterFirst = calls.length;

    // Within TTL -> cached
    nowMs += 30_000;
    await client.getRepoMetadata('actions', 'checkout');
    assert.strictEqual(calls.length, callsAfterFirst);

    // Past TTL -> re-fetches
    nowMs += 40_000;
    await client.getRepoMetadata('actions', 'checkout');
    assert.ok(calls.length > callsAfterFirst);
  });

  it('backs off on 403 rate limit (x-ratelimit-remaining: 0), notifies once, and returns rate-limited', async () => {
    let nowMs = 1_700_000_000_000;
    const resetEpoch = Math.floor((nowMs + 120_000) / 1000);
    let fetchCount = 0;
    const notifications: RateLimitInfo[] = [];

    const limitedFetch: FetchLike = async () => {
      fetchCount++;
      return makeResponse(403, rateLimitBody, {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(resetEpoch),
      });
    };

    const client = new GitHubClient({
      fetch: limitedFetch,
      now: () => nowMs,
      onRateLimit: (info) => notifications.push(info),
    });

    const first = await client.getRepoMetadata('actions', 'checkout');
    assert.strictEqual(first.status, 'rate-limited');
    assert.strictEqual(client.isRateLimited(), true);
    assert.strictEqual(notifications.length, 1);
    assert.strictEqual(notifications[0].remaining, 0);
    assert.strictEqual(notifications[0].resetEpochSeconds, resetEpoch);

    // Subsequent requests during backoff window do NOT hit the network or spam notifications
    const fetchesAfterFirst = fetchCount;
    const second = await client.getRepoMetadata('actions', 'setup-node');
    assert.strictEqual(second.status, 'rate-limited');
    assert.strictEqual(fetchCount, fetchesAfterFirst);
    assert.strictEqual(notifications.length, 1);

    // After reset window passes, requests resume
    nowMs = resetEpoch * 1000 + 1000;
    assert.strictEqual(client.isRateLimited(), false);
  });

  it('passes Authorization header only when token provider returns a token', async () => {
    let receivedAuth: string | null = null;
    const authFetch: FetchLike = async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      receivedAuth = headers.Authorization ?? null;
      if (url.endsWith('/releases/latest')) {
        return makeResponse(200, releaseLatest);
      }
      return makeResponse(200, matchingRefs);
    };

    const client = new GitHubClient({
      fetch: authFetch,
      getToken: async () => 'test-dummy-token-value',
    });

    await client.getRepoMetadata('actions', 'checkout');
    assert.strictEqual(receivedAuth, 'Bearer test-dummy-token-value');
  });

  it('caps unauthenticated annotated-tag scan to 3 and makes 0 requests on repeated unmatched SHA lookup', async () => {
    const calls: string[] = [];
    const unmatchedSha = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
    const customFetch: FetchLike = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/releases/latest')) {
        return makeResponse(200, releaseLatest);
      }
      if (url.endsWith('/git/matching-refs/tags')) {
        // actions/checkout fixture has 5 annotated tags
        return makeResponse(200, matchingRefs);
      }
      if (url.includes('/git/tags/')) {
        const tagSha = url.split('/git/tags/')[1];
        return makeResponse(200, {
          sha: tagSha,
          object: {
            sha: '0000000000000000000000000000000000000001',
            type: 'commit',
          },
        });
      }
      return makeResponse(404, {});
    };

    const client = new GitHubClient({ fetch: customFetch });

    // First call: fetches release + refs + at most 3 annotated tag derefs (unauthenticated cap)
    await client.getRepoMetadata('actions', 'checkout', { targetSha: unmatchedSha });
    const derefCallsFirst = calls.filter((u) => u.includes('/git/tags/'));
    assert.strictEqual(derefCallsFirst.length, 3);

    // Second consecutive call with the same unmatched SHA must make 0 fetch requests
    const countAfterFirst = calls.length;
    await client.getRepoMetadata('actions', 'checkout', { targetSha: unmatchedSha });
    assert.strictEqual(calls.length - countAfterFirst, 0);
  });

  it('allows up to 10 annotated-tag derefs when authenticated and still caches scan per SHA', async () => {
    const calls: string[] = [];
    const unmatchedSha = 'cafebabecafebabecafebabecafebabecafebabe';
    const customFetch: FetchLike = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/releases/latest')) {
        return makeResponse(200, releaseLatest);
      }
      if (url.endsWith('/git/matching-refs/tags')) {
        // actions/checkout fixture has 5 annotated tags (< 10)
        return makeResponse(200, matchingRefs);
      }
      if (url.includes('/git/tags/')) {
        const tagSha = url.split('/git/tags/')[1];
        return makeResponse(200, {
          sha: tagSha,
          object: {
            sha: '0000000000000000000000000000000000000002',
            type: 'commit',
          },
        });
      }
      return makeResponse(404, {});
    };

    const client = new GitHubClient({
      fetch: customFetch,
      getToken: async () => 'dummy-auth-token',
    });

    await client.getRepoMetadata('actions', 'checkout', { targetSha: unmatchedSha });
    const derefCalls = calls.filter((u) => u.includes('/git/tags/'));
    assert.strictEqual(derefCalls.length, 5);

    const countAfterFirst = calls.length;
    await client.getRepoMetadata('actions', 'checkout', { targetSha: unmatchedSha });
    assert.strictEqual(calls.length - countAfterFirst, 0);
  });
});
