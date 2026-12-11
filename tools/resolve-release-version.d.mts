export type SemverTuple = [number, number, number];

export function parseSemver(version: string): SemverTuple | null;
export function compareSemver(a: SemverTuple, b: SemverTuple): number;
export function parseTagVersions(lsRemoteOutput: string): Set<string>;
export function resolveReleaseVersion(
  pkgVersion: string,
  lsRemoteOutput: string
): { version: string; tag: string; bumped: boolean };
