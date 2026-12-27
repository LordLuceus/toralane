import { Kysely, PostgresDialect } from 'kysely';
import { Migrator, type Migration } from 'kysely/migration';
import pg from 'pg';

import type { DB } from './types.gen';
import * as m001 from './migrations/001_core';
import * as m002 from './migrations/002_done_newest_first';
import * as m003 from './migrations/003_comment_edited_at';
import * as m004 from './migrations/004_comment_deleted_at';
import * as m005 from './migrations/005_account_seen_release';
import * as m006 from './migrations/006_task_reference';
import * as m007 from './migrations/007_two_factor';

export type Db = Kysely<DB>;

// DATE columns stay 'YYYY-MM-DD' strings; they are calendar dates, not instants.
pg.types.setTypeParser(1082, (v) => v);

export function createDb(connectionString: string): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max: 10 });
  return { db: new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }), pool };
}

// Migrations are listed statically so the same code runs from scripts, tests
// and the bundled server (no filesystem scan at runtime).
const migrations: Record<string, Migration> = {
  '001_core': m001,
  '002_done_newest_first': m002,
  '003_comment_edited_at': m003,
  '004_comment_deleted_at': m004,
  '005_account_seen_release': m005,
  '006_task_reference': m006,
  '007_two_factor': m007,
};

export async function migrateToLatest(db: Kysely<any>): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: { getMigrations: async () => migrations },
  });
  const { error } = await migrator.migrateToLatest();
  if (error) throw error;
}
