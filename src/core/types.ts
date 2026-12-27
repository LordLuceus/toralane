import type { Transaction } from 'kysely';
import type { z } from 'zod';

import type { Db } from './db/client';
import type { DB } from './db/types.gen';

export const ROLES = ['admin', 'manager', 'member'] as const;
export type Role = (typeof ROLES)[number];

export const CATEGORIES = ['backlog', 'ready', 'active', 'blocked', 'review', 'done', 'cancelled'] as const;
export type Category = (typeof CATEGORIES)[number];

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** The contrast-checked label palette (SPEC §9). Colours are names, not hex. */
export const LABEL_COLOURS = ['grey', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'] as const;
export type LabelColour = (typeof LABEL_COLOURS)[number];

export interface AccountInfo {
  id: string;
  username: string;
  name: string;
  email: string | null;
  role: Role;
  is_agent: boolean;
  active: boolean;
}

/** How the caller reached us; recorded for attribution (SPEC §5.5). */
export interface ClientInfo {
  kind: 'web' | 'token' | 'oauth' | 'system';
  name: string;
  /** The browser session behind a web caller, so a password change can keep it signed in. */
  session?: string;
}

export interface Caller {
  account: AccountInfo;
  client: ClientInfo;
}

/** Ports the core needs from the outside world. */
export interface Deps {
  db: Db;
  /** Email-and-password sign-in for human accounts. Passwords never touch Toralane's own tables. */
  credentials?: {
    /** Creates the sign-in; returns the auth user id. */
    createUser(input: { email: string; name: string; password: string }): Promise<string>;
    verifyPassword(authUserId: string, password: string): Promise<boolean>;
    /** Replaces the password and signs out the user's browser sessions, except `keepSession`. */
    setPassword(authUserId: string, password: string, keepSession?: string): Promise<void>;
    /**
     * Changes the sign-in's email or name; the password stays. A new email signs out the user's
     * browser sessions, except `keepSession`, and is refused with `conflict` if another sign-in has it.
     */
    updateUser(authUserId: string, change: { email?: string; name?: string }, keepSession?: string): Promise<void>;
  };
  /** Encrypts the authenticator keys of two-factor sign-in at rest. Changing it makes them unreadable. */
  secretKey?: string;
  /** The time in milliseconds; tests of time-based codes set it. */
  now?: () => number;
}

export interface Ctx {
  /** The database, or the open transaction for write operations. */
  db: Db | Transaction<DB>;
  caller: Caller;
  deps: Deps;
}

/** Minimum access an operation needs; documentation for the tool catalogue. */
export type AccessLevel = 'any' | 'read' | 'write' | 'manager' | 'admin';

export interface Operation<S extends z.ZodType = z.ZodType, O = unknown> {
  name: string;
  title: string;
  /** Static text only: never interpolate user-written content (SPEC §6.2). */
  description: string;
  input: S;
  access: AccessLevel;
  hints: { readOnly: boolean; destructive: boolean; idempotent: boolean };
  /** Exposed as an MCP tool. REST and server functions can call every operation. */
  mcp: boolean;
  /** Open to an admin's browser session that has yet to set up two-factor authentication. */
  beforeTwoFactor?: boolean;
  handler(ctx: Ctx, input: z.output<S>): Promise<O>;
}

export function defineOperation<S extends z.ZodType, O>(op: Operation<S, O>): Operation<S, O> {
  return op;
}

export const READ = { readOnly: true, destructive: false, idempotent: true } as const;
