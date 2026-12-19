// What changed in each version of Toralane, for the "What's new" dialog and page and for agents
// (`get_release_notes`). The notes are written by hand in release-notes.json, newest first, and the
// newest entry is the version this build calls itself: the Release workflow refuses a tag that
// does not match it.
import { z } from 'zod';

import notes from './release-notes.json';

export interface Release {
  /** `0.2.0`: three numbers, no leading v. */
  version: string;
  /** The day it was released, `2026-12-19`. */
  date: string;
  /** Whole sentences of plain text, the most noticeable change first. */
  changes: string[];
}

export const RELEASES: Release[] = notes;
export const CURRENT_VERSION = RELEASES[0].version;

/** A version as people write it: `0.2.0` or `v0.2.0`. */
export const versionInput = z
  .string()
  .regex(/^v?\d+\.\d+\.\d+$/, 'Expected a version such as 0.2.0')
  .transform((s) => s.replace(/^v/, ''));

/** Positive when `a` is the newer version, negative when `b` is, zero when they are the same. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The releases newer than `version`, newest first. Null means every release. */
export function releasesSince(version: string | null): Release[] {
  return version === null ? RELEASES : RELEASES.filter((r) => compareVersions(r.version, version) > 0);
}
