import * as assert from 'assert';
import { RepoMetadata } from '../src/github';
import { parseUsesLines, RemoteUsesRef } from '../src/parser';
import {
  buildPinEdit,
  findLatestInMajor,
  formatShaCodeLensTitle,
  inspectPinnedSha,
  isMajorUpgrade,
  pickPinTagLabel,
} from '../src/resolver';

describe('resolver', () => {
  const SHA_V422 = '11bd71901bbe5b1630ceea73d27597364c9af683';
  const SHA_V430 = '08eba0b27e820071cde6df949e0beb9ba4906955';
  const SHA_ANNOTATED_COMMIT = 'df4cb1c069e1874edd31b4311f1884172cec0e10';
  const SHA_ANNOTATED_TAG_OBJ = '9f698171ed81b15d1823a05fc7211befd50c8ae0';

  const sampleMeta: RepoMetadata = {
    owner: 'actions',
    repo: 'checkout',
    fetchedAt: 1_700_000_000_000,
    status: 'ok',
    latestRelease: {
      tagName: 'v4.3.0',
      commitSha: SHA_V430,
      prerelease: false,
      htmlUrl: 'https://github.com/actions/checkout/releases/tag/v4.3.0',
    },
    tags: [
      { name: 'v4', objectSha: SHA_V422, objectType: 'commit', commitSha: SHA_V422 },
      { name: 'v4.2', objectSha: SHA_V422, objectType: 'commit', commitSha: SHA_V422 },
      { name: 'v4.2.2', objectSha: SHA_V422, objectType: 'commit', commitSha: SHA_V422 },
      { name: 'v4.3.0', objectSha: SHA_V430, objectType: 'commit', commitSha: SHA_V430 },
      {
        name: 'v4.2.1',
        objectSha: SHA_ANNOTATED_TAG_OBJ,
        objectType: 'tag',
        commitSha: SHA_ANNOTATED_COMMIT,
      },
    ],
  };

  it('detects outdated SHA-pinned action and lists tags most-specific first', () => {
    const result = inspectPinnedSha({ ref: SHA_V422 }, sampleMeta);
    assert.strictEqual(result.status, 'outdated');
    assert.strictEqual(result.isOutdated, true);
    assert.deepStrictEqual(result.tagsForSha, ['v4.2.2', 'v4.2', 'v4']);
    assert.strictEqual(result.bestTagForSha, 'v4.2.2');
    assert.strictEqual(result.latestTag, 'v4.3.0');
    assert.strictEqual(result.latestSha, SHA_V430);
    assert.strictEqual(
      formatShaCodeLensTitle(result),
      'PinLens: v4.2.2, v4.2, v4 · latest: v4.3.0'
    );
  });

  it('detects up-to-date SHA-pinned action', () => {
    const result = inspectPinnedSha({ ref: SHA_V430 }, sampleMeta);
    assert.strictEqual(result.status, 'up-to-date');
    assert.strictEqual(result.isOutdated, false);
    assert.deepStrictEqual(result.tagsForSha, ['v4.3.0']);
    assert.strictEqual(formatShaCodeLensTitle(result), 'PinLens: v4.3.0 · up to date');
  });

  it('matches dereferenced annotated tags by commitSha, not tag object sha', () => {
    const byCommit = inspectPinnedSha({ ref: SHA_ANNOTATED_COMMIT }, sampleMeta);
    assert.deepStrictEqual(byCommit.tagsForSha, ['v4.2.1']);
    assert.strictEqual(byCommit.isOutdated, true);

    // Passing the raw annotated tag object SHA should NOT falsely match as the commit SHA
    const byTagObj = inspectPinnedSha({ ref: SHA_ANNOTATED_TAG_OBJ }, sampleMeta);
    assert.deepStrictEqual(byTagObj.tagsForSha, []);
    assert.strictEqual(byTagObj.status, 'unknown');
    assert.strictEqual(byTagObj.reason, 'untagged-sha');
  });

  it('picks the most specific semver tag when pinning @v4', () => {
    const label = pickPinTagLabel('v4', SHA_V422, sampleMeta.tags);
    assert.strictEqual(label, 'v4.2.2');

    // Falls back to original ref when commit has no matching tag
    const fallback = pickPinTagLabel('main', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', sampleMeta.tags);
    assert.strictEqual(fallback, 'main');
  });

  it('builds pin and upgrade edits preserving quotes and replacing trailing comments', () => {
    const yaml = [
      '      - uses: actions/checkout@v4',
      "      - uses: 'actions/checkout@v4' # old comment",
      `      - uses: actions/checkout@${SHA_V422} # v4.2.2`,
    ].join('\n');

    const lines = yaml.split('\n');
    const refs = parseUsesLines(yaml) as RemoteUsesRef[];

    // Unquoted pin
    const edit0 = buildPinEdit(refs[0], SHA_V422, 'v4.2.2');
    const out0 = lines[0].slice(0, edit0.startCol) + edit0.newText + lines[0].slice(edit0.endCol);
    assert.strictEqual(out0, `      - uses: actions/checkout@${SHA_V422} # v4.2.2`);

    // Single-quoted pin with old comment replaced
    const edit1 = buildPinEdit(refs[1], SHA_V422, 'v4.2.2');
    const out1 = lines[1].slice(0, edit1.startCol) + edit1.newText + lines[1].slice(edit1.endCol);
    assert.strictEqual(out1, `      - uses: 'actions/checkout@${SHA_V422}' # v4.2.2`);

    // Upgrade pinned SHA and replace comment
    const edit2 = buildPinEdit(refs[2], SHA_V430, 'v4.3.0');
    const out2 = lines[2].slice(0, edit2.startCol) + edit2.newText + lines[2].slice(edit2.endCol);
    assert.strictEqual(out2, `      - uses: actions/checkout@${SHA_V430} # v4.3.0`);
  });

  it('returns unknown cleanly on rate-limited metadata', () => {
    const rateLimitedMeta: RepoMetadata = {
      owner: 'actions',
      repo: 'checkout',
      tags: [],
      latestRelease: null,
      fetchedAt: 1_700_000_000_000,
      status: 'rate-limited',
    };
    const result = inspectPinnedSha({ ref: SHA_V422 }, rateLimitedMeta);
    assert.strictEqual(result.status, 'unknown');
    assert.strictEqual(result.isOutdated, false);
    assert.strictEqual(result.isMajorUpgrade, false);
    assert.strictEqual(result.reason, 'rate-limited');
    assert.strictEqual(
      formatShaCodeLensTitle(result),
      'PinLens: unknown (GitHub API rate limited)'
    );
  });

  describe('major-version upgrades and same-major release tracking', () => {
    it('identifies cross-major upgrades via isMajorUpgrade', () => {
      assert.strictEqual(isMajorUpgrade('v4.0.3', 'v7.2.0'), true);
      assert.strictEqual(isMajorUpgrade('v4', 'v5.0.0'), true);
      assert.strictEqual(isMajorUpgrade('4.2.2', '5.0.0-beta.1'), true);
      assert.strictEqual(isMajorUpgrade('v4.0.3', 'v4.4.0'), false);
      assert.strictEqual(isMajorUpgrade('v4.4.0', 'v4.4.0'), false);
      assert.strictEqual(isMajorUpgrade('v7.0.0', 'v4.4.0'), false);
      assert.strictEqual(isMajorUpgrade('main', 'v4.4.0'), false);
      assert.strictEqual(isMajorUpgrade(undefined, 'v4.4.0'), false);
    });

    it('finds highest stable release in a major line without extra lookups', () => {
      const tags = [
        { name: 'v4', objectSha: 'a'.repeat(40), objectType: 'commit', commitSha: 'a'.repeat(40) },
        { name: 'v4.0.3', objectSha: 'b'.repeat(40), objectType: 'commit', commitSha: 'b'.repeat(40) },
        // Unresolved annotated tag should still be found by name
        { name: 'v4.4.0', objectSha: 'c'.repeat(40), objectType: 'tag' },
        { name: 'v4.5.0-rc.1', objectSha: 'd'.repeat(40), objectType: 'commit', commitSha: 'd'.repeat(40) },
        { name: 'v7.2.0', objectSha: 'e'.repeat(40), objectType: 'commit', commitSha: 'e'.repeat(40) },
      ];
      assert.strictEqual(findLatestInMajor(tags, 4), 'v4.4.0');
      assert.strictEqual(findLatestInMajor(tags, 7), 'v7.2.0');
      assert.strictEqual(findLatestInMajor(tags, 3), undefined);
    });

    it('marks cross-major update in inspection result and CodeLens title and exposes latestInCurrentMajor', () => {
      const SHA_V403 = '1111111111111111111111111111111111111111';
      const SHA_V720 = '7777777777777777777777777777777777777777';
      const crossMajorMeta: RepoMetadata = {
        owner: 'actions',
        repo: 'setup-node',
        fetchedAt: 1_700_000_000_000,
        status: 'ok',
        latestRelease: {
          tagName: 'v7.2.0',
          commitSha: SHA_V720,
          prerelease: false,
          htmlUrl: 'https://github.com/actions/setup-node/releases/tag/v7.2.0',
        },
        tags: [
          { name: 'v4.0.3', objectSha: SHA_V403, objectType: 'commit', commitSha: SHA_V403 },
          { name: 'v4.4.0', objectSha: '4444444444444444444444444444444444444444', objectType: 'tag' },
          { name: 'v7.2.0', objectSha: SHA_V720, objectType: 'commit', commitSha: SHA_V720 },
        ],
      };

      const inspection = inspectPinnedSha({ ref: SHA_V403 }, crossMajorMeta);
      assert.strictEqual(inspection.status, 'outdated');
      assert.strictEqual(inspection.isOutdated, true);
      assert.strictEqual(inspection.isMajorUpgrade, true);
      assert.strictEqual(inspection.latestInCurrentMajor, 'v4.4.0');
      assert.strictEqual(
        formatShaCodeLensTitle(inspection),
        'PinLens: v4.0.3 · latest: v7.2.0 (major update)'
      );
    });

    it('does not add major-update suffix for minor/patch upgrades', () => {
      const inspection = inspectPinnedSha({ ref: SHA_V422 }, sampleMeta);
      assert.strictEqual(inspection.isOutdated, true);
      assert.strictEqual(inspection.isMajorUpgrade, false);
      assert.strictEqual(inspection.latestInCurrentMajor, 'v4.3.0');
      assert.strictEqual(
        formatShaCodeLensTitle(inspection),
        'PinLens: v4.2.2, v4.2, v4 · latest: v4.3.0'
      );
    });
  });
});
