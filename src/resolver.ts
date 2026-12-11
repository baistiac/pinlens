import { RemoteUsesRef } from './parser';
import { MetadataStatus, RepoMetadata, RepoTagRef } from './github';
import {
  compareSemver,
  isPrerelease,
  ParsedSemver,
  parseSemver,
  pickHighestStableSemverTag,
  pickMostSpecificTag,
  sortTagsForDisplay,
} from './semver';

export interface LatestTarget {
  tagName: string;
  commitSha?: string;
  htmlUrl?: string;
}

export interface ShaInspectionResult {
  status: 'up-to-date' | 'outdated' | 'unknown';
  tagsForSha: string[];
  bestTagForSha?: string;
  latestTag?: string;
  latestSha?: string;
  latestUrl?: string;
  isOutdated: boolean;
  isMajorUpgrade: boolean;
  /** Highest stable semver release tag within the pinned tag's major line (e.g. v4.4.0) */
  latestInCurrentMajor?: string;
  reason?: MetadataStatus | 'no-releases' | 'untagged-sha';
}

export interface LineTextEdit {
  line: number;
  startCol: number;
  endCol: number;
  newText: string;
}

/**
 * Returns all tag names pointing to the given commit SHA, ordered with the most
 * specific / highest semver tag first (e.g. `["v4.2.2", "v4"]`).
 */
export function findTagsForSha(tags: RepoTagRef[], sha: string): string[] {
  const target = sha.toLowerCase();
  const matched: string[] = [];

  for (const tag of tags) {
    const resolved =
      tag.commitSha ?? (tag.objectType === 'commit' ? tag.objectSha : undefined);
    if (resolved && resolved.toLowerCase() === target) {
      matched.push(tag.name);
    }
  }

  return sortTagsForDisplay(matched);
}

/**
 * Determines the latest stable release target for a repository.
 * Prefers the GitHub latest release, falling back to the highest stable semver tag.
 */
export function determineLatestRelease(meta: RepoMetadata): LatestTarget | null {
  if (meta.latestRelease) {
    let commitSha = meta.latestRelease.commitSha;
    if (!commitSha) {
      const matched = meta.tags.find((t) => t.name === meta.latestRelease!.tagName);
      if (matched) {
        commitSha =
          matched.commitSha ??
          (matched.objectType === 'commit' ? matched.objectSha : undefined);
      }
    }
    return {
      tagName: meta.latestRelease.tagName,
      commitSha,
      htmlUrl: meta.latestRelease.htmlUrl,
    };
  }

  const highestTagName = pickHighestStableSemverTag(meta.tags.map((t) => t.name));
  if (!highestTagName) {
    return null;
  }

  const matched = meta.tags.find((t) => t.name === highestTagName);
  const commitSha = matched
    ? matched.commitSha ?? (matched.objectType === 'commit' ? matched.objectSha : undefined)
    : undefined;

  return {
    tagName: highestTagName,
    commitSha,
  };
}

/**
 * Returns true if upgrading from `currentTag` to `latestTag` crosses into a higher
 * semver major version (e.g. v4.0.3 -> v7.2.0).
 */
export function isMajorUpgrade(currentTag?: string, latestTag?: string): boolean {
  if (!currentTag || !latestTag) {
    return false;
  }
  const current = parseSemver(currentTag);
  const latest = parseSemver(latestTag);
  if (!current || !latest) {
    return false;
  }
  return latest.major > current.major;
}

/**
 * Finds the highest stable semver tag in `tags` matching the given `major` version
 * without making any additional API calls.
 */
export function findLatestInMajor(tags: RepoTagRef[], major: number): string | undefined {
  let bestName: string | undefined;
  let bestParsed: ParsedSemver | undefined;

  for (const tag of tags) {
    const parsed = parseSemver(tag.name);
    if (!parsed || isPrerelease(parsed) || parsed.major !== major) {
      continue;
    }
    if (!bestParsed) {
      bestName = tag.name;
      bestParsed = parsed;
      continue;
    }
    const cmp = compareSemver(parsed, bestParsed);
    if (
      cmp > 0 ||
      (cmp === 0 && parsed.specificity > bestParsed.specificity) ||
      (cmp === 0 &&
        parsed.specificity === bestParsed.specificity &&
        parsed.hasVPrefix &&
        !bestParsed.hasVPrefix)
    ) {
      bestName = tag.name;
      bestParsed = parsed;
    }
  }

  return bestName;
}

/**
 * Inspects a SHA-pinned remote action reference against repository metadata
 * to determine matching tags and whether a newer release is available.
 */
export function inspectPinnedSha(
  ref: Pick<RemoteUsesRef, 'ref'>,
  meta: RepoMetadata
): ShaInspectionResult {
  if (meta.status !== 'ok') {
    return {
      status: 'unknown',
      tagsForSha: [],
      isOutdated: false,
      isMajorUpgrade: false,
      reason: meta.status,
    };
  }

  const tagsForSha = findTagsForSha(meta.tags, ref.ref);
  const bestTagForSha = pickMostSpecificTag(tagsForSha);
  const latest = determineLatestRelease(meta);

  const currentSemver = bestTagForSha ? parseSemver(bestTagForSha) : null;
  const latestInCurrentMajor = currentSemver
    ? findLatestInMajor(meta.tags, currentSemver.major)
    : undefined;

  if (!latest) {
    return {
      status: 'unknown',
      tagsForSha,
      bestTagForSha,
      isOutdated: false,
      isMajorUpgrade: false,
      latestInCurrentMajor,
      reason: 'no-releases',
    };
  }

  // Exact commit match with latest release
  if (latest.commitSha && latest.commitSha.toLowerCase() === ref.ref.toLowerCase()) {
    return {
      status: 'up-to-date',
      tagsForSha,
      bestTagForSha,
      latestTag: latest.tagName,
      latestSha: latest.commitSha,
      latestUrl: latest.htmlUrl,
      isOutdated: false,
      isMajorUpgrade: false,
      latestInCurrentMajor,
    };
  }

  // Exact tag name match with latest release
  if (tagsForSha.includes(latest.tagName)) {
    return {
      status: 'up-to-date',
      tagsForSha,
      bestTagForSha,
      latestTag: latest.tagName,
      latestSha: latest.commitSha,
      latestUrl: latest.htmlUrl,
      isOutdated: false,
      isMajorUpgrade: false,
      latestInCurrentMajor,
    };
  }

  // Compare best semver tag at this SHA against latest release tag
  if (bestTagForSha) {
    const latestSemver = parseSemver(latest.tagName);
    if (currentSemver && latestSemver) {
      const cmp = compareSemver(currentSemver, latestSemver);
      if (cmp >= 0) {
        return {
          status: 'up-to-date',
          tagsForSha,
          bestTagForSha,
          latestTag: latest.tagName,
          latestSha: latest.commitSha,
          latestUrl: latest.htmlUrl,
          isOutdated: false,
          isMajorUpgrade: false,
          latestInCurrentMajor,
        };
      }
      return {
        status: 'outdated',
        tagsForSha,
        bestTagForSha,
        latestTag: latest.tagName,
        latestSha: latest.commitSha,
        latestUrl: latest.htmlUrl,
        isOutdated: true,
        isMajorUpgrade: isMajorUpgrade(bestTagForSha, latest.tagName),
        latestInCurrentMajor,
      };
    }

    // Non-semver tag that does not match latest release commit/tag
    return {
      status: 'outdated',
      tagsForSha,
      bestTagForSha,
      latestTag: latest.tagName,
      latestSha: latest.commitSha,
      latestUrl: latest.htmlUrl,
      isOutdated: true,
      isMajorUpgrade: false,
      latestInCurrentMajor,
    };
  }

  // Untagged commit SHA — report latest release info without assuming it's older
  return {
    status: 'unknown',
    tagsForSha: [],
    latestTag: latest.tagName,
    latestSha: latest.commitSha,
    latestUrl: latest.htmlUrl,
    isOutdated: false,
    isMajorUpgrade: false,
    reason: 'untagged-sha',
  };
}

/**
 * Chooses the best comment tag label when pinning `originalRef` to `commitSha`.
 * Prefers the most specific semver tag pointing at `commitSha` (e.g. `v4.2.2` when
 * pinning `@v4`), falling back to `originalRef`.
 */
export function pickPinTagLabel(
  originalRef: string,
  commitSha: string,
  tags: RepoTagRef[]
): string {
  const tagsAtCommit = findTagsForSha(tags, commitSha);
  const mostSpecific = pickMostSpecificTag(tagsAtCommit);
  return mostSpecific ?? originalRef;
}

/**
 * Builds the exact single-line text edit to pin or upgrade a remote `uses:` ref
 * to `commitSha` with a `# <tagLabel>` trailing comment (replacing any existing
 * trailing comment and preserving quotes and indentation).
 */
export function buildPinEdit(
  ref: RemoteUsesRef,
  commitSha: string,
  tagLabel: string
): LineTextEdit {
  const quote = ref.quote;
  const cleanLabel = tagLabel.trim();
  const commentSuffix = cleanLabel ? ` # ${cleanLabel}` : '';
  const newText = `${quote}${ref.spec}@${commitSha}${quote}${commentSuffix}`;

  return {
    line: ref.line,
    startCol: ref.tokenRange.startCol,
    endCol: ref.lineLength,
    newText,
  };
}

/**
 * Formats a concise CodeLens title for a SHA-pinned action inspection result.
 */
export function formatShaCodeLensTitle(inspection: ShaInspectionResult): string {
  if (inspection.reason === 'rate-limited') {
    return 'PinLens: unknown (GitHub API rate limited)';
  }
  if (inspection.reason === 'not-found') {
    return 'PinLens: repository not found';
  }
  if (inspection.reason === 'error') {
    return 'PinLens: unknown (lookup failed)';
  }

  const tagsLabel =
    inspection.tagsForSha.length > 0
      ? inspection.tagsForSha.slice(0, 3).join(', ')
      : 'untagged SHA';

  if (inspection.status === 'up-to-date') {
    return `PinLens: ${tagsLabel} · up to date`;
  }
  if (inspection.status === 'outdated' && inspection.latestTag) {
    const suffix = inspection.isMajorUpgrade ? ' (major update)' : '';
    return `PinLens: ${tagsLabel} · latest: ${inspection.latestTag}${suffix}`;
  }
  if (inspection.latestTag) {
    return `PinLens: ${tagsLabel} · latest: ${inspection.latestTag}`;
  }
  return `PinLens: ${tagsLabel}`;
}
