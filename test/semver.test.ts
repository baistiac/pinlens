import * as assert from 'assert';
import {
  compareSemver,
  isPrerelease,
  parseSemver,
  pickHighestStableSemverTag,
  pickMostSpecificTag,
  sortTagsForDisplay,
} from '../src/semver';

describe('semver', () => {
  it('parses full, partial, and prerelease tags', () => {
    const full = parseSemver('v4.2.2');
    assert.ok(full);
    assert.strictEqual(full.major, 4);
    assert.strictEqual(full.minor, 2);
    assert.strictEqual(full.patch, 2);
    assert.strictEqual(full.specificity, 3);
    assert.strictEqual(full.hasVPrefix, true);
    assert.strictEqual(isPrerelease(full), false);

    const partial = parseSemver('v4');
    assert.ok(partial);
    assert.strictEqual(partial.specificity, 1);

    const pre = parseSemver('1.0.0-beta.2+build.9');
    assert.ok(pre);
    assert.strictEqual(pre.hasVPrefix, false);
    assert.strictEqual(isPrerelease(pre), true);
    assert.deepStrictEqual(pre.prerelease, ['beta', 2]);
    assert.deepStrictEqual(pre.build, ['build', '9']);

    assert.strictEqual(parseSemver('latest'), null);
    assert.strictEqual(parseSemver('main'), null);
  });

  it('orders semver versions including prereleases per SemVer 2.0.0', () => {
    const ordered = [
      'v1.0.0-alpha',
      'v1.0.0-alpha.1',
      'v1.0.0-alpha.beta',
      'v1.0.0-beta',
      'v1.0.0-beta.2',
      'v1.0.0-beta.11',
      'v1.0.0-rc.1',
      'v1.0.0',
      'v1.0.1',
      'v1.2.0',
      'v2.0.0-alpha.1',
      'v2.0.0',
    ];

    const shuffled = [...ordered].reverse();
    const sorted = shuffled.sort((a, b) => compareSemver(parseSemver(a)!, parseSemver(b)!));
    assert.deepStrictEqual(sorted, ordered);
  });

  it('picks the most specific semver tag pointing at the same commit', () => {
    assert.strictEqual(pickMostSpecificTag(['v4', 'v4.2', 'v4.2.2']), 'v4.2.2');
    assert.strictEqual(pickMostSpecificTag(['latest', 'v4', 'v4.2.2']), 'v4.2.2');
    assert.strictEqual(pickMostSpecificTag(['4.2.2', 'v4.2.2']), 'v4.2.2');
    assert.strictEqual(pickMostSpecificTag(['v5.0.0-rc.1', 'v4.9.0']), 'v4.9.0');
    assert.strictEqual(pickMostSpecificTag([]), undefined);
  });

  it('sorts tags for display with most specific first', () => {
    assert.deepStrictEqual(sortTagsForDisplay(['v4', 'v4.2.2', 'v4.2']), [
      'v4.2.2',
      'v4.2',
      'v4',
    ]);
  });

  it('picks the highest stable semver tag ignoring prereleases', () => {
    assert.strictEqual(
      pickHighestStableSemverTag(['v4.2.2', 'v4.3.0', 'v5.0.0-beta.1', 'v4']),
      'v4.3.0'
    );
  });
});
