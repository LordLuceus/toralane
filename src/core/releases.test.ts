import { beforeEach, describe, expect, it } from 'vitest';

import { expectError, makeWorld, type World } from '../../test/harness';
import { CURRENT_VERSION, RELEASES, compareVersions, releasesSince } from './releases';

describe('the release notes file', () => {
  it('lists versions newest first, each with a date and at least one change', () => {
    expect(RELEASES.length).toBeGreaterThan(0);
    for (const release of RELEASES) {
      expect(release.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(release.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(release.date))).toBe(false);
      expect(release.changes.length).toBeGreaterThan(0);
      // Each change is one or more whole sentences of plain text: the UI and agents show it as written.
      for (const change of release.changes) expect(change).toMatch(/^[A-Z].*\.$/);
    }
    for (let i = 1; i < RELEASES.length; i++) {
      expect(compareVersions(RELEASES[i - 1].version, RELEASES[i].version)).toBeGreaterThan(0);
      expect(RELEASES[i - 1].date >= RELEASES[i].date).toBe(true);
    }
  });

  it('makes its newest entry the running version', () => {
    expect(CURRENT_VERSION).toBe(RELEASES[0].version);
  });

  it('compares versions by number, not as text', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '0.99.99')).toBeGreaterThan(0);
    expect(compareVersions('0.2.0', '0.2.0')).toBe(0);
    expect(compareVersions('0.2.0', '0.2.1')).toBeLessThan(0);
  });

  it('picks out the versions after a given one', () => {
    expect(releasesSince(null)).toEqual(RELEASES);
    expect(releasesSince('0.0.1')).toEqual(RELEASES);
    expect(releasesSince(CURRENT_VERSION)).toEqual([]);
    expect(releasesSince('999.0.0')).toEqual([]);
  });
});

describe('release notes for accounts', () => {
  let w: World;
  beforeEach(async () => {
    w = await makeWorld();
  });
  const lastSaw = (username: string, version: string | null) =>
    w.db.updateTable('account').set({ seen_release: version }).where('username', '=', username).execute();

  it('get_release_notes returns the running version and every release, to any account', async () => {
    for (const who of [w.admin, w.outsider]) {
      expect(await w.run(who, 'get_release_notes')).toEqual({ version: CURRENT_VERSION, releases: RELEASES });
    }
  });

  it('get_release_notes takes `since`, with or without a leading v', async () => {
    expect((await w.run(w.reader, 'get_release_notes', { since: CURRENT_VERSION })).releases).toEqual([]);
    expect((await w.run(w.reader, 'get_release_notes', { since: `v${CURRENT_VERSION}` })).releases).toEqual([]);
    expect((await w.run(w.reader, 'get_release_notes', { since: '0.0.1' })).releases).toEqual(RELEASES);
    await expectError(w.run(w.reader, 'get_release_notes', { since: 'latest' }), 'validation_failed', /since/);
  });

  it('a new account has nothing to catch up on', async () => {
    expect(await w.toralane.unseenRelease(w.admin)).toBeNull();
    expect(await w.toralane.unseenRelease(w.writer)).toBeNull();
  });

  it('an account from before an update is shown the newest release once', async () => {
    // Null is an account that existed before Toralane kept track.
    for (const before of [null, '0.0.1']) {
      await lastSaw('wes', before);
      expect(await w.toralane.unseenRelease(w.writer)).toEqual(RELEASES[0]);
      // Someone else seeing it changes nothing for this account.
      await w.toralane.markReleaseSeen(w.reader);
      expect(await w.toralane.unseenRelease(w.writer)).toEqual(RELEASES[0]);
      await w.toralane.markReleaseSeen(w.writer);
      expect(await w.toralane.unseenRelease(w.writer)).toBeNull();
    }
  });

  it('shows nothing after a rollback to an older version', async () => {
    await lastSaw('wes', '999.0.0');
    expect(await w.toralane.unseenRelease(w.writer)).toBeNull();
    // And seeing the older version does not forget the newer one.
    await w.toralane.markReleaseSeen(w.writer);
    const row = await w.db.selectFrom('account').select('seen_release').where('username', '=', 'wes').executeTakeFirstOrThrow();
    expect(row.seen_release).toBe('999.0.0');
  });
});
