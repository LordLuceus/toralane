import { sql, type Kysely } from 'kysely';

// Comments can be edited (by their author). `edited_at` is when the text last changed; it stays
// null for a comment that never was, which is every comment that exists so far.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table comment add column edited_at timestamptz`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table comment drop column edited_at`.execute(db);
}
