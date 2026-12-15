import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/** Parse a `major.minor.patch` string into numeric tuple `[major, minor, patch]`, or null. */
export function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
  return match ? match.slice(1).map(Number) : null;
}

/** Compare two `[major, minor, patch]` tuples (`< 0`, `0`, `> 0`). */
export function compareSemver(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Extract `X.Y.Z` versions from `git ls-remote --tags origin` output (ignoring `^{}` peeled refs). */
export function parseTagVersions(lsRemoteOutput) {
  const tags = new Set();
  for (const line of String(lsRemoteOutput).split(/\r?\n/)) {
    const match = /refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(line.trim());
    if (match) tags.add(match[1]);
  }
  return tags;
}

/**
 * Pick the next release version for `package.json`'s `pkgVersion` given existing remote `vX.Y.Z` tags.
 * If `pkgVersion` is already tagged or behind the highest released tag, bumps the patch version
 * above `max(pkgVersion, highestTag)` so every push to `main` gets a unique monotonically newer tag.
 */
export function resolveReleaseVersion(pkgVersion, lsRemoteOutput) {
  const pkg = String(pkgVersion).trim();
  const tags = parseTagVersions(lsRemoteOutput);

  let maxTag = null;
  for (const tagVer of tags) {
    const parsed = parseSemver(tagVer);
    if (parsed && (!maxTag || compareSemver(parsed, maxTag) > 0)) {
      maxTag = parsed;
    }
  }

  const pkgParsed = parseSemver(pkg);
  let version = pkg;

  if (tags.has(pkg) || (pkgParsed && maxTag && compareSemver(pkgParsed, maxTag) <= 0)) {
    const base = pkgParsed && maxTag
      ? (compareSemver(pkgParsed, maxTag) >= 0 ? pkgParsed : maxTag)
      : (maxTag || pkgParsed);
    if (!base) {
      throw new Error(`Cannot auto-bump non-semver package.json version "${pkg}" when tag "v${pkg}" already exists.`);
    }
    let patch = base[2] + 1;
    version = `${base[0]}.${base[1]}.${patch}`;
    while (tags.has(version)) {
      patch += 1;
      version = `${base[0]}.${base[1]}.${patch}`;
    }
  }

  return { version, tag: `v${version}`, bumped: version !== pkg };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lsRemote = execFileSync('git', ['ls-remote', '--tags', 'origin'], { cwd: root, encoding: 'utf8' });
  const result = resolveReleaseVersion(pkg.version, lsRemote);

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${result.version}\ntag=${result.tag}\n`);
  }
  console.log(`Resolved release ${result.tag} (package.json=${pkg.version}, bumped=${result.bumped})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
