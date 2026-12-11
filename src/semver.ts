export interface ParsedSemver {
  raw: string;
  hasVPrefix: boolean;
  major: number;
  minor: number;
  patch: number;
  /** 1 = v4, 2 = v4.2, 3 = v4.2.2 */
  specificity: 1 | 2 | 3;
  prerelease: Array<string | number>;
  build: string[];
}

const SEMVER_REGEX =
  /^(v)?(\d+)(?:\.(\d+)(?:\.(\d+))?)?(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

const DIGITS_ONLY = /^\d+$/;

export function parseSemver(tag: string): ParsedSemver | null {
  const trimmed = tag.trim();
  const match = SEMVER_REGEX.exec(trimmed);
  if (!match) {
    return null;
  }

  const hasVPrefix = Boolean(match[1]);
  const major = Number(match[2]);
  const hasMinor = match[3] !== undefined;
  const hasPatch = match[4] !== undefined;
  const minor = hasMinor ? Number(match[3]) : 0;
  const patch = hasPatch ? Number(match[4]) : 0;
  const specificity: 1 | 2 | 3 = hasPatch ? 3 : hasMinor ? 2 : 1;

  const prerelease: Array<string | number> = match[5]
    ? match[5].split('.').map((part) => (DIGITS_ONLY.test(part) ? Number(part) : part))
    : [];

  const build: string[] = match[6] ? match[6].split('.') : [];

  return {
    raw: trimmed,
    hasVPrefix,
    major,
    minor,
    patch,
    specificity,
    prerelease,
    build,
  };
}

export function isPrerelease(v: ParsedSemver): boolean {
  return v.prerelease.length > 0;
}

/**
 * Compares two parsed semver values according to SemVer 2.0.0 precedence.
 * Returns negative if a < b, 0 if equal, positive if a > b.
 */
export function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) {
    return a.major - b.major;
  }
  if (a.minor !== b.minor) {
    return a.minor - b.minor;
  }
  if (a.patch !== b.patch) {
    return a.patch - b.patch;
  }

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) {
    return 0;
  }
  if (aPre.length === 0) {
    return 1; // Release has higher precedence than prerelease
  }
  if (bPre.length === 0) {
    return -1;
  }

  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) {
      continue;
    }
    const aIsNum = typeof ai === 'number';
    const bIsNum = typeof bi === 'number';
    if (aIsNum && bIsNum) {
      return ai - bi;
    }
    if (aIsNum) {
      return -1; // Numeric identifiers always have lower precedence than non-numeric
    }
    if (bIsNum) {
      return 1;
    }
    return ai < bi ? -1 : 1;
  }

  return aPre.length - bPre.length;
}

/**
 * Compares two tag strings with semver awareness.
 * Order (descending when sorted best-first):
 *   1. Semver tags before non-semver tags
 *   2. Non-prerelease before prerelease
 *   3. Higher specificity (v4.2.2 > v4.2 > v4)
 *   4. Higher semver version
 *   5. 'v'-prefixed before unprefixed
 *   6. Lexicographical tie-breaker
 */
function compareTagSpecificityDesc(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);

  if (pa && !pb) {
    return -1;
  }
  if (!pa && pb) {
    return 1;
  }
  if (!pa && !pb) {
    return a.localeCompare(b);
  }

  const aPre = isPrerelease(pa!);
  const bPre = isPrerelease(pb!);
  if (aPre !== bPre) {
    return aPre ? 1 : -1;
  }

  if (pa!.specificity !== pb!.specificity) {
    return pb!.specificity - pa!.specificity;
  }

  const cmp = compareSemver(pa!, pb!);
  if (cmp !== 0) {
    return -cmp;
  }

  if (pa!.hasVPrefix !== pb!.hasVPrefix) {
    return pa!.hasVPrefix ? -1 : 1;
  }

  return a.localeCompare(b);
}

/**
 * Picks the most specific semver tag from a list of tags pointing to the same commit
 * (e.g., picks `v4.2.2` over `v4.2` and `v4`).
 */
export function pickMostSpecificTag(tags: string[]): string | undefined {
  if (tags.length === 0) {
    return undefined;
  }
  return [...tags].sort(compareTagSpecificityDesc)[0];
}

/**
 * Sorts tags pointing to the same commit for readable display (most specific first,
 * e.g., `["v4.2.2", "v4.2", "v4"]`).
 */
export function sortTagsForDisplay(tags: string[]): string[] {
  return [...tags].sort(compareTagSpecificityDesc);
}

/**
 * Picks the highest stable semver tag from a list of tags (ignoring prereleases).
 */
export function pickHighestStableSemverTag(tags: string[]): string | undefined {
  let bestTag: string | undefined;
  let bestParsed: ParsedSemver | undefined;

  for (const tag of tags) {
    const parsed = parseSemver(tag);
    if (!parsed || isPrerelease(parsed)) {
      continue;
    }
    if (!bestParsed) {
      bestTag = tag;
      bestParsed = parsed;
      continue;
    }
    const cmp = compareSemver(parsed, bestParsed);
    if (cmp > 0 || (cmp === 0 && parsed.specificity > bestParsed.specificity)) {
      bestTag = tag;
      bestParsed = parsed;
    }
  }

  return bestTag;
}
