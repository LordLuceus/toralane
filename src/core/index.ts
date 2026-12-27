// The service layer: the only place authorisation and validation happen
// (SPEC §3.1). The web UI's server functions, the REST API and the MCP
// server are thin adapters over `execute`.
import { sql } from 'kysely';
import { z } from 'zod';

import { ToralaneError } from './errors';
import {
  changePassword,
  updateProfile,
  createToken,
  insertAccount,
  listTokens,
  manageAccess,
  resolveToken,
  revokeToken,
  toAccountInfo,
  whoami,
} from './operations/accounts';
import { getProject, listProjects, manageProject } from './operations/projects';
import { getReleaseNotes } from './operations/releases';
import { TWO_FACTOR_REQUIRED, checkSignIn, manageTwoFactor, twoFactorOn, twoFactorRequired } from './operations/two-factor';
import {
  addComment,
  archiveTask,
  createTask,
  deleteComment,
  editComment,
  getBoard,
  getTask,
  moveTask,
  restoreTask,
  searchTasks,
  updateTask,
} from './operations/tasks';
import { CURRENT_VERSION, RELEASES, compareVersions, type Release } from './releases';
import type { Caller, ClientInfo, Deps, Operation } from './types';

export type { AccountInfo, Caller, ClientInfo, Deps, Operation } from './types';
export { ToralaneError } from './errors';

/** Every operation, in catalogue order (SPEC §6.3). Add new ones here. */
export const operations: Operation<any, any>[] = [
  whoami,
  listProjects,
  getProject,
  searchTasks,
  getTask,
  getBoard,
  createTask,
  updateTask,
  moveTask,
  addComment,
  editComment,
  deleteComment,
  archiveTask,
  restoreTask,
  manageProject,
  manageAccess,
  getReleaseNotes,
  changePassword,
  updateProfile,
  manageTwoFactor,
  createToken,
  listTokens,
  revokeToken,
];
const byName = new Map(operations.map((op) => [op.name, op]));

function validationError(error: z.ZodError): ToralaneError {
  const issues = error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message));
  return new ToralaneError('validation_failed', `${issues.join('; ')}. Fix the input and try again.`);
}

export function createToralane(deps: Deps) {
  const { db } = deps;

  async function callerFor(username: string, client: ClientInfo): Promise<Caller> {
    const row = await db.selectFrom('account').selectAll().where('username', '=', username).executeTakeFirstOrThrow();
    return { account: toAccountInfo(row), client };
  }

  return {
    operations,

    /**
     * Runs one operation as `caller`. The account is re-read on every call so
     * role, grant and deactivation changes take effect on the next request.
     */
    async execute(caller: Caller, name: string, input: unknown): Promise<unknown> {
      const op = byName.get(name);
      if (!op) throw new ToralaneError('not_found', `Unknown operation ${name}.`);
      const row = await db.selectFrom('account').selectAll().where('id', '=', caller.account.id).executeTakeFirst();
      if (!row || !row.active) {
        throw new ToralaneError('permission_denied', 'This account has been deactivated. Ask an admin to reactivate it.');
      }
      const fresh: Caller = { account: toAccountInfo(row), client: caller.client };
      // An admin who signs in must have two-factor authentication: until then their browser
      // session can only set it up. Tokens are not sign-ins and are not asked.
      if (caller.client.kind === 'web' && !op.beforeTwoFactor && twoFactorRequired(row) && !(await twoFactorOn(db, row.id))) {
        throw new ToralaneError('permission_denied', TWO_FACTOR_REQUIRED);
      }
      try {
        const parsed = op.input.parse(input ?? {});
        if (op.hints.readOnly) return await op.handler({ db, caller: fresh, deps }, parsed);
        return await db.transaction().execute((trx) => op.handler({ db: trx, caller: fresh, deps }, parsed));
      } catch (e) {
        if (e instanceof z.ZodError) throw validationError(e);
        throw e;
      }
    },

    /** First-run setup: creates the first admin. Refuses once any account exists. */
    async bootstrapAdmin(input: { username: string; name: string; email?: string; password?: string }): Promise<Caller> {
      return db.transaction().execute(async (trx) => {
        // Serialise concurrent first-run submissions so only one can win.
        await sql`select pg_advisory_xact_lock(4242)`.execute(trx);
        const existing = await trx.selectFrom('account').select('id').limit(1).executeTakeFirst();
        if (existing) {
          throw new ToralaneError('permission_denied', 'This instance is already set up. Ask an admin to create an account for you.');
        }
        const account = await insertAccount(trx, deps, { ...input, role: 'admin', is_agent: false });
        return { account, client: { kind: 'system', name: 'setup' } as ClientInfo };
      });
    },

    async needsSetup(): Promise<boolean> {
      return !(await db.selectFrom('account').select('id').limit(1).executeTakeFirst());
    },

    callerFor,

    /**
     * The newest release, if this account has not been shown it yet: what the web UI's "What's new"
     * dialog opens with. Not an operation, because having seen a dialog is the web UI's own business;
     * the notes themselves are `get_release_notes`.
     */
    async unseenRelease(caller: Caller): Promise<Release | null> {
      const row = await db.selectFrom('account').select('seen_release').where('id', '=', caller.account.id).executeTakeFirst();
      if (!row) return null;
      return row.seen_release === null || compareVersions(CURRENT_VERSION, row.seen_release) > 0 ? RELEASES[0] : null;
    },

    /** Records that this account has been shown the notes of the running version. Never moves backwards. */
    async markReleaseSeen(caller: Caller): Promise<void> {
      const row = await db.selectFrom('account').select('seen_release').where('id', '=', caller.account.id).executeTakeFirst();
      if (!row || (row.seen_release !== null && compareVersions(CURRENT_VERSION, row.seen_release) <= 0)) return;
      await db.updateTable('account').set({ seen_release: CURRENT_VERSION }).where('id', '=', caller.account.id).execute();
    },

    /** The caller behind a browser session's auth user, or null. */
    async callerForAuthUser(authUserId: string, client: ClientInfo): Promise<Caller | null> {
      const row = await db
        .selectFrom('account')
        .selectAll()
        .where('auth_user_id', '=', authUserId)
        .where('active', '=', true)
        .executeTakeFirst();
      return row ? { account: toAccountInfo(row), client } : null;
    },

    resolveToken: (token: string) => resolveToken(db, token),

    /**
     * Run before a password sign-in creates a session: says whether a second factor is needed
     * and whether the code given is right. Not an operation: nobody is signed in yet.
     */
    checkSignIn: (input: { email: string; password: string; code?: string }) =>
      db.transaction().execute((trx) => checkSignIn(trx, deps, input)),
  };
}

export type Toralane = ReturnType<typeof createToralane>;
