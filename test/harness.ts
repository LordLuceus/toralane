// Shared test harness: a real Postgres database (toralane_test), truncated
// between tests, and a small "world" of accounts covering every role/grant.
import { sql } from 'kysely';
import { expect } from 'vitest';

import { createToralane, type Caller, type Toralane } from '../src/core';
import { createDb, migrateToLatest, type Db } from '../src/core/db/client';
import { ToralaneError, type ErrorCode } from '../src/core/errors';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://toralane@127.0.0.1:5432/toralane_test';

/** Stands in for Better Auth: remembers passwords and who was signed out. */
export const fakeCredentials = {
  passwords: new Map<string, string>(),
  users: new Map<string, { email: string; name: string }>(),
  signOuts: [] as { user: string; keepSession: string | undefined }[],
  async createUser(input: { email: string; name: string; password: string }) {
    const id = `auth-${input.email}`;
    this.passwords.set(id, input.password);
    this.users.set(id, { email: input.email.toLowerCase(), name: input.name });
    return id;
  },
  async updateUser(authUserId: string, change: { email?: string; name?: string }, keepSession?: string) {
    const user = this.users.get(authUserId)!;
    const email = change.email?.toLowerCase();
    if (email && email !== user.email) {
      if ([...this.users.values()].some((u) => u.email === email)) {
        throw new ToralaneError('conflict', 'Another account already signs in with that email. Pick another.');
      }
      user.email = email;
      this.signOuts.push({ user: authUserId, keepSession });
    }
    if (change.name) user.name = change.name;
  },
  async verifyPassword(authUserId: string, password: string) {
    return this.passwords.get(authUserId) === password;
  },
  async setPassword(authUserId: string, password: string, keepSession?: string) {
    this.passwords.set(authUserId, password);
    this.signOuts.push({ user: authUserId, keepSession });
  },
};

/** The time as the service layer sees it: tests of codes that change every half minute move it on. */
export const clock = { now: Date.now() };

let shared: { db: Db; toralane: Toralane } | undefined;

export async function testToralane(): Promise<{ db: Db; toralane: Toralane }> {
  if (!shared) {
    const { db } = createDb(TEST_DATABASE_URL);
    await migrateToLatest(db);
    shared = { db, toralane: createToralane({ db, credentials: fakeCredentials, secretKey: 'a secret for tests', now: () => clock.now }) };
  }
  return shared;
}

// Tests truncate every table. Refuse to run against anything but a test database,
// so a stray TEST_DATABASE_URL can never wipe real data.
const testDbName = new URL(TEST_DATABASE_URL).pathname.slice(1);
if (!testDbName.endsWith('_test')) {
  throw new Error(`Refusing to run tests against "${testDbName}": the test database name must end in "_test".`);
}

export async function resetDb(db: Db): Promise<void> {
  await sql`truncate account, project, board_column, label, task, task_label,
    comment, project_grant, access_token, idempotency_key cascade`.execute(db);
  clock.now = Date.now();
  fakeCredentials.passwords.clear();
  fakeCredentials.users.clear();
  fakeCredentials.signOuts.length = 0;
}

export async function expectError(promise: Promise<unknown>, code: ErrorCode, message?: RegExp): Promise<ToralaneError> {
  const err = await promise.then(
    (v) => {
      throw new Error(`expected ${code}, got success: ${JSON.stringify(v)}`);
    },
    (e) => e,
  );
  if (!(err instanceof ToralaneError)) throw err;
  expect(err.code).toBe(code);
  if (message) expect(err.message).toMatch(message);
  return err;
}

export interface World {
  toralane: Toralane;
  db: Db;
  admin: Caller;
  manager: Caller;
  writer: Caller; // member with write on WEB
  reader: Caller; // member with read on WEB
  outsider: Caller; // member with no grants
  /** Runs an operation as a caller. */
  run: <T = any>(caller: Caller, op: string, input?: unknown) => Promise<T>;
}

/** Fresh database with one project (WEB, default columns) and five accounts. */
export async function makeWorld(): Promise<World> {
  const { db, toralane } = await testToralane();
  await resetDb(db);
  const run = <T = any>(caller: Caller, op: string, input: unknown = {}) => toralane.execute(caller, op, input) as Promise<T>;

  const admin = await toralane.bootstrapAdmin({ username: 'ada', name: 'Ada', email: 'ada@example.com' });
  const mk = async (username: string, role: string, is_agent = false) => {
    await run(admin, 'manage_access', { action: 'create_account', username, name: username, role, is_agent });
    return toralane.callerFor(username, { kind: 'system', name: 'test' });
  };
  const manager = await mk('maya', 'manager');
  const writer = await mk('wes', 'member');
  const reader = await mk('rita', 'member');
  const outsider = await mk('otto', 'member');
  await run(manager, 'manage_project', { action: 'create_project', key: 'WEB', name: 'Website' });
  await run(admin, 'manage_access', { action: 'set_grant', username: 'wes', project: 'WEB', level: 'write' });
  await run(admin, 'manage_access', { action: 'set_grant', username: 'rita', project: 'WEB', level: 'read' });
  return { toralane, db, admin, manager, writer, reader, outsider, run };
}
