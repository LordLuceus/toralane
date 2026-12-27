// Task references: a task id written in a description or comment ("Related to MW-19") connects the
// two tasks. `task_reference` holds what each task names; it is rebuilt from the task's own text
// whenever that text changes, so it never has to be edited by hand.
import { sql, type RawBuilder } from 'kysely';

import { roleAccess } from './access';
import type { Ctx } from './types';

/** A task id as written: the project key in capitals, a hyphen, the number. Whole words only. */
const TASK_ID = '\\m([A-Z][A-Z0-9]{1,9})-([1-9][0-9]{0,8})\\M';

/** Rebuilds the references of the tasks that `tasks` (a condition on `task t`) selects. */
export async function syncReferences(db: Ctx['db'], tasks: RawBuilder<unknown>): Promise<void> {
  await sql`delete from task_reference where source_task_id in (select t.id from task t where ${tasks})`.execute(db);
  await sql`
    insert into task_reference (source_task_id, project_key, seq)
    select distinct s.task_id, m[1], m[2]::integer
    from (
      select t.id as task_id, t.description as body from task t where ${tasks}
      union all
      select c.task_id, c.body from comment c join task t on t.id = c.task_id where c.deleted_at is null and ${tasks}
    ) s
    cross join lateral regexp_matches(s.body, ${TASK_ID}, 'g') m
    on conflict do nothing
  `.execute(db);
}

export interface LinkedTask {
  id: string;
  title: string;
  column: string;
  archived: boolean;
}

/**
 * The tasks a task names and the tasks that name it. A task in a project the caller can't see, or
 * in an archived project, is left out, as if it did not exist (SPEC §5.3).
 */
export async function referencesOf(
  ctx: Ctx,
  task: { uuid: string; project: string; id: string },
): Promise<{ references: LinkedTask[]; mentioned_in: LinkedTask[] }> {
  const { account } = ctx.caller;
  const visible =
    roleAccess(account.role) === 'none' ? sql`p.id in (select project_id from project_grant where account_id = ${account.id})` : sql`true`;
  const linked = sql`p.key || '-' || t.seq as id, t.title, c.name as "column", t.archived_at is not null as archived`;
  const seq = Number(task.id.slice(task.id.lastIndexOf('-') + 1));
  const references = await sql<LinkedTask>`
    select ${linked}
    from task_reference r
    join project p on p.key = r.project_key and p.archived_at is null
    join task t on t.project_id = p.id and t.seq = r.seq
    join board_column c on c.id = t.column_id
    where r.source_task_id = ${task.uuid} and t.id <> ${task.uuid} and ${visible}
    order by p.key, t.seq
  `.execute(ctx.db);
  const mentionedIn = await sql<LinkedTask>`
    select ${linked}
    from task_reference r
    join task t on t.id = r.source_task_id
    join project p on p.id = t.project_id and p.archived_at is null
    join board_column c on c.id = t.column_id
    where r.project_key = ${task.project} and r.seq = ${seq} and t.id <> ${task.uuid} and ${visible}
    order by p.key, t.seq
  `.execute(ctx.db);
  return { references: references.rows, mentioned_in: mentionedIn.rows };
}
