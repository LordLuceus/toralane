// Better Auth: browser sessions (email and password) for the web UI. Its
// tables live in their own `auth` schema and share Toralane's connection pool
// (SPEC §14.1). OAuth for MCP clients arrives in P3.
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { sql } from 'kysely';

import type { Deps } from '../core';
import { ToralaneError } from '../core/errors';
import type { Db } from '../core/db/client';

export interface AuthConfig {
  db: Db;
  secret: string;
  baseURL: string;
  /** Origins besides baseURL that may sign in. */
  trustedOrigins?: string[];
}

function authOptions({ db, secret, baseURL, trustedOrigins = [] }: AuthConfig): BetterAuthOptions {
  return {
    database: { db: db as never, type: 'postgres', schemaName: 'auth' },
    secret,
    baseURL,
    trustedOrigins: [baseURL, ...trustedOrigins],
    // Accounts are created by an admin (or first-run setup), never by public sign-up.
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 8 },
    telemetry: { enabled: false },
  };
}

export function createAuth(config: AuthConfig) {
  return betterAuth(authOptions(config));
}
export type Auth = ReturnType<typeof createAuth>;

export async function migrateAuth(config: AuthConfig): Promise<void> {
  await sql`create schema if not exists auth`.execute(config.db);
  const { runMigrations } = await getMigrations(authOptions(config));
  await runMigrations();
}

/** The core's credentials port: email-and-password sign-ins, kept by Better Auth. */
export function credentialsPort(auth: Auth): NonNullable<Deps['credentials']> {
  return {
    async createUser({ email, name, password }) {
      const ctx = await auth.$context;
      const user = await ctx.internalAdapter.createUser(
        { email: email.toLowerCase(), name, emailVerified: true },
        { method: 'email-password' },
      );
      await ctx.internalAdapter.linkAccount({
        userId: user.id,
        providerId: 'credential',
        accountId: user.id,
        password: await ctx.password.hash(password),
      });
      return user.id;
    },
    async verifyPassword(authUserId, password) {
      const ctx = await auth.$context;
      const hash = (await ctx.internalAdapter.findAccounts(authUserId)).find((a) => a.providerId === 'credential')?.password;
      return hash ? ctx.password.verify({ hash, password }) : false;
    },
    async setPassword(authUserId, password, keepSession) {
      const ctx = await auth.$context;
      const hash = await ctx.password.hash(password);
      const hasCredential = (await ctx.internalAdapter.findAccounts(authUserId)).some((a) => a.providerId === 'credential');
      if (hasCredential) await ctx.internalAdapter.updatePassword(authUserId, hash);
      else await ctx.internalAdapter.linkAccount({ userId: authUserId, providerId: 'credential', accountId: authUserId, password: hash });
      // Anyone holding an old session must sign in again with the new password.
      const others = (await ctx.internalAdapter.listSessions(authUserId)).map((s) => s.token).filter((t) => t !== keepSession);
      if (others.length) await ctx.internalAdapter.deleteSessions(others);
    },
    async updateUser(authUserId, change, keepSession) {
      const ctx = await auth.$context;
      const email = change.email?.toLowerCase();
      if (email) {
        const holder = await ctx.internalAdapter.findUserByEmail(email);
        if (holder && holder.user.id !== authUserId) {
          throw new ToralaneError('conflict', 'Another account already signs in with that email. Pick another.');
        }
      }
      // The password and the emailVerified flag stay as they are.
      await ctx.internalAdapter.updateUser(authUserId, { ...(email ? { email } : {}), ...(change.name ? { name: change.name } : {}) });
      if (!email) return;
      // Sessions opened under the old address end, as after a new password.
      const others = (await ctx.internalAdapter.listSessions(authUserId)).map((s) => s.token).filter((t) => t !== keepSession);
      if (others.length) await ctx.internalAdapter.deleteSessions(others);
    },
  };
}
