import { describe, it, expect } from 'vitest';
import { compareSemver, parseSemver, parseTagVersions, resolveReleaseVersion } from '../tools/resolve-release-version.mjs';

const SAMPLE_LS_REMOTE = [
  'aaa111\trefs/tags/v1.0.3',
  'bbb222\trefs/tags/v1.0.4',
  'bbb222\trefs/tags/v1.0.4^{}',
  'ccc333\trefs/tags/v1.0.5',
  'ddd444\trefs/tags/v1.0.10',
  'eee555\trefs/tags/notes-archive'
].join('\n');

describe('resolveReleaseVersion', () => {
  it('uses package.json version as-is when untagged and newer than existing tags', () => {
    expect(resolveReleaseVersion('1.1.0', SAMPLE_LS_REMOTE)).toEqual({
      version: '1.1.0',
      tag: 'v1.1.0',
      bumped: false
    });
    expect(resolveReleaseVersion('1.0.0', '')).toEqual({
      version: '1.0.0',
      tag: 'v1.0.0',
      bumped: false
    });
  });

  it('auto-bumps patch past the highest existing tag when package.json is already released or behind', () => {
    expect(resolveReleaseVersion('1.0.10', SAMPLE_LS_REMOTE)).toEqual({
      version: '1.0.11',
      tag: 'v1.0.11',
      bumped: true
    });

    const withAutoTags = `${SAMPLE_LS_REMOTE}\nfff666\trefs/tags/v1.0.11\nggg777\trefs/tags/v1.0.12`;
    expect(resolveReleaseVersion('1.0.10', withAutoTags)).toEqual({
      version: '1.0.13',
      tag: 'v1.0.13',
      bumped: true
    });
    expect(resolveReleaseVersion('1.0.11', withAutoTags)).toEqual({
      version: '1.0.13',
      tag: 'v1.0.13',
      bumped: true
    });
  });

  it('parses and compares semver tags cleanly while ignoring peeled refs', () => {
    expect([...parseTagVersions(SAMPLE_LS_REMOTE)]).toEqual(['1.0.3', '1.0.4', '1.0.5', '1.0.10']);
    expect(compareSemver(parseSemver('1.0.10')!, parseSemver('1.0.5')!)).toBeGreaterThan(0);
  });
});
