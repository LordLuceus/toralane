import { sql, type Kysely } from 'kysely';

// The newest version whose "What's new" an account has been shown. It stays null for the accounts
// that exist now, so each of them is shown the notes of the first version that has any; accounts
// created from here on start at the version they were created on.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table account add column seen_release text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table account drop column seen_release`.execute(db);
}
