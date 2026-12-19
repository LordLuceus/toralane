import { sql, type Kysely } from 'kysely';

// Deleting a comment hides it instead of removing the row, like everything else a normal write
// "deletes". `deleted_at` is null for a comment that is still there.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table comment add column deleted_at timestamptz`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table comment drop column deleted_at`.execute(db);
}
