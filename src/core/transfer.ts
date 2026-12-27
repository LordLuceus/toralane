// Moves one project between Toralane instances as a JSON document: the project,
// its columns, labels, tasks, comments and grants. Accounts travel as
// usernames only; credentials, tokens and email addresses never leave the
// instance. Used by scripts/export-project.mts and scripts/import-project.mts.
import { sql } from 'kysely';
import { z } from 'zod';

import type { Db } from './db/client';
import { ToralaneError } from './errors';
import { syncReferences } from './references';
import { CURRENT_VERSION } from './releases';

const row = z.record(z.string(), z.unknown());
const exportSchema = z.object({
  // 'lanes-project' is the same format under the project's former name.
  format: z.enum(['toralane-project', 'lanes-project']),
  version: z.literal(1),
  exported_at: z.string(),
  /** Everyone the project refers to: creators, assignees, comment authors, grant holders. */
  accounts: z.array(z.object({ username: z.string(), name: z.string(), is_agent: z.boolean() })),
  project: row,
  columns: z.array(row),
  labels: z.array(row),
  tasks: z.array(row),
  task_labels: z.array(row),
  comments: z.array(row),
  grants: z.array(row),
});
export type ProjectExport = z.infer<typeof exportSchema>;

// The columns that travel, per table. Account references are listed apart:
// they hold a username in the file and an id in the database.
const TABLES = {
  project: {
    columns: ['id', 'key', 'name', 'description', 'settings', 'task_seq', 'version', 'created_at', 'archived_at'],
    accounts: ['created_by'],
  },
  board_column: { columns: ['id', 'project_id', 'name', 'position', 'category', 'wip_limit'], accounts: [] },
  label: { columns: ['id', 'project_id', 'name', 'colour'], accounts: [] },
  task: {
    columns: [
      'id',
      'project_id',
      'seq',
      'title',
      'description',
      'column_id',
      'position',
      'priority',
      'due_date',
      'blocked_reason',
      'version',
      'created_at',
      'updated_at',
      'archived_at',
    ],
    accounts: ['assignee_id', 'created_by'],
  },
  task_label: { columns: ['task_id', 'label_id'], accounts: [] },
  comment: { columns: ['id', 'task_id', 'body', 'created_at', 'edited_at', 'deleted_at'], accounts: ['author_id'] },
  project_grant: { columns: ['project_id', 'level'], accounts: ['account_id'] },
} as const;
type Table = keyof typeof TABLES;
type Row = Record<string, unknown>;

/** Reads rows as JSON in SQL, so timestamps keep their full precision and dates stay dates. */
async function read(db: Db, table: Table, where: ReturnType<typeof sql>): Promise<Row[]> {
  const { columns, accounts } = TABLES[table];
  const picked = sql.join([...columns, ...accounts].map((c) => sql.lit(c)));
  const res = await sql<{ row: Row }>`
    select (select jsonb_object_agg(k, v) from jsonb_each(to_jsonb(t)) as e(k, v) where k in (${picked})) as row
    from ${sql.table(table)} t where ${where} order by to_jsonb(t)::text
  `.execute(db);
  return res.rows.map((r) => r.row);
}

export async function exportProject(db: Db, key: string): Promise<ProjectExport> {
  const k = key.toUpperCase();
  const [project] = await read(db, 'project', sql`t.key = ${k}`);
  if (!project) throw new ToralaneError('not_found', `Project ${k} not found.`);
  const inProject = sql`t.project_id = ${project.id}`;
  const ofTask = sql`t.task_id in (select id from task where project_id = ${project.id})`;
  const rows = {
    project: [project],
    board_column: await read(db, 'board_column', inProject),
    label: await read(db, 'label', inProject),
    task: await read(db, 'task', inProject),
    task_label: await read(db, 'task_label', ofTask),
    comment: await read(db, 'comment', ofTask),
    project_grant: await read(db, 'project_grant', inProject),
  };

  // Swap account ids for usernames.
  const ids = new Set<string>();
  for (const table of Object.keys(rows) as Table[]) {
    for (const r of rows[table]) for (const c of TABLES[table].accounts) if (r[c]) ids.add(r[c] as string);
  }
  const people = ids.size
    ? await db
        .selectFrom('account')
        .select(['id', 'username', 'name', 'is_agent'])
        .where('id', 'in', [...ids])
        .orderBy('username')
        .execute()
    : [];
  const usernameOf = new Map(people.map((p) => [p.id, p.username]));
  for (const table of Object.keys(rows) as Table[]) {
    for (const r of rows[table]) for (const c of TABLES[table].accounts) if (r[c]) r[c] = usernameOf.get(r[c] as string);
  }

  return {
    format: 'toralane-project',
    version: 1,
    exported_at: new Date().toISOString(),
    accounts: people.map((p) => ({ username: p.username, name: p.name, is_agent: p.is_agent })),
    project,
    columns: rows.board_column,
    labels: rows.label,
    tasks: rows.task,
    task_labels: rows.task_label,
    comments: rows.comment,
    grants: rows.project_grant,
  };
}

export interface ImportResult {
  project: string;
  tasks: number;
  comments: number;
  created_accounts: string[];
}

/**
 * Creates the exported project in this instance, all or nothing. The people
 * it refers to must already have accounts with the same usernames, unless
 * `createAccounts` is set: then the missing ones are created as deactivated
 * members with no way to sign in, for an admin to sort out afterwards.
 */
export async function importProject(db: Db, input: unknown, options: { createAccounts?: boolean } = {}): Promise<ImportResult> {
  const parsed = exportSchema.safeParse(input);
  if (!parsed.success)
    throw new ToralaneError('validation_failed', 'This file is not a Toralane project export (format "toralane-project", version 1).');
  const data = parsed.data;
  const key = String(data.project.key);

  return db.transaction().execute(async (trx) => {
    const clash = await trx
      .selectFrom('project')
      .select('id')
      .where((eb) => eb.or([eb('key', '=', key), eb('id', '=', String(data.project.id))]))
      .executeTakeFirst();
    if (clash)
      throw new ToralaneError(
        'conflict',
        `Project ${key} already exists here (archived projects count too). Importing never overwrites a project.`,
      );

    const usernames = data.accounts.map((a) => a.username);
    const existing = usernames.length
      ? await trx.selectFrom('account').select(['id', 'username']).where('username', 'in', usernames).execute()
      : [];
    const idOf = new Map(existing.map((a) => [a.username.toLowerCase(), a.id]));
    const missing = data.accounts.filter((a) => !idOf.has(a.username.toLowerCase()));
    if (missing.length && !options.createAccounts) {
      throw new ToralaneError(
        'validation_failed',
        `These accounts do not exist here: ${missing.map((a) => a.username).join(', ')}. Create them first with the same usernames, ` +
          'or import with --create-accounts to add them as deactivated placeholders.',
      );
    }
    for (const a of missing) {
      const created = await trx
        .insertInto('account')
        .values({ username: a.username, name: a.name, is_agent: a.is_agent, role: 'member', active: false, seen_release: CURRENT_VERSION })
        .returning('id')
        .executeTakeFirstOrThrow();
      idOf.set(a.username.toLowerCase(), created.id);
    }

    const insert = async (table: Table, rows: Row[]) => {
      if (!rows.length) return;
      const { columns, accounts } = TABLES[table];
      const withIds = rows.map((r) => {
        const out: Row = { ...r };
        for (const c of accounts) {
          if (out[c] == null) continue;
          const id = idOf.get(String(out[c]).toLowerCase());
          if (!id) throw new ToralaneError('validation_failed', `The export refers to an account it does not list: ${String(out[c])}.`);
          out[c] = id;
        }
        return out;
      });
      const names = sql.join([...columns, ...accounts].map((c) => sql.ref(c)));
      await sql`
        insert into ${sql.table(table)} (${names})
        select ${names} from jsonb_populate_recordset(null::${sql.table(table)}, ${JSON.stringify(withIds)}::jsonb)
      `.execute(trx);
    };

    await insert('project', [data.project]);
    await insert('board_column', data.columns);
    await insert('label', data.labels);
    await insert('task', data.tasks);
    await insert('task_label', data.task_labels);
    await insert('comment', data.comments);
    await insert('project_grant', data.grants);
    // Not exported: the references are found again in the text.
    await syncReferences(trx, sql`t.project_id = ${String(data.project.id)}`);

    return { project: key, tasks: data.tasks.length, comments: data.comments.length, created_accounts: missing.map((a) => a.username) };
  });
}
