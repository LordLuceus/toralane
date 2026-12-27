import { sql, type Kysely } from 'kysely';

// Which tasks a task names in its description or comments ("Related to MW-19"). The target is kept
// as written, project key and number, not as a task row: a mention may come before the task it
// names, and "Mentioned in" is then found the moment that task exists.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table task_reference (
      source_task_id uuid not null references task(id) on delete cascade,
      project_key text not null,
      seq integer not null,
      primary key (source_task_id, project_key, seq)
    )
  `.execute(db);
  await sql`create index task_reference_target on task_reference (project_key, seq)`.execute(db);
  await backfill(db);
}

/** Finds the mentions in the text that is already there. Existing rows are left alone. */
export async function backfill(db: Kysely<unknown>): Promise<void> {
  await sql`
    insert into task_reference (source_task_id, project_key, seq)
    select distinct s.task_id, m[1], m[2]::integer
    from (
      select id as task_id, description as body from task
      union all
      select task_id, body from comment where deleted_at is null
    ) s
    cross join lateral regexp_matches(s.body, '\\m([A-Z][A-Z0-9]{1,9})-([1-9][0-9]{0,8})\\M', 'g') m
    on conflict do nothing
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table task_reference`.execute(db);
}
