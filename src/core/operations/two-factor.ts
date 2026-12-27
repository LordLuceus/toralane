// Two-factor sign-in (SPEC §5.4): a code from an authenticator app, or a single-use recovery
// code, after the password. The key and the codes never pass through MCP.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';

import { ToralaneError } from '../errors';
import { matchStep, newSecret, otpauthUri } from '../totp';
import { defineOperation, type Ctx, type Deps } from '../types';

type Db = Ctx['db'];

const RECOVERY_CODES = 10;
/** No letters or digits that are read or heard as each other. */
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** Wrong codes in a row before codes are refused for a while: six digits must not be guessable. */
export const MAX_WRONG_CODES = 5;
const LOCK_MS = 15 * 60_000;

export const TWO_FACTOR_REQUIRED =
  'Admins must turn on two-factor authentication before doing anything else. Set it up on the Two-factor authentication page.';

const now = (deps: Deps) => deps.now?.() ?? Date.now();

// --- Keeping the key and the codes ------------------------------------------------

function cipherKey(deps: Deps): Buffer {
  if (!deps.secretKey) throw new ToralaneError('validation_failed', 'Two-factor authentication is not available here.');
  return createHash('sha256').update(`toralane two-factor key:${deps.secretKey}`).digest();
}

/** The authenticator key has to be read back to check a code, so it is encrypted, not hashed. */
function seal(deps: Deps, text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cipherKey(deps), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), body.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}

/** Null when it cannot be read: the server's secret has changed since it was sealed. */
function open(deps: Deps, sealed: string): string | null {
  try {
    const [, iv, body, tag] = sealed.split('.');
    const decipher = createDecipheriv('aes-256-gcm', cipherKey(deps), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** As it is typed: capitals, spaces and the hyphen don't matter. */
const normalise = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, '');
const hashCode = (code: string) => createHash('sha256').update(normalise(code)).digest('hex');

async function newRecoveryCodes(db: Db, accountId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const chars = Array.from({ length: 10 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join('');
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
  await db.deleteFrom('recovery_code').where('account_id', '=', accountId).execute();
  await db
    .insertInto('recovery_code')
    .values(codes.map((code) => ({ account_id: accountId, code_hash: hashCode(code) })))
    .execute();
  return codes;
}

// --- State ------------------------------------------------------------------------

/** Whether two-factor authentication is on for an account. */
export async function twoFactorOn(db: Db, accountId: string): Promise<boolean> {
  const row = await db.selectFrom('two_factor').select('enabled_at').where('account_id', '=', accountId).executeTakeFirst();
  return Boolean(row?.enabled_at);
}

/** The accounts among `ids` that have it on. */
export async function twoFactorAmong(db: Db, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db
    .selectFrom('two_factor')
    .select('account_id')
    .where('account_id', 'in', ids)
    .where('enabled_at', 'is not', null)
    .execute();
  return new Set(rows.map((r) => r.account_id));
}

/**
 * Admins who sign in must have it. The rule is about signing in with a password, not about
 * being a person or an agent: an account that works through tokens alone has nothing to add a
 * second factor to.
 */
export const twoFactorRequired = (account: { role: string; auth_user_id: string | null }) =>
  account.role === 'admin' && account.auth_user_id !== null;

/** Takes two-factor authentication off an account, with its recovery codes. */
export async function removeTwoFactor(db: Db, accountId: string): Promise<void> {
  await db.deleteFrom('recovery_code').where('account_id', '=', accountId).execute();
  await db.deleteFrom('two_factor').where('account_id', '=', accountId).execute();
}

// --- At sign-in ---------------------------------------------------------------------

export type SignInCheck = 'proceed' | 'invalid' | 'code_required' | 'wrong_code' | 'locked';

/**
 * What stands between a password and a session. `proceed` leaves the password to the sign-in
 * itself: an account without two-factor, or an unknown email, gets no different answer here.
 * With two-factor on, the password is checked first, so nobody learns that an account has it
 * without knowing its password.
 */
export async function checkSignIn(db: Db, deps: Deps, input: { email: string; password: string; code?: string }): Promise<SignInCheck> {
  const account = await db
    .selectFrom('account')
    .select(['id', 'auth_user_id'])
    .where((eb) => eb(eb.fn('lower', ['email']), '=', input.email.trim().toLowerCase()))
    .where('active', '=', true)
    .executeTakeFirst();
  if (!account?.auth_user_id) return 'proceed';
  // Locked, so that two sign-ins at once can't both use one code or miss a count.
  const state = await db.selectFrom('two_factor').selectAll().where('account_id', '=', account.id).forUpdate().executeTakeFirst();
  if (!state?.enabled_at || !state.secret) return 'proceed';
  if (!deps.credentials || !(await deps.credentials.verifyPassword(account.auth_user_id, input.password))) return 'invalid';
  const code = input.code?.trim();
  if (!code) return 'code_required';

  const at = now(deps);
  const locked = state.locked_until !== null && state.locked_until.getTime() > at;
  if (locked) return 'locked';
  // A lock that has run out starts the count again.
  const failures = state.locked_until ? 0 : state.failed_attempts;
  const update = (set: { last_step?: number; failed_attempts: number; locked_until: Date | null }) =>
    db.updateTable('two_factor').set(set).where('account_id', '=', account.id).execute();

  // An unreadable key matches no code from the app; the recovery codes still work.
  const key = open(deps, state.secret);
  const step = key ? matchStep(key, code, at) : null;
  if (step !== null && (state.last_step === null || step > state.last_step)) {
    await update({ last_step: step, failed_attempts: 0, locked_until: null });
    return 'proceed';
  }
  if (step === null) {
    const spent = await db
      .updateTable('recovery_code')
      .set({ used_at: new Date(at) })
      .where('account_id', '=', account.id)
      .where('code_hash', '=', hashCode(code))
      .where('used_at', 'is', null)
      .returning('code_hash')
      .executeTakeFirst();
    if (spent) {
      await update({ failed_attempts: 0, locked_until: null });
      return 'proceed';
    }
  }
  const wrong = failures + 1;
  await update({ failed_attempts: wrong, locked_until: wrong >= MAX_WRONG_CODES ? new Date(at + LOCK_MS) : null });
  return 'wrong_code';
}

// --- The operation -------------------------------------------------------------------

const actions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }),
  z.object({ action: z.literal('start'), current_password: z.string().min(1).max(200).optional() }),
  z.object({ action: z.literal('confirm'), code: z.string().trim().min(1).max(20) }),
  z.object({ action: z.literal('disable'), current_password: z.string().min(1).max(200).optional() }),
  z.object({ action: z.literal('new_recovery_codes') }),
]);

async function requirePassword(ctx: Ctx, authUserId: string, password: string | undefined, why: string) {
  if (!password) throw new ToralaneError('validation_failed', `current_password: needed to ${why}.`);
  if (!ctx.deps.credentials || !(await ctx.deps.credentials.verifyPassword(authUserId, password))) {
    throw new ToralaneError('permission_denied', 'The current password is not correct. Nothing was changed.');
  }
}

export const manageTwoFactor = defineOperation({
  name: 'manage_two_factor',
  title: 'Manage two-factor authentication',
  description:
    'Two-factor authentication for your own sign-in. Set `action` to one of: status (whether it is on, whether your role requires it, and how many recovery codes are left), ' +
    'start (begins setup and returns the setup key and its otpauth address; needs current_password if it is already on), ' +
    'confirm (code: a code from the authenticator app; turns it on and returns the recovery codes, once), ' +
    'disable (current_password; not for admins), new_recovery_codes (replaces the recovery codes and returns the new ones, once).',
  access: 'any',
  hints: { readOnly: false, destructive: true, idempotent: false },
  // Not an MCP tool: keys, codes and passwords should not pass through a model's context.
  mcp: false,
  beforeTwoFactor: true,
  input: z.strictObject({
    action: z.enum(actions.options.map((o) => o.shape.action.value) as [string, ...string[]]),
    current_password: z.string().optional(),
    code: z.string().optional(),
  }),
  async handler(ctx, raw) {
    const input = actions.parse(raw);
    const { db, deps } = ctx;
    const account = await db.selectFrom('account').selectAll().where('id', '=', ctx.caller.account.id).executeTakeFirstOrThrow();
    const state = await db.selectFrom('two_factor').selectAll().where('account_id', '=', account.id).forUpdate().executeTakeFirst();
    const on = Boolean(state?.enabled_at);

    switch (input.action) {
      case 'status': {
        const { left } = await db
          .selectFrom('recovery_code')
          .select((eb) => eb.fn.countAll<string>().as('left'))
          .where('account_id', '=', account.id)
          .where('used_at', 'is', null)
          .executeTakeFirstOrThrow();
        return { on, required: twoFactorRequired(account), recovery_codes_left: Number(left) };
      }
      case 'start': {
        if (!account.auth_user_id) {
          throw new ToralaneError(
            'validation_failed',
            'This account has no password: it works through tokens, which need no second factor.',
          );
        }
        // Setting it up again, on a new device, is as serious as turning it off.
        if (on) await requirePassword(ctx, account.auth_user_id, input.current_password, 'set up two-factor authentication again');
        const secret = newSecret();
        const pending_secret = seal(deps, secret);
        await db
          .insertInto('two_factor')
          .values({ account_id: account.id, pending_secret })
          .onConflict((oc) => oc.column('account_id').doUpdateSet({ pending_secret }))
          .execute();
        return { secret, uri: otpauthUri(secret, account.email ?? account.username) };
      }
      case 'confirm': {
        if (!state?.pending_secret) {
          throw new ToralaneError('validation_failed', 'There is no setup to confirm. Start setting up two-factor authentication first.');
        }
        const pending = open(deps, state.pending_secret);
        const step = pending ? matchStep(pending, input.code, now(deps)) : null;
        if (step === null) {
          throw new ToralaneError(
            'validation_failed',
            'code: that is not the code the authenticator app shows now. Check that the setup key was entered correctly and try the next code.',
          );
        }
        await db
          .updateTable('two_factor')
          .set({
            secret: state.pending_secret,
            pending_secret: null,
            enabled_at: new Date(now(deps)),
            last_step: step,
            failed_attempts: 0,
            locked_until: null,
          })
          .where('account_id', '=', account.id)
          .execute();
        // A new device comes with new recovery codes: the old ones may have been kept with the old one.
        return { recovery_codes: await newRecoveryCodes(db, account.id) };
      }
      case 'disable': {
        if (!on || !account.auth_user_id) throw new ToralaneError('validation_failed', 'Two-factor authentication is already off.');
        if (twoFactorRequired(account)) {
          throw new ToralaneError(
            'permission_denied',
            'Admins must keep two-factor authentication on. You can set it up again on a new device instead.',
          );
        }
        await requirePassword(ctx, account.auth_user_id, input.current_password, 'turn off two-factor authentication');
        await removeTwoFactor(db, account.id);
        return { on: false };
      }
      case 'new_recovery_codes': {
        if (!on)
          throw new ToralaneError('validation_failed', 'Two-factor authentication is off, so there are no recovery codes to replace.');
        return { recovery_codes: await newRecoveryCodes(db, account.id) };
      }
    }
  },
});
