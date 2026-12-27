import { createHash, randomBytes } from 'node:crypto';
import type { Selectable } from 'kysely';
import { z } from 'zod';

import { requireRole, roleAccess, type ProjectAccess } from '../access';
import type { Account } from '../db/types.gen';
import { ToralaneError } from '../errors';
import { CURRENT_VERSION } from '../releases';
import { decodeCursor, encodeCursor, nameInput, pageInput, projectKeyInput, usernameInput } from '../shared';
import { removeTwoFactor, twoFactorAmong, twoFactorOn, twoFactorRequired } from './two-factor';
import { READ, ROLES, defineOperation, type AccountInfo, type Caller, type ClientInfo, type Ctx, type Deps, type Role } from '../types';

export function toAccountInfo(row: Selectable<Account>): AccountInfo {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    email: row.email,
    role: row.role as Role,
    is_agent: row.is_agent,
    active: row.active,
  };
}

/** What other callers see of an account: no internal id. */
const publicAccount = ({ id: _id, ...rest }: AccountInfo) => rest;

export const whoami = defineOperation({
  name: 'whoami',
  title: 'Who am I',
  description: 'Return your account, its role, what the role allows, and your access to each project.',
  access: 'any',
  hints: READ,
  mcp: true,
  beforeTwoFactor: true,
  input: z.strictObject({}),
  async handler(ctx) {
    const { account, client } = ctx.caller;
    const byRole = roleAccess(account.role);
    let q = ctx.db
      .selectFrom('project as p')
      .leftJoin('project_grant as g', (j) => j.onRef('g.project_id', '=', 'p.id').on('g.account_id', '=', account.id))
      .select(['p.key', 'p.name', 'g.level'])
      .where('p.archived_at', 'is', null)
      .orderBy('p.key');
    if (byRole === 'none') q = q.where('g.level', 'is not', null);
    const projects = await q.execute();
    const row = await ctx.db.selectFrom('account').select(['role', 'auth_user_id']).where('id', '=', account.id).executeTakeFirstOrThrow();
    return {
      username: account.username,
      name: account.name,
      email: account.email,
      role: account.role,
      is_agent: account.is_agent,
      client: client.name,
      // Whether a code is asked for after the password at sign-in, and whether this account must have that on.
      two_factor: { on: await twoFactorOn(ctx.db, account.id), required: twoFactorRequired(row) },
      can: {
        create_projects: account.role !== 'member',
        configure_projects: account.role !== 'member',
        manage_access: account.role === 'admin',
      },
      projects: projects.map((p) => ({
        key: p.key,
        name: p.name,
        access: byRole === 'none' ? (p.level as ProjectAccess) : byRole,
      })),
    };
  },
});

// --- manage_access ----------------------------------------------------------

const password = z.string().min(8).max(200);
const emailInput = z.email().max(254);
const actions = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create_account'),
    username: usernameInput,
    name: nameInput,
    email: emailInput.optional(),
    password: password.optional(),
    role: z.enum(ROLES).default('member'),
    is_agent: z.boolean().default(false),
  }),
  z.object({ action: z.literal('set_role'), username: usernameInput, role: z.enum(ROLES) }),
  z.object({ action: z.literal('deactivate_account'), username: usernameInput }),
  z.object({ action: z.literal('reactivate_account'), username: usernameInput }),
  z.object({ action: z.literal('set_grant'), username: usernameInput, project: projectKeyInput, level: z.enum(['read', 'write', 'none']) }),
  z.object({ action: z.literal('set_password'), username: usernameInput, password }),
  z.object({
    action: z.literal('update_account'),
    username: usernameInput,
    name: nameInput.optional(),
    email: emailInput.nullable().optional(),
  }),
  z.object({
    action: z.literal('list_accounts'),
    text: z.string().trim().max(200).optional(),
    role: z.enum(ROLES).optional(),
    is_agent: z.boolean().optional(),
    active: z.boolean().optional(),
    ...pageInput,
  }),
  z.object({ action: z.literal('get_account'), username: usernameInput }),
  z.object({ action: z.literal('reset_two_factor'), username: usernameInput }),
]);

const isOffset = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Members only: admins and managers reach every project by role. */
async function grantsOf(ctx: Ctx, rows: Selectable<Account>[]) {
  const members = rows.filter((r) => r.role === 'member').map((r) => r.id);
  const grants = members.length
    ? await ctx.db
        .selectFrom('project_grant as g')
        .innerJoin('project as p', 'p.id', 'g.project_id')
        .select(['g.account_id', 'p.key as project', 'g.level'])
        .where('p.archived_at', 'is', null)
        .where('g.account_id', 'in', members)
        .orderBy('p.key')
        .execute()
    : [];
  const twoFactor = await twoFactorAmong(
    ctx.db,
    rows.map((r) => r.id),
  );
  return (row: Selectable<Account>) => ({
    ...publicAccount(toAccountInfo(row)),
    two_factor: twoFactor.has(row.id),
    grants: grants.filter((g) => g.account_id === row.id).map((g) => ({ project: g.project, level: g.level as 'read' | 'write' })),
  });
}

async function findAccount(ctx: Ctx, username: string) {
  const row = await ctx.db.selectFrom('account').selectAll().where('username', '=', username).executeTakeFirst();
  if (!row) throw new ToralaneError('not_found', 'Account not found. Use the list_accounts action to see every account.');
  return row;
}

async function assertAnotherAdmin(ctx: Ctx, leaving: string) {
  const other = await ctx.db
    .selectFrom('account')
    .select('id')
    .where('role', '=', 'admin')
    .where('active', '=', true)
    .where('id', '!=', leaving)
    .executeTakeFirst();
  if (!other) {
    throw new ToralaneError('validation_failed', 'An instance must always have at least one admin. Make another account an admin first.');
  }
}

export async function insertAccount(
  db: Ctx['db'],
  deps: Deps,
  input: { username: string; name: string; email?: string; password?: string; role: Role; is_agent: boolean },
): Promise<AccountInfo> {
  if (input.password && !input.email) {
    throw new ToralaneError('validation_failed', 'email: required with a password, because people sign in with email and password.');
  }
  const clash = await db
    .selectFrom('account')
    .select('id')
    .where((eb) =>
      eb.or([eb('username', '=', input.username), ...(input.email ? [eb(eb.fn('lower', ['email']), '=', input.email.toLowerCase())] : [])]),
    )
    .executeTakeFirst();
  if (clash) throw new ToralaneError('conflict', 'An account with that username or email already exists. Pick another.');
  let authUserId: string | null = null;
  if (input.password) {
    if (!deps.credentials) throw new ToralaneError('validation_failed', 'password: sign-in credentials are not available here.');
    authUserId = await deps.credentials.createUser({ email: input.email!, name: input.name, password: input.password });
  }
  const row = await db
    .insertInto('account')
    .values({
      username: input.username,
      name: input.name,
      email: input.email ?? null,
      role: input.role,
      is_agent: input.is_agent,
      auth_user_id: authUserId,
      // A new account has nothing to catch up on: "What's new" starts with the next version.
      seen_release: CURRENT_VERSION,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return toAccountInfo(row);
}

function requireCredentials(ctx: Ctx) {
  if (!ctx.deps.credentials) throw new ToralaneError('validation_failed', 'password: sign-in credentials are not available here.');
  return ctx.deps.credentials;
}

/**
 * Changes an account's display name or email. The email is kept twice: on the account, and on the
 * sign-in (lower case) if the account has one. The account is written first, inside the caller's
 * transaction, and the sign-in last: if the sign-in refuses, the account's change is rolled back.
 */
async function changeAccount(
  ctx: Ctx,
  target: Selectable<Account>,
  change: { name?: string; email?: string | null },
  keepSession: string | undefined,
): Promise<{ row: Selectable<Account>; signedOut: boolean }> {
  if (change.name === undefined && change.email === undefined) {
    throw new ToralaneError('validation_failed', 'Pass a name or email to change.');
  }
  if (change.email === null && target.auth_user_id) {
    throw new ToralaneError(
      'validation_failed',
      'email: this account signs in with its email, so it cannot be removed. Give a different address instead.',
    );
  }
  if (change.email) {
    const clash = await ctx.db
      .selectFrom('account')
      .select('id')
      .where((eb) => eb(eb.fn('lower', ['email']), '=', change.email!.toLowerCase()))
      .where('id', '!=', target.id)
      .executeTakeFirst();
    if (clash) throw new ToralaneError('conflict', 'Another account already has that email. Pick another.');
  }
  const row = await ctx.db
    .updateTable('account')
    .set({ ...(change.name !== undefined ? { name: change.name } : {}), ...(change.email !== undefined ? { email: change.email } : {}) })
    .where('id', '=', target.id)
    .returningAll()
    .executeTakeFirstOrThrow();
  if (target.auth_user_id) {
    const email = change.email && change.email.toLowerCase() !== target.email?.toLowerCase() ? change.email : undefined;
    const name = change.name !== undefined && change.name !== target.name ? change.name : undefined;
    if (email || name) await requireCredentials(ctx).updateUser(target.auth_user_id, { email, name }, keepSession);
    return { row, signedOut: email !== undefined };
  }
  return { row, signedOut: false };
}

export const updateProfile = defineOperation({
  name: 'update_profile',
  title: 'Update profile',
  description:
    'Change your own display name or email. Changing the email of an account that signs in needs the current password and signs out its other browser sessions; tokens keep working. ' +
    'An account without a sign-in asks an admin to set its email.',
  access: 'any',
  hints: { readOnly: false, destructive: false, idempotent: true },
  // Not an MCP tool: it takes a password, and passwords should not pass through a model's context.
  mcp: false,
  input: z.strictObject({
    name: nameInput.optional(),
    email: emailInput.optional(),
    current_password: z.string().min(1).max(200).optional().describe('Needed to change the email'),
  }),
  async handler(ctx, input) {
    const row = await ctx.db.selectFrom('account').selectAll().where('id', '=', ctx.caller.account.id).executeTakeFirstOrThrow();
    if (input.email !== undefined && input.email.toLowerCase() !== row.email?.toLowerCase()) {
      if (!row.auth_user_id) {
        throw new ToralaneError(
          'validation_failed',
          'email: this account works through tokens and has no sign-in. An admin can set its email.',
        );
      }
      if (!input.current_password) {
        throw new ToralaneError('validation_failed', 'current_password: needed to change your email.');
      }
      if (!(await requireCredentials(ctx).verifyPassword(row.auth_user_id, input.current_password))) {
        throw new ToralaneError('permission_denied', 'The current password is not correct. Nothing was changed.');
      }
    }
    const changed = await changeAccount(ctx, row, { name: input.name, email: input.email }, ctx.caller.client.session);
    // signed_out: the email changed, so your other browser sessions were ended.
    return { account: publicAccount(toAccountInfo(changed.row)), signed_out: changed.signedOut };
  },
});

export const changePassword = defineOperation({
  name: 'change_password',
  title: 'Change password',
  description: 'Change your own sign-in password. Needs the current password. Other browser sessions are signed out; tokens keep working.',
  access: 'any',
  hints: { readOnly: false, destructive: false, idempotent: false },
  // Not an MCP tool: passwords should not pass through a model's context.
  mcp: false,
  input: z.strictObject({ current_password: z.string().min(1).max(200), new_password: password }),
  async handler(ctx, input) {
    const credentials = requireCredentials(ctx);
    const row = await ctx.db.selectFrom('account').select('auth_user_id').where('id', '=', ctx.caller.account.id).executeTakeFirstOrThrow();
    if (!row.auth_user_id) {
      throw new ToralaneError(
        'validation_failed',
        'This account has no password: it works through tokens. An admin can set one if it has an email.',
      );
    }
    if (!(await credentials.verifyPassword(row.auth_user_id, input.current_password))) {
      throw new ToralaneError('permission_denied', 'The current password is not correct. Nothing was changed.');
    }
    if (input.new_password === input.current_password) {
      throw new ToralaneError('validation_failed', 'new_password: must be different from the current password.');
    }
    await credentials.setPassword(row.auth_user_id, input.new_password, ctx.caller.client.session);
    return { changed: true as const };
  },
});

export const manageAccess = defineOperation({
  name: 'manage_access',
  title: 'Manage access',
  description:
    'Admin only. Manage accounts, roles and project grants. Set `action` to one of: ' +
    'create_account (username, name, email, password, role, is_agent), set_role (username, role), ' +
    'deactivate_account (username), reactivate_account (username), ' +
    'set_password (username, password: replaces the password of a person who has an email and signs out their browser sessions; their tokens keep working), ' +
    'update_account (username, and name or email or both: changes the display name or the email; a new email also becomes the address the person signs in with and signs out their browser sessions; email null removes it from an account that does not sign in), ' +
    'set_grant (username, project, level: read, write or none), list_accounts (accounts with their grants, a page at a time in username order; narrow with text, role, is_agent and active; `total` counts every match), ' +
    'get_account (username: one account with its grants), ' +
    'reset_two_factor (username: turns off two-factor authentication for a person who has lost their authenticator and recovery codes; an admin meets the setup again at their next page).',
  access: 'admin',
  hints: { readOnly: false, destructive: true, idempotent: false },
  mcp: true,
  input: z.strictObject({
    action: z.enum(actions.options.map((o) => o.shape.action.value) as [string, ...string[]]),
    username: z.string().optional().describe('The account to act on'),
    name: z.string().optional().describe('create_account, update_account: display name'),
    email: z
      .string()
      .nullable()
      .optional()
      .describe('create_account: email, required for people who sign in. update_account: the new email'),
    password: z
      .string()
      .optional()
      .describe(
        'create_account: initial password for a person; omit for token-only agent accounts. set_password: the new password, at least 8 characters',
      ),
    role: z.enum(ROLES).optional(),
    is_agent: z
      .boolean()
      .optional()
      .describe('create_account: show the agent badge. list_accounts: only agents (true) or only people (false)'),
    text: z.string().optional().describe('list_accounts: words to find in the username, name or email'),
    active: z.boolean().optional().describe('list_accounts: only active (true) or only deactivated (false) accounts'),
    limit: z.number().optional().describe('list_accounts: page size, 1-100 (default 25)'),
    cursor: z.string().optional().describe('list_accounts: next_cursor or previous_cursor from another page'),
    project: projectKeyInput.optional().describe('set_grant: project key'),
    level: z.enum(['read', 'write', 'none']).optional().describe('set_grant: "none" removes the grant'),
  }),
  async handler(ctx, raw) {
    requireRole(ctx, 'admin', 'Managing accounts, roles and grants');
    const input = actions.parse(raw);
    switch (input.action) {
      case 'list_accounts': {
        const offset = input.cursor ? decodeCursor(input.cursor, isOffset) : 0;
        let q = ctx.db.selectFrom('account');
        if (input.text) {
          // The text is matched as it is: % and _ are not wildcards.
          const pattern = `%${input.text.replace(/[\\%_]/g, '\\$&')}%`;
          q = q.where((eb) => eb.or([eb('username', 'ilike', pattern), eb('name', 'ilike', pattern), eb('email', 'ilike', pattern)]));
        }
        if (input.role) q = q.where('role', '=', input.role);
        if (input.is_agent !== undefined) q = q.where('is_agent', '=', input.is_agent);
        if (input.active !== undefined) q = q.where('active', '=', input.active);
        const { total } = await q.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow();
        const rows = await q.selectAll().orderBy('username').limit(input.limit).offset(offset).execute();
        const withGrants = await grantsOf(ctx, rows);
        return {
          accounts: rows.map(withGrants),
          total: Number(total),
          offset,
          next_cursor: offset + rows.length < Number(total) ? encodeCursor(offset + input.limit) : null,
          previous_cursor: offset > 0 ? encodeCursor(Math.max(0, offset - input.limit)) : null,
        };
      }
      case 'get_account': {
        const row = await findAccount(ctx, input.username);
        return { account: (await grantsOf(ctx, [row]))(row) };
      }
      case 'reset_two_factor': {
        const target = await findAccount(ctx, input.username);
        if (target.id === ctx.caller.account.id) {
          throw new ToralaneError(
            'permission_denied',
            'No admin can reset their own two-factor authentication. Set it up again on the Two-factor authentication page, or ask another admin.',
          );
        }
        await removeTwoFactor(ctx.db, target.id);
        return { account: (await grantsOf(ctx, [target]))(target) };
      }
      case 'create_account':
        return { account: publicAccount(await insertAccount(ctx.db, ctx.deps, input)) };
      case 'set_password': {
        const target = await findAccount(ctx, input.username);
        const credentials = requireCredentials(ctx);
        if (target.auth_user_id) {
          // Keep the admin's own browser signed in when they set their own password.
          const keep = target.id === ctx.caller.account.id ? ctx.caller.client.session : undefined;
          await credentials.setPassword(target.auth_user_id, input.password, keep);
          return { account: publicAccount(toAccountInfo(target)) };
        }
        if (!target.email) {
          throw new ToralaneError(
            'validation_failed',
            'That account has no email, so it cannot sign in with a password. It works through tokens instead.',
          );
        }
        const authUserId = await credentials.createUser({ email: target.email, name: target.name, password: input.password });
        const row = await ctx.db
          .updateTable('account')
          .set({ auth_user_id: authUserId })
          .where('id', '=', target.id)
          .returningAll()
          .executeTakeFirstOrThrow();
        return { account: publicAccount(toAccountInfo(row)) };
      }
      case 'update_account': {
        const target = await findAccount(ctx, input.username);
        // As with a password: an admin changing their own email stays signed in where they are.
        const keep = target.id === ctx.caller.account.id ? ctx.caller.client.session : undefined;
        const changed = await changeAccount(ctx, target, { name: input.name, email: input.email }, keep);
        // signed_out: the sign-in email changed, so the person's browser sessions were ended.
        return { account: publicAccount(toAccountInfo(changed.row)), signed_out: changed.signedOut };
      }
      case 'set_role': {
        const target = await findAccount(ctx, input.username);
        if (target.id === ctx.caller.account.id) {
          throw new ToralaneError('permission_denied', 'No account can change its own role. Ask another admin.');
        }
        if (target.role === 'admin' && input.role !== 'admin' && target.active) await assertAnotherAdmin(ctx, target.id);
        const row = await ctx.db
          .updateTable('account')
          .set({ role: input.role })
          .where('id', '=', target.id)
          .returningAll()
          .executeTakeFirstOrThrow();
        return { account: publicAccount(toAccountInfo(row)) };
      }
      case 'deactivate_account':
      case 'reactivate_account': {
        const target = await findAccount(ctx, input.username);
        const active = input.action === 'reactivate_account';
        if (!active && target.role === 'admin') await assertAnotherAdmin(ctx, target.id);
        const row = await ctx.db
          .updateTable('account')
          .set({ active })
          .where('id', '=', target.id)
          .returningAll()
          .executeTakeFirstOrThrow();
        return { account: publicAccount(toAccountInfo(row)) };
      }
      case 'set_grant': {
        const target = await findAccount(ctx, input.username);
        const project = await ctx.db
          .selectFrom('project')
          .select(['id', 'key'])
          .where('key', '=', input.project)
          .where('archived_at', 'is', null)
          .executeTakeFirst();
        if (!project) throw new ToralaneError('not_found', `Project ${input.project} not found. Use list_projects to see every project.`);
        if (target.role !== 'member') {
          throw new ToralaneError(
            'validation_failed',
            `That account is a${target.role === 'admin' ? 'n admin' : ' manager'} and already has full access to every project by role. Grants apply to members only.`,
          );
        }
        if (input.level === 'none') {
          await ctx.db.deleteFrom('project_grant').where('account_id', '=', target.id).where('project_id', '=', project.id).execute();
        } else {
          await ctx.db
            .insertInto('project_grant')
            .values({ account_id: target.id, project_id: project.id, level: input.level })
            .onConflict((oc) => oc.columns(['account_id', 'project_id']).doUpdateSet({ level: input.level }))
            .execute();
        }
        return { username: target.username, project: project.key, access: input.level };
      }
    }
  },
});

// --- Personal access tokens (SPEC §5.4) ---------------------------------------

const TOKEN_PREFIX = 'toralane_pat_';
// Tokens issued while the project was called Lanes keep working.
const LEGACY_TOKEN_PREFIX = 'lanes_pat_';
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const createToken = defineOperation({
  name: 'create_token',
  title: 'Create personal access token',
  description: 'Create a personal access token for your account (or, as an admin, another account). The token is shown once.',
  access: 'any',
  hints: { readOnly: false, destructive: false, idempotent: false },
  mcp: false,
  input: z.strictObject({
    name: nameInput.describe('What will use the token, e.g. "Claude Code"; shown in activity'),
    username: usernameInput.optional().describe('Admin only: create the token for this account'),
    expires_in_days: z.number().int().min(1).max(365).default(90),
  }),
  async handler(ctx, input) {
    const self = ctx.caller.account;
    let target: Pick<AccountInfo, 'id' | 'username' | 'role'> = self;
    if (input.username && input.username.toLowerCase() !== self.username.toLowerCase()) {
      requireRole(ctx, 'admin', 'Creating tokens for other accounts');
      const row = await findAccount(ctx, input.username);
      target = { id: row.id, username: row.username, role: row.role as Role };
    }
    const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const row = await ctx.db
      .insertInto('access_token')
      .values({
        account_id: target.id,
        name: input.name,
        token_hash: hashToken(token),
        prefix: token.slice(0, TOKEN_PREFIX.length + 4),
        created_by: self.id,
        expires_at: new Date(Date.now() + input.expires_in_days * 86_400_000),
      })
      .returning(['id', 'expires_at'])
      .executeTakeFirstOrThrow();
    return {
      id: row.id,
      name: input.name,
      username: target.username,
      token,
      expires_at: row.expires_at!.toISOString(),
      warnings:
        target.role === 'member'
          ? []
          : [
              `This token carries the full powers of the ${target.role} role. Prefer a dedicated member account with grants where one would do.`,
            ],
    };
  },
});

export const listTokens = defineOperation({
  name: 'list_tokens',
  title: 'List personal access tokens',
  description: 'List the personal access tokens of your account (or, as an admin, another account). Token values are never shown again.',
  access: 'any',
  hints: READ,
  mcp: false,
  input: z.strictObject({ username: usernameInput.optional() }),
  async handler(ctx, input) {
    const self = ctx.caller.account;
    let accountId = self.id;
    if (input.username && input.username.toLowerCase() !== self.username.toLowerCase()) {
      requireRole(ctx, 'admin', "Listing other accounts' tokens");
      accountId = (await findAccount(ctx, input.username)).id;
    }
    const rows = await ctx.db
      .selectFrom('access_token')
      .select(['id', 'name', 'prefix', 'created_at', 'expires_at', 'last_used_at'])
      .where('account_id', '=', accountId)
      .where('revoked_at', 'is', null)
      .orderBy('created_at', 'desc')
      .execute();
    return {
      tokens: rows.map((r) => ({
        id: r.id,
        name: r.name,
        prefix: r.prefix,
        created_at: r.created_at.toISOString(),
        expires_at: r.expires_at?.toISOString() ?? null,
        last_used_at: r.last_used_at?.toISOString() ?? null,
      })),
    };
  },
});

export const revokeToken = defineOperation({
  name: 'revoke_token',
  title: 'Revoke personal access token',
  description: 'Revoke a personal access token. It stops working immediately.',
  access: 'any',
  hints: { readOnly: false, destructive: true, idempotent: true },
  mcp: false,
  input: z.strictObject({ id: z.uuid() }),
  async handler(ctx, input) {
    const self = ctx.caller.account;
    const row = await ctx.db.selectFrom('access_token').select(['id', 'account_id']).where('id', '=', input.id).executeTakeFirst();
    // Another account's token is invisible to everyone but admins.
    if (!row || (row.account_id !== self.id && self.role !== 'admin')) {
      throw new ToralaneError('not_found', 'Token not found. Use list_tokens to see your tokens.');
    }
    await ctx.db
      .updateTable('access_token')
      .set({ revoked_at: new Date() })
      .where('id', '=', row.id)
      .where('revoked_at', 'is', null)
      .execute();
    return { id: row.id, revoked: true as const };
  },
});

/** Resolves a bearer token to its caller, or null if it is unknown, revoked, expired or its account is inactive. */
export async function resolveToken(db: Deps['db'], token: string): Promise<Caller | null> {
  if (!token.startsWith(TOKEN_PREFIX) && !token.startsWith(LEGACY_TOKEN_PREFIX)) return null;
  const row = await db
    .selectFrom('access_token as t')
    .innerJoin('account as a', 'a.id', 't.account_id')
    .selectAll('a')
    .select(['t.id as token_id', 't.name as token_name'])
    .where('t.token_hash', '=', hashToken(token))
    .where('t.revoked_at', 'is', null)
    .where((eb) => eb.or([eb('t.expires_at', 'is', null), eb('t.expires_at', '>', new Date())]))
    .where('a.active', '=', true)
    .executeTakeFirst();
  if (!row) return null;
  await db.updateTable('access_token').set({ last_used_at: new Date() }).where('id', '=', row.token_id).execute();
  const client: ClientInfo = { kind: 'token', name: row.token_name };
  return { account: toAccountInfo(row), client };
}
