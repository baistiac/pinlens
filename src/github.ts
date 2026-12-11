import { parseSemver, compareSemver, isPrerelease } from './semver';

export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface CacheStore {
  get<T>(key: string): CacheEntry<T> | undefined;
  set<T>(key: string, entry: CacheEntry<T>): void | Promise<void>;
  delete?(key: string): void | Promise<void>;
  clear?(): void | Promise<void>;
}

export class MemoryCacheStore implements CacheStore {
  private readonly map = new Map<string, CacheEntry<unknown>>();

  get<T>(key: string): CacheEntry<T> | undefined {
    return this.map.get(key) as CacheEntry<T> | undefined;
  }

  set<T>(key: string, entry: CacheEntry<T>): void {
    this.map.set(key, entry);
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

export interface HeadersLike {
  get(name: string): string | null;
}

export interface ResponseLike {
  ok: boolean;
  status: number;
  headers: HeadersLike;
  json(): Promise<unknown>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<ResponseLike>;

export interface RateLimitInfo {
  remaining: number | null;
  resetEpochSeconds: number | null;
  limitedUntilMs: number | null;
}

export interface RepoTagRef {
  name: string;
  objectSha: string;
  objectType: string;
  commitSha?: string;
}

export interface LatestReleaseInfo {
  tagName: string;
  htmlUrl?: string;
  publishedAt?: string;
  prerelease: boolean;
  commitSha?: string;
}

export type MetadataStatus = 'ok' | 'rate-limited' | 'not-found' | 'error';

export interface RepoMetadata {
  owner: string;
  repo: string;
  tags: RepoTagRef[];
  latestRelease: LatestReleaseInfo | null;
  fetchedAt: number;
  status: MetadataStatus;
}

export interface ResolvedRefCommit {
  status: MetadataStatus;
  commitSha?: string;
  ref: string;
}

export interface GitHubClientOptions {
  fetch?: FetchLike;
  cache?: CacheStore;
  getCacheTtlMs?: () => number;
  getToken?: () => Promise<string | undefined>;
  onRateLimit?: (info: RateLimitInfo) => void;
  now?: () => number;
  userAgent?: string;
}

const API_BASE = 'https://api.github.com';
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const TAG_OBJECT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Tag objects are immutable; cache 7 days
const MAX_ANNOTATED_DEREF_SCAN_UNAUTH = 3;
const MAX_ANNOTATED_DEREF_SCAN_AUTH = 10;

interface ApiResult<T> {
  status: MetadataStatus;
  data?: T;
}

interface RawGitRef {
  ref?: string;
  object?: {
    sha?: string;
    type?: string;
  };
}

interface RawGitTagObject {
  sha?: string;
  object?: {
    sha?: string;
    type?: string;
  };
}

interface RawRelease {
  tag_name?: string;
  html_url?: string;
  published_at?: string;
  prerelease?: boolean;
}

interface RawCommit {
  sha?: string;
}

export class GitHubClient {
  private readonly fetchFn: FetchLike;
  private readonly cache: CacheStore;
  private readonly getCacheTtlMs: () => number;
  private readonly getToken?: () => Promise<string | undefined>;
  private readonly onRateLimit?: (info: RateLimitInfo) => void;
  private readonly now: () => number;
  private readonly userAgent: string;

  private readonly inFlight = new Map<string, Promise<unknown>>();
  private rateLimitedUntilMs = 0;
  private rateLimitNotifiedUntilMs = 0;
  private lastRateLimitInfo: RateLimitInfo = {
    remaining: null,
    resetEpochSeconds: null,
    limitedUntilMs: null,
  };

  constructor(options: GitHubClientOptions = {}) {
    this.fetchFn =
      options.fetch ??
      ((url, init) => {
        return globalThis.fetch(url, init) as Promise<ResponseLike>;
      });
    this.cache = options.cache ?? new MemoryCacheStore();
    this.getCacheTtlMs = options.getCacheTtlMs ?? (() => DEFAULT_TTL_MS);
    this.getToken = options.getToken;
    this.onRateLimit = options.onRateLimit;
    this.now = options.now ?? (() => Date.now());
    this.userAgent = options.userAgent ?? 'PinLens-VSCode/0.1.0';
  }

  public getRateLimitInfo(): RateLimitInfo {
    return { ...this.lastRateLimitInfo };
  }

  public isRateLimited(): boolean {
    return this.now() < this.rateLimitedUntilMs;
  }

  public clearRateLimitBackoff(): void {
    this.rateLimitedUntilMs = 0;
    this.rateLimitNotifiedUntilMs = 0;
  }

  private repoCacheKey(owner: string, repo: string): string {
    return `repo:${owner.toLowerCase()}/${repo.toLowerCase()}`;
  }

  private tagObjectCacheKey(owner: string, repo: string, tagSha: string): string {
    return `tagobj:${owner.toLowerCase()}/${repo.toLowerCase()}@${tagSha.toLowerCase()}`;
  }

  private commitRefCacheKey(owner: string, repo: string, ref: string): string {
    return `commit:${owner.toLowerCase()}/${repo.toLowerCase()}@${ref}`;
  }

  private annotatedScanCacheKey(owner: string, repo: string, sha: string): string {
    return `annotated-scan:${owner.toLowerCase()}/${repo.toLowerCase()}@${sha.toLowerCase()}`;
  }

  private async hasAuthToken(): Promise<boolean> {
    if (!this.getToken) {
      return false;
    }
    try {
      const token = await this.getToken();
      return Boolean(token);
    } catch {
      return false;
    }
  }

  private getValidCache<T>(key: string): T | undefined {
    const entry = this.cache.get<T>(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt <= this.now()) {
      return undefined;
    }
    return entry.value;
  }

  private async setCache<T>(key: string, value: T, ttlMs?: number): Promise<void> {
    const effectiveTtl = ttlMs ?? Math.max(60_000, this.getCacheTtlMs());
    await this.cache.set(key, {
      value,
      expiresAt: this.now() + effectiveTtl,
    });
  }

  /**
   * Returns cached RepoMetadata without making any network requests.
   */
  public getCachedRepoMetadata(owner: string, repo: string): RepoMetadata | undefined {
    return this.getValidCache<RepoMetadata>(this.repoCacheKey(owner, repo));
  }

  public async invalidateRepo(owner: string, repo: string): Promise<void> {
    if (this.cache.delete) {
      await this.cache.delete(this.repoCacheKey(owner, repo));
    }
  }

  public async clearCache(): Promise<void> {
    if (this.cache.clear) {
      await this.cache.clear();
    }
  }

  private dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }
    const promise = fn().finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private async requestJson<T>(path: string): Promise<ApiResult<T>> {
    if (this.isRateLimited()) {
      return { status: 'rate-limited' };
    }

    const url = `${API_BASE}${path}`;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': this.userAgent,
      'X-GitHub-Api-Version': '2022-11-28',
    };

    if (this.getToken) {
      try {
        const token = await this.getToken();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
      } catch {
        // Ignore auth retrieval errors; fall back to unauthenticated
      }
    }

    let response: ResponseLike;
    try {
      response = await this.fetchFn(url, { method: 'GET', headers });
    } catch {
      return { status: 'error' };
    }

    const remainingHeader = response.headers.get('x-ratelimit-remaining');
    const resetHeader = response.headers.get('x-ratelimit-reset');
    const retryAfterHeader = response.headers.get('retry-after');

    const remaining = remainingHeader !== null ? Number(remainingHeader) : null;
    const resetEpochSeconds = resetHeader !== null ? Number(resetHeader) : null;

    if (remaining !== null && !Number.isNaN(remaining)) {
      this.lastRateLimitInfo.remaining = remaining;
    }
    if (resetEpochSeconds !== null && !Number.isNaN(resetEpochSeconds)) {
      this.lastRateLimitInfo.resetEpochSeconds = resetEpochSeconds;
    }

    const isRateLimitResponse =
      response.status === 429 ||
      (response.status === 403 && (remaining === 0 || retryAfterHeader !== null));

    if (isRateLimitResponse) {
      const nowMs = this.now();
      let limitedUntilMs = nowMs + 60_000;
      if (retryAfterHeader !== null && !Number.isNaN(Number(retryAfterHeader))) {
        limitedUntilMs = nowMs + Math.max(1, Number(retryAfterHeader)) * 1000;
      } else if (resetEpochSeconds !== null && !Number.isNaN(resetEpochSeconds)) {
        const resetMs = resetEpochSeconds * 1000;
        limitedUntilMs = resetMs > nowMs ? resetMs : nowMs + 60_000;
      }

      this.rateLimitedUntilMs = limitedUntilMs;
      this.lastRateLimitInfo.limitedUntilMs = limitedUntilMs;

      if (this.onRateLimit && this.rateLimitNotifiedUntilMs < limitedUntilMs) {
        this.rateLimitNotifiedUntilMs = limitedUntilMs;
        this.onRateLimit(this.getRateLimitInfo());
      }

      return { status: 'rate-limited' };
    }

    if (response.status === 404) {
      return { status: 'not-found' };
    }

    if (!response.ok) {
      return { status: 'error' };
    }

    try {
      const data = (await response.json()) as T;
      return { status: 'ok', data };
    } catch {
      return { status: 'error' };
    }
  }

  /**
   * Dereferences an annotated git tag object SHA to its underlying commit SHA.
   * Follows nested tag objects if necessary.
   */
  public async dereferenceTagObject(
    owner: string,
    repo: string,
    tagSha: string
  ): Promise<ApiResult<string>> {
    const cacheKey = this.tagObjectCacheKey(owner, repo, tagSha);
    const cached = this.getValidCache<string>(cacheKey);
    if (cached) {
      return { status: 'ok', data: cached };
    }

    return this.dedupe(cacheKey, async () => {
      let currentSha = tagSha;
      for (let depth = 0; depth < 5; depth++) {
        const res = await this.requestJson<RawGitTagObject>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/tags/${encodeURIComponent(currentSha)}`
        );
        if (res.status !== 'ok' || !res.data?.object?.sha) {
          return { status: res.status };
        }
        if (res.data.object.type === 'commit') {
          await this.setCache(cacheKey, res.data.object.sha, TAG_OBJECT_TTL_MS);
          return { status: 'ok', data: res.data.object.sha };
        }
        if (res.data.object.type === 'tag') {
          currentSha = res.data.object.sha;
          continue;
        }
        return { status: 'error' };
      }
      return { status: 'error' };
    });
  }

  /**
   * Fetches (or returns cached) tag refs and latest release metadata for a repository.
   */
  public async getRepoMetadata(
    owner: string,
    repo: string,
    options?: { forceRefresh?: boolean; targetSha?: string }
  ): Promise<RepoMetadata> {
    const cacheKey = this.repoCacheKey(owner, repo);
    if (!options?.forceRefresh) {
      const cached = this.getValidCache<RepoMetadata>(cacheKey);
      if (cached) {
        if (options?.targetSha) {
          await this.ensureAnnotatedTagsCheckedForSha(cached, options.targetSha);
        }
        return cached;
      }
    }

    const meta = await this.dedupe(`fetch:${cacheKey}`, async (): Promise<RepoMetadata> => {
      const [releaseRes, refsRes] = await Promise.all([
        this.requestJson<RawRelease>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`
        ),
        this.requestJson<RawGitRef[]>(
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/matching-refs/tags`
        ),
      ]);

      if (releaseRes.status === 'rate-limited' || refsRes.status === 'rate-limited') {
        return {
          owner,
          repo,
          tags: [],
          latestRelease: null,
          fetchedAt: this.now(),
          status: 'rate-limited',
        };
      }

      if (refsRes.status === 'not-found' && releaseRes.status === 'not-found') {
        return {
          owner,
          repo,
          tags: [],
          latestRelease: null,
          fetchedAt: this.now(),
          status: 'not-found',
        };
      }

      if (refsRes.status === 'error' && releaseRes.status !== 'ok') {
        return {
          owner,
          repo,
          tags: [],
          latestRelease: null,
          fetchedAt: this.now(),
          status: 'error',
        };
      }

      const tags: RepoTagRef[] = [];
      if (refsRes.status === 'ok' && Array.isArray(refsRes.data)) {
        for (const raw of refsRes.data) {
          if (!raw.ref || !raw.object?.sha || !raw.object?.type) {
            continue;
          }
          const name = raw.ref.replace(/^refs\/tags\//, '');
          const isCommit = raw.object.type === 'commit';
          tags.push({
            name,
            objectSha: raw.object.sha,
            objectType: raw.object.type,
            commitSha: isCommit ? raw.object.sha : undefined,
          });
        }
      }

      let latestRelease: LatestReleaseInfo | null = null;
      if (releaseRes.status === 'ok' && releaseRes.data?.tag_name) {
        latestRelease = {
          tagName: releaseRes.data.tag_name,
          htmlUrl: releaseRes.data.html_url,
          publishedAt: releaseRes.data.published_at,
          prerelease: Boolean(releaseRes.data.prerelease),
        };

        // Resolve latest release commit SHA
        const matchingTag = tags.find((t) => t.name === latestRelease!.tagName);
        if (matchingTag) {
          if (matchingTag.commitSha) {
            latestRelease.commitSha = matchingTag.commitSha;
          } else if (matchingTag.objectType === 'tag') {
            const deref = await this.dereferenceTagObject(owner, repo, matchingTag.objectSha);
            if (deref.status === 'ok' && deref.data) {
              matchingTag.commitSha = deref.data;
              latestRelease.commitSha = deref.data;
            }
          }
        } else {
          // Latest release tag wasn't in matching-refs (e.g., paginated/huge tag list); query directly
          const direct = await this.resolveTagRefToCommit(owner, repo, latestRelease.tagName);
          if (direct.status === 'ok' && direct.commitSha) {
            latestRelease.commitSha = direct.commitSha;
          }
        }
      }

      const result: RepoMetadata = {
        owner,
        repo,
        tags,
        latestRelease,
        fetchedAt: this.now(),
        status: 'ok',
      };

      await this.setCache(cacheKey, result);
      return result;
    });

    if (meta.status === 'ok' && options?.targetSha) {
      await this.ensureAnnotatedTagsCheckedForSha(meta, options.targetSha, {
        forceRefresh: options.forceRefresh,
      });
    }

    return meta;
  }

  /**
   * If a pinned commit SHA doesn't match an already-resolved 3-part semver tag,
   * dereference a bounded number of recent annotated tags (3 unauthenticated,
   * 10 authenticated) and remember per (owner/repo, sha) that the scan was done
   * so repeated CodeLens refreshes do not redo the scan within TTL.
   */
  private async ensureAnnotatedTagsCheckedForSha(
    meta: RepoMetadata,
    targetSha: string,
    options?: { forceRefresh?: boolean }
  ): Promise<void> {
    const normalized = targetSha.toLowerCase();
    const alreadyHasSpecificTag = meta.tags.some((t) => {
      if (!t.commitSha || t.commitSha.toLowerCase() !== normalized) {
        return false;
      }
      const parsed = parseSemver(t.name);
      return Boolean(parsed && parsed.specificity === 3);
    });
    if (alreadyHasSpecificTag) {
      return;
    }

    const scanKey = this.annotatedScanCacheKey(meta.owner, meta.repo, normalized);
    if (!options?.forceRefresh && this.getValidCache<boolean>(scanKey)) {
      return;
    }

    await this.dedupe(`scan:${scanKey}`, async () => {
      if (!options?.forceRefresh && this.getValidCache<boolean>(scanKey)) {
        return;
      }

      const unresolvedAnnotated = meta.tags.filter(
        (t) => t.objectType === 'tag' && !t.commitSha
      );
      if (unresolvedAnnotated.length === 0) {
        await this.setCache(scanKey, true);
        return;
      }

      // Prioritize highest semver annotated tags first
      const sorted = [...unresolvedAnnotated].sort((a, b) => {
        const pa = parseSemver(a.name);
        const pb = parseSemver(b.name);
        if (pa && pb) {
          const aPre = isPrerelease(pa);
          const bPre = isPrerelease(pb);
          if (aPre !== bPre) {
            return aPre ? 1 : -1;
          }
          return -compareSemver(pa, pb);
        }
        if (pa) return -1;
        if (pb) return 1;
        return b.name.localeCompare(a.name);
      });

      const authenticated = await this.hasAuthToken();
      const maxScan = authenticated
        ? MAX_ANNOTATED_DEREF_SCAN_AUTH
        : MAX_ANNOTATED_DEREF_SCAN_UNAUTH;

      let updated = false;
      let hitRateLimit = false;
      const limit = Math.min(sorted.length, maxScan);
      for (let i = 0; i < limit; i++) {
        const tag = sorted[i];
        const deref = await this.dereferenceTagObject(meta.owner, meta.repo, tag.objectSha);
        if (deref.status === 'rate-limited') {
          hitRateLimit = true;
          break;
        }
        if (deref.status === 'ok' && deref.data) {
          tag.commitSha = deref.data;
          updated = true;
          if (deref.data.toLowerCase() === normalized) {
            break;
          }
        }
      }

      if (updated) {
        await this.setCache(this.repoCacheKey(meta.owner, meta.repo), meta);
      }
      if (!hitRateLimit) {
        await this.setCache(scanKey, true);
      }
    });
  }

  private async resolveTagRefToCommit(
    owner: string,
    repo: string,
    tagName: string
  ): Promise<ResolvedRefCommit> {
    const refRes = await this.requestJson<RawGitRef>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/tags/${encodeURIComponent(tagName)}`
    );
    if (refRes.status !== 'ok' || !refRes.data?.object?.sha) {
      return { status: refRes.status, ref: tagName };
    }
    if (refRes.data.object.type === 'commit') {
      return { status: 'ok', commitSha: refRes.data.object.sha, ref: tagName };
    }
    if (refRes.data.object.type === 'tag') {
      const deref = await this.dereferenceTagObject(owner, repo, refRes.data.object.sha);
      return { status: deref.status, commitSha: deref.data, ref: tagName };
    }
    return { status: 'error', ref: tagName };
  }

  /**
   * Resolves any tag or branch ref (e.g. `v4`, `v6.0.3`, `main`) to its underlying 40-hex commit SHA.
   * Always dereferences annotated tags to the commit SHA.
   */
  public async resolveRefToCommit(
    owner: string,
    repo: string,
    ref: string,
    existingMeta?: RepoMetadata
  ): Promise<ResolvedRefCommit> {
    const cacheKey = this.commitRefCacheKey(owner, repo, ref);
    const cached = this.getValidCache<string>(cacheKey);
    if (cached) {
      return { status: 'ok', commitSha: cached, ref };
    }

    // Check existing repo metadata tags first
    if (existingMeta && existingMeta.status === 'ok') {
      const found = existingMeta.tags.find((t) => t.name === ref);
      if (found) {
        if (found.commitSha) {
          await this.setCache(cacheKey, found.commitSha);
          return { status: 'ok', commitSha: found.commitSha, ref };
        }
        if (found.objectType === 'tag') {
          const deref = await this.dereferenceTagObject(owner, repo, found.objectSha);
          if (deref.status === 'ok' && deref.data) {
            found.commitSha = deref.data;
            await this.setCache(cacheKey, deref.data);
            await this.setCache(this.repoCacheKey(owner, repo), existingMeta);
            return { status: 'ok', commitSha: deref.data, ref };
          }
          return { status: deref.status, ref };
        }
      }
    }

    return this.dedupe(cacheKey, async (): Promise<ResolvedRefCommit> => {
      // 1. Try /git/ref/tags/{ref}
      const tagRes = await this.resolveTagRefToCommit(owner, repo, ref);
      if (tagRes.status === 'ok' && tagRes.commitSha) {
        await this.setCache(cacheKey, tagRes.commitSha);
        return tagRes;
      }
      if (tagRes.status === 'rate-limited') {
        return tagRes;
      }

      // 2. Fallback to /commits/{ref} (handles branches like main, short SHAs, etc.)
      const commitRes = await this.requestJson<RawCommit>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`
      );
      if (commitRes.status === 'ok' && commitRes.data?.sha) {
        await this.setCache(cacheKey, commitRes.data.sha);
        return { status: 'ok', commitSha: commitRes.data.sha, ref };
      }
      return { status: commitRes.status, ref };
    });
  }
}
