import { sql, type Kysely } from 'kysely';

// Two-factor sign-in (TL-28). `two_factor` holds an account's authenticator key, encrypted, once
// setup has started; it is on when `enabled_at` is set. A key being set up on a new device waits
// in `pending_secret` until a code from it confirms it. `recovery_code` holds the single-use
// codes, hashed like access tokens. Nothing changes for existing accounts: they have no rows.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table two_factor (
      account_id uuid primary key references account (id) on delete cascade,
      secret text,
      pending_secret text,
      enabled_at timestamptz,
      -- The time step of the last code that was accepted: a code works once.
      last_step integer,
      failed_attempts integer not null default 0,
      locked_until timestamptz
    )
  `.execute(db);
  await sql`
    create table recovery_code (
      account_id uuid not null references account (id) on delete cascade,
      code_hash text not null,
      used_at timestamptz,
      primary key (account_id, code_hash)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table recovery_code`.execute(db);
  await sql`drop table two_factor`.execute(db);
}
