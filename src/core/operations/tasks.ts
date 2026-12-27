import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';

import { assertAccess, atLeast, projectAccess, requireProject, roleAccess, type ProjectAccess, type ProjectRow } from '../access';
import { ToralaneError } from '../errors';
import { dateInput, decodeCursor, encodeCursor, idempotent, pageInput, projectKeyInput, taskIdInput } from '../shared';
import { CATEGORIES, PRIORITIES, READ, defineOperation, type Category, type Ctx, type Priority } from '../types';
import { referencesOf, syncReferences } from '../references';
import { listColumns, projectDetail, type ColumnRow } from './projects';

// --- Reading tasks ----------------------------------------------------------

interface TaskRow {
  uuid: string;
  id: string;
  project: string;
  project_id: string;
  title: string;
  description: string;
  column: string;
  category: Category;
  column_id: string;
  position: number;
  assignee: string | null;
  priority: Priority;
  due_date: string | null;
  blocked_reason: string | null;
  version: number;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  updated_cursor: string;
  archived_at: Date | null;
  labels: string[];
}

const TASK_SELECT = sql`
  select t.id as uuid, p.key || '-' || t.seq as id, p.key as project, t.project_id,
    t.title, t.description, c.name as "column", c.category, t.column_id, t.position,
    a.username as assignee, t.priority, t.due_date, t.blocked_reason, t.version,
    cb.username as created_by, t.created_at, t.updated_at, t.updated_at::text as updated_cursor,
    t.archived_at,
    coalesce((
      select json_agg(l.name order by l.name)
      from task_label tl join label l on l.id = tl.label_id
      where tl.task_id = t.id
    ), '[]'::json) as labels
  from task t
  join project p on p.id = t.project_id
  join board_column c on c.id = t.column_id
  join account cb on cb.id = t.created_by
  left join account a on a.id = t.assignee_id`;

async function selectTasks(db: Ctx['db'], where: RawBuilder<unknown>, tail: RawBuilder<unknown> = sql``): Promise<TaskRow[]> {
  const { rows } = await sql<TaskRow>`${TASK_SELECT} where ${where} ${tail}`.execute(db);
  return rows;
}

/** The compact shape every tool returns for a task (SPEC §3.4). */
export function summary(t: TaskRow) {
  return {
    id: t.id,
    title: t.title,
    column: t.column,
    category: t.category,
    assignee: t.assignee,
    priority: t.priority,
    labels: t.labels,
    due_date: t.due_date,
    // Why the task is stalled; null unless it sits in a `blocked` column.
    blocked_reason: t.blocked_reason,
    version: t.version,
  };
}
export type TaskSummary = ReturnType<typeof summary>;

function full(t: TaskRow) {
  return {
    ...summary(t),
    project: t.project,
    description: t.description,
    created_by: t.created_by,
    created_at: t.created_at.toISOString(),
    updated_at: t.updated_at.toISOString(),
    archived: t.archived_at !== null,
  };
}

const splitId = (id: string) => {
  const i = id.lastIndexOf('-');
  return { key: id.slice(0, i), seq: Number(id.slice(i + 1)) };
};

const taskNotFound = (id: string) => new ToralaneError('not_found', `Task ${id} not found. Use search_tasks to find tasks you can access.`);

/**
 * Loads a task by its display id and checks access to its project. For
 * writes the row is locked so version checks and updates are atomic.
 */
async function requireTask(
  ctx: Ctx,
  id: string,
  need: 'read' | 'write' | 'manage',
  action: string,
): Promise<{ task: TaskRow; access: ProjectAccess }> {
  const { key, seq } = splitId(id);
  const [task] = await selectTasks(
    ctx.db,
    sql`p.key = ${key} and t.seq = ${seq} and p.archived_at is null`,
    need === 'read' ? sql`` : sql`for update of t`,
  );
  const access = task ? await projectAccess(ctx.db, ctx.caller.account, task.project_id) : 'none';
  if (!task || access === 'none') throw taskNotFound(id);
  assertAccess(ctx, access, need, key, action);
  return { task, access };
}

async function reload(ctx: Ctx, uuid: string): Promise<TaskRow> {
  const [task] = await selectTasks(ctx.db, sql`t.id = ${uuid}`);
  return task;
}

function assertEditable(task: TaskRow, expectedVersion: number | undefined) {
  if (task.archived_at) {
    throw new ToralaneError('validation_failed', `${task.id} is archived and can't be changed. A manager or admin can restore it.`);
  }
  if (expectedVersion !== undefined && expectedVersion !== task.version) {
    throw new ToralaneError(
      'conflict',
      `${task.id} has changed: it is at version ${task.version}, not ${expectedVersion}. Re-apply your change to the current state included here, passing expected_version ${task.version}.`,
      summary(task),
    );
  }
}

// --- Shared write helpers -----------------------------------------------------

/** Resolves a column by name, or by category to the first column in it. */
function resolveColumn(columns: ColumnRow[], ref: string, key: string): ColumnRow {
  const wanted = ref.trim().toLowerCase();
  const col = columns.find((c) => c.name.toLowerCase() === wanted) ?? columns.find((c) => c.category === wanted);
  if (!col) {
    throw new ToralaneError(
      'validation_failed',
      `column: ${key} has no column with that name or category. Call get_project to see its columns.`,
    );
  }
  return col;
}

async function resolveAssignee(ctx: Ctx, username: string, project: { id: string; key: string }): Promise<string> {
  const account = await ctx.db
    .selectFrom('account')
    .select(['id', 'role'])
    .where('username', '=', username)
    .where('active', '=', true)
    .executeTakeFirst();
  const access = account ? await projectAccess(ctx.db, { id: account.id, role: account.role as never }, project.id) : 'none';
  if (!account || !atLeast(access, 'write')) {
    throw new ToralaneError(
      'validation_failed',
      `assignee: must be an active account with write access to ${project.key}. Call get_project to see who has access.`,
    );
  }
  return account.id;
}

async function findLabels(ctx: Ctx, project: { id: string; key: string }, names: string[]) {
  const unique = [...new Set(names.map((n) => n.toLowerCase()))];
  const found = unique.length
    ? await ctx.db.selectFrom('label').select(['id', 'name']).where('project_id', '=', project.id).where('name', 'in', unique).execute()
    : [];
  if (found.length !== unique.length) {
    throw new ToralaneError(
      'validation_failed',
      `labels: ${unique.length - found.length} of the given labels don't exist in ${project.key}. Call get_project to see its labels.`,
    );
  }
  return found;
}

async function setLabels(ctx: Ctx, taskUuid: string, project: { id: string; key: string }, names: string[]) {
  const found = await findLabels(ctx, project, names);
  await ctx.db.deleteFrom('task_label').where('task_id', '=', taskUuid).execute();
  if (found.length) {
    await ctx.db
      .insertInto('task_label')
      .values(found.map((l) => ({ task_id: taskUuid, label_id: l.id })))
      .execute();
  }
}

/** Adds and removes single labels; the task's other labels stay. */
async function changeLabels(ctx: Ctx, taskUuid: string, project: { id: string; key: string }, add: string[], remove: string[]) {
  const adding = await findLabels(ctx, project, add);
  const removing = await findLabels(ctx, project, remove);
  if (adding.length) {
    await ctx.db
      .insertInto('task_label')
      .values(adding.map((l) => ({ task_id: taskUuid, label_id: l.id })))
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
  if (removing.length) {
    await ctx.db
      .deleteFrom('task_label')
      .where('task_id', '=', taskUuid)
      .where(
        'label_id',
        'in',
        removing.map((l) => l.id),
      )
      .execute();
  }
}

type Placement = { position?: 'top' | 'bottom'; before?: string; after?: string };

/**
 * Fractional ranking (SPEC §4.2): picks a position between the neighbours,
 * renumbering the column when the gap gets too small to split.
 *
 * With no place given, a task goes to the bottom of the column, except in a
 * `done` column, where it goes to the top: what was finished last is what
 * people look for there.
 */
async function rankIn(ctx: Ctx, column: ColumnRow, moving: string | null, place: Placement, key: string): Promise<number> {
  const load = async () =>
    (
      await ctx.db
        .selectFrom('task')
        .select(['id', 'seq', 'position'])
        .where('column_id', '=', column.id)
        .where('archived_at', 'is', null)
        .orderBy('position')
        .orderBy('seq')
        .execute()
    ).filter((t) => t.id !== moving);
  let rows = await load();
  const anchorId = place.before ?? place.after;
  const compute = (): number | null => {
    if (anchorId) {
      const i = rows.findIndex((t) => t.seq === splitId(anchorId).seq);
      if (i < 0 || splitId(anchorId).key !== key) {
        throw new ToralaneError('validation_failed', `${place.before ? 'before' : 'after'}: ${anchorId} is not in ${column.name}.`);
      }
      const lo = place.before ? rows[i - 1]?.position : rows[i].position;
      const hi = place.before ? rows[i].position : rows[i + 1]?.position;
      if (lo === undefined) return hi! - 1;
      if (hi === undefined) return lo + 1;
      const mid = (lo + hi) / 2;
      return hi - lo > 1e-6 && mid > lo && mid < hi ? mid : null;
    }
    if (!rows.length) return 1;
    const where = place.position ?? (column.category === 'done' ? 'top' : 'bottom');
    return where === 'top' ? rows[0].position - 1 : rows.at(-1)!.position + 1;
  };
  let pos = compute();
  if (pos === null) {
    for (const [i, t] of rows.entries()) {
      await ctx.db
        .updateTable('task')
        .set({ position: i + 1 })
        .where('id', '=', t.id)
        .execute();
    }
    rows = await load();
    pos = compute()!;
  }
  return pos;
}

async function wipWarnings(ctx: Ctx, column: ColumnRow): Promise<string[]> {
  if (column.wip_limit === null) return [];
  const { n } = await ctx.db
    .selectFrom('task')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('column_id', '=', column.id)
    .where('archived_at', 'is', null)
    .executeTakeFirstOrThrow();
  return Number(n) > column.wip_limit ? [`WIP limit exceeded in ${column.name}: ${n} of ${column.wip_limit}.`] : [];
}

const blockedReason = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .describe('Why the task is stalled; required when the column is in the `blocked` category');
const needsReason = () =>
  new ToralaneError(
    'validation_failed',
    'blocked_reason: required when moving a task into a `blocked` column. Say why the task is stalled.',
  );

// --- Several tasks in one call --------------------------------------------------

const tasksInput = z
  .array(taskIdInput)
  .min(1)
  .describe(
    'Several task ids, in place of `task`: each is changed by the same rules as on its own, the ones that can be are, ' +
      'and the answer is `results` (one per task, with `ok`, and `error` and `message` for a task that was refused), `changed` and `failed`',
  );
const oneTask = taskIdInput.optional().describe('Task id, e.g. WEB-142. Pass this or `tasks`');

type TaskResult = { id: string; ok: true; task: TaskSummary } | { id: string; ok: false; error: string; message: string };

/** What the caller named: one task, or a list with the repeats taken out. */
function targets(input: { task?: string; tasks?: string[]; expected_version?: number }): { one: string } | { several: string[] } {
  if ((input.task === undefined) === (input.tasks === undefined)) {
    throw new ToralaneError('validation_failed', 'Pass task or tasks, not both: `task` for one task, `tasks` for several.');
  }
  if (input.task !== undefined) return { one: input.task };
  if (input.expected_version !== undefined) {
    throw new ToralaneError('validation_failed', 'expected_version: only for one task. Leave it out with `tasks`.');
  }
  return { several: [...new Set(input.tasks)] };
}

/**
 * Runs `one` for each task. A task that is refused is put back as it was and reported, and the
 * rest still go through: each has a savepoint of its own inside the operation's transaction.
 */
async function forEach(ctx: Ctx, ids: string[], one: (id: string) => Promise<TaskSummary>) {
  const results: TaskResult[] = [];
  for (const id of ids) {
    await sql`savepoint one_task`.execute(ctx.db);
    try {
      const task = await one(id);
      await sql`release savepoint one_task`.execute(ctx.db);
      results.push({ id, ok: true, task });
    } catch (e) {
      await sql`rollback to savepoint one_task`.execute(ctx.db);
      if (!(e instanceof ToralaneError)) throw e;
      results.push({ id, ok: false, error: e.code, message: e.message });
    }
  }
  const changed = results.filter((r) => r.ok).length;
  return { results, changed, failed: results.length - changed };
}

// --- Operations -----------------------------------------------------------------

const title = z.string().trim().min(1).max(200).describe('Task title, up to 200 characters');
const description = z.string().max(100_000).describe('Markdown description');
const priority = z.enum(PRIORITIES);
const labels = z.array(z.string().trim().min(1)).max(50).describe('Label names from the project');

export const createTask = defineOperation({
  name: 'create_task',
  title: 'Create task',
  description:
    'Create a task in a project. It goes to the first backlog column unless `column` (a column name or category) is given. ' +
    'Pass `idempotency_key` so a retried call does not create a duplicate.',
  access: 'write',
  hints: { readOnly: false, destructive: false, idempotent: false },
  mcp: true,
  input: z.strictObject({
    project: projectKeyInput,
    title,
    description: description.optional(),
    column: z.string().optional().describe('Column name or category; defaults to the first backlog column'),
    assignee: z.string().optional().describe('Username; must have write access to the project'),
    labels: labels.optional(),
    priority: priority.optional(),
    due_date: dateInput.optional(),
    blocked_reason: blockedReason.optional(),
    idempotency_key: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Any unique string; repeating a call with the same key returns the first result'),
  }),
  async handler(ctx, input) {
    const project = await requireProject(ctx, input.project, 'write', 'Creating tasks');
    return idempotent(ctx, 'create_task', input.idempotency_key, async () => {
      const columns = await listColumns(ctx.db, project.id);
      const column = input.column
        ? resolveColumn(columns, input.column, project.key)
        : (columns.find((c) => c.category === 'backlog') ?? columns.find((c) => c.category === 'ready'))!;
      if (column.category === 'blocked' && !input.blocked_reason) throw needsReason();
      const assigneeId = input.assignee ? await resolveAssignee(ctx, input.assignee, project) : null;
      // Bumping the counter locks the project row, so ids are gap-free per project and never reused.
      const { task_seq } = await ctx.db
        .updateTable('project')
        .set({ task_seq: sql`task_seq + 1` })
        .where('id', '=', project.id)
        .returning('task_seq')
        .executeTakeFirstOrThrow();
      const row = await ctx.db
        .insertInto('task')
        .values({
          project_id: project.id,
          seq: task_seq,
          title: input.title,
          description: input.description ?? '',
          column_id: column.id,
          position: await rankIn(ctx, column, null, {}, project.key),
          assignee_id: assigneeId,
          priority: input.priority ?? 'none',
          due_date: input.due_date ?? null,
          blocked_reason: column.category === 'blocked' ? input.blocked_reason! : null,
          created_by: ctx.caller.account.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (input.labels?.length) await setLabels(ctx, row.id, project, input.labels);
      if (input.description) await syncReferences(ctx.db, sql`t.id = ${row.id}`);
      return { task: summary(await reload(ctx, row.id)), warnings: await wipWarnings(ctx, column) };
    });
  },
});

export const getTask = defineOperation({
  name: 'get_task',
  title: 'Get task',
  description:
    'Return a full task: description, assignee, labels, blocked reason and its most recent comments. ' +
    'Each comment has the `id` that edit_comment and delete_comment take, and `edited_at` if its text was changed. ' +
    '`references` are the tasks whose ids appear in the description or comments, and `mentioned_in` the tasks whose text names this one; write an id such as WEB-142 in a description or comment to connect two tasks.',
  access: 'read',
  hints: READ,
  mcp: true,
  input: z.strictObject({ task: taskIdInput }),
  async handler(ctx, input) {
    const { task } = await requireTask(ctx, input.task, 'read', 'Viewing tasks');
    const comments = await ctx.db
      .selectFrom('comment as c')
      .innerJoin('account as a', 'a.id', 'c.author_id')
      .select(['c.id', 'a.username as author', 'c.body', 'c.created_at', 'c.edited_at'])
      .where('c.task_id', '=', task.uuid)
      .where('c.deleted_at', 'is', null)
      .orderBy('c.created_at', 'desc')
      .limit(20)
      .execute();
    return {
      ...full(task),
      // Tasks this one names in its description or comments, and tasks that name it.
      ...(await referencesOf(ctx, task)),
      comments: comments
        .reverse()
        .map((c) => ({ ...c, created_at: c.created_at.toISOString(), edited_at: c.edited_at?.toISOString() ?? null })),
    };
  },
});

const updateInput = z.strictObject({
  task: oneTask,
  tasks: tasksInput.optional(),
  title: title.optional(),
  description: description.optional(),
  assignee: z.string().nullable().optional().describe('Username, or null to unassign'),
  labels: labels.optional().describe('Label names from the project: replaces the whole set'),
  add_labels: labels.optional().describe('Labels to add; the others stay'),
  remove_labels: labels.optional().describe('Labels to take off; the others stay'),
  priority: priority.optional(),
  due_date: dateInput.nullable().optional(),
  expected_version: z.number().int().optional().describe('Reject with `conflict` unless the task is at this version. One task only'),
});

async function updateOne(ctx: Ctx, id: string, input: z.output<typeof updateInput>): Promise<TaskSummary> {
  const { task } = await requireTask(ctx, id, 'write', 'Editing tasks');
  assertEditable(task, input.expected_version);
  const project = { id: task.project_id, key: task.project };
  const assigneeId =
    input.assignee === undefined ? undefined : input.assignee === null ? null : await resolveAssignee(ctx, input.assignee, project);
  if (input.labels) await setLabels(ctx, task.uuid, project, input.labels);
  if (input.add_labels || input.remove_labels) {
    await changeLabels(ctx, task.uuid, project, input.add_labels ?? [], input.remove_labels ?? []);
  }
  await ctx.db
    .updateTable('task')
    .set({
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(assigneeId === undefined ? {} : { assignee_id: assigneeId }),
      ...(input.priority === undefined ? {} : { priority: input.priority }),
      ...(input.due_date === undefined ? {} : { due_date: input.due_date }),
      version: sql`version + 1`,
      updated_at: sql`clock_timestamp()`,
    })
    .where('id', '=', task.uuid)
    .execute();
  if (input.description !== undefined) await syncReferences(ctx.db, sql`t.id = ${task.uuid}`);
  return summary(await reload(ctx, task.uuid));
}

export const updateTask = defineOperation({
  name: 'update_task',
  title: 'Update task',
  description:
    'Patch a task: title, description, assignee, labels, priority or due date. ' +
    'Only the fields you pass change; pass null to clear assignee or due_date. `labels` replaces the whole set; ' +
    '`add_labels` and `remove_labels` change single labels and leave the rest. Use move_task to change column. ' +
    'To give several tasks the same patch in one call, pass `tasks` in place of `task`.',
  access: 'write',
  hints: { readOnly: false, destructive: false, idempotent: true },
  mcp: true,
  input: updateInput,
  async handler(ctx, input) {
    if (input.labels && (input.add_labels || input.remove_labels)) {
      throw new ToralaneError(
        'validation_failed',
        'labels: replaces the whole set, so it cannot be combined with add_labels or remove_labels.',
      );
    }
    const target = targets(input);
    if ('one' in target) return { task: await updateOne(ctx, target.one, input), warnings: [] as string[] };
    return { ...(await forEach(ctx, target.several, (id) => updateOne(ctx, id, input))), warnings: [] as string[] };
  },
});

const moveInput = z.strictObject({
  task: oneTask,
  tasks: tasksInput.optional(),
  column: z.string().min(1).describe('Column name or category'),
  position: z.enum(['top', 'bottom']).optional(),
  before: taskIdInput.optional().describe('Place directly above this task'),
  after: taskIdInput.optional().describe('Place directly below this task'),
  blocked_reason: blockedReason.optional(),
  expected_version: z.number().int().optional().describe('Reject with `conflict` unless the task is at this version. One task only'),
});

/** `follow` is the task moved just before this one in the same call: this one goes directly below it. */
async function moveOne(ctx: Ctx, id: string, input: z.output<typeof moveInput>, follow?: (column: ColumnRow) => string | undefined) {
  const { task } = await requireTask(ctx, id, 'write', 'Moving tasks');
  assertEditable(task, input.expected_version);
  const columns = await listColumns(ctx.db, task.project_id);
  const column = resolveColumn(columns, input.column, task.project);
  const entering = column.id !== task.column_id;
  const placed = Boolean(input.position || input.before || input.after);
  if (column.category === 'blocked' && entering && !input.blocked_reason) throw needsReason();
  if (!entering && !placed && !input.blocked_reason) {
    return { task: summary(task), column, entered: false, placed: false }; // already there
  }
  const previous = follow?.(column);
  const place = previous ? { after: previous } : { position: input.position, before: input.before, after: input.after };
  const position = entering || placed ? await rankIn(ctx, column, task.uuid, place, task.project) : task.position;
  await ctx.db
    .updateTable('task')
    .set({
      column_id: column.id,
      position,
      blocked_reason: column.category === 'blocked' ? (input.blocked_reason ?? task.blocked_reason) : null,
      version: sql`version + 1`,
      updated_at: sql`clock_timestamp()`,
    })
    .where('id', '=', task.uuid)
    .execute();
  return { task: summary(await reload(ctx, task.uuid)), column, entered: entering, placed: entering || placed };
}

export const moveTask = defineOperation({
  name: 'move_task',
  title: 'Move task',
  description:
    'Move a task to a column, given by name or by category (backlog, ready, active, blocked, review, done, cancelled), ' +
    'and optionally place it: `position` top or bottom (default bottom; top in a done column, so the most recently finished task is first), or `before`/`after` another task in that column. ' +
    'Submitting for review, approving and sending back are all moves: to a review, done or active column. ' +
    'To move several tasks in one call, pass `tasks` in place of `task`: they land together at that place, in the order given.',
  access: 'write',
  hints: { readOnly: false, destructive: false, idempotent: true },
  mcp: true,
  input: moveInput,
  async handler(ctx, input) {
    const target = targets(input);
    if ('one' in target) {
      const moved = await moveOne(ctx, target.one, input);
      return { task: moved.task, warnings: moved.entered ? await wipWarnings(ctx, moved.column) : [] };
    }
    // The first task takes the place asked for and each one after it goes below the last, so the
    // tasks stay together and in order wherever they land.
    const last = new Map<string, string>();
    const entered = new Map<string, ColumnRow>();
    const out = await forEach(ctx, target.several, async (id) => {
      const moved = await moveOne(ctx, id, input, (column) => last.get(column.id));
      if (moved.placed) last.set(moved.column.id, moved.task.id);
      if (moved.entered) entered.set(moved.column.id, moved.column);
      return moved.task;
    });
    const warnings: string[] = [];
    for (const column of entered.values()) warnings.push(...(await wipWarnings(ctx, column)));
    return { ...out, warnings };
  },
});

async function archiveOne(ctx: Ctx, id: string): Promise<TaskSummary> {
  const { task } = await requireTask(ctx, id, 'write', 'Archiving tasks');
  if (!task.archived_at) {
    await ctx.db
      .updateTable('task')
      .set({ archived_at: new Date(), version: sql`version + 1`, updated_at: sql`clock_timestamp()` })
      .where('id', '=', task.uuid)
      .execute();
  }
  return summary(await reload(ctx, task.uuid));
}

export const archiveTask = defineOperation({
  name: 'archive_task',
  title: 'Archive task',
  description:
    'Archive a task. It leaves the board and search but is not deleted: a manager or admin can restore it. ' +
    'To archive several tasks in one call, pass `tasks` in place of `task`.',
  access: 'write',
  hints: { readOnly: false, destructive: true, idempotent: true },
  mcp: true,
  input: z.strictObject({ task: oneTask, tasks: tasksInput.optional() }),
  async handler(ctx, input) {
    const target = targets(input);
    if ('one' in target) return { task: await archiveOne(ctx, target.one), warnings: [] as string[] };
    return { ...(await forEach(ctx, target.several, (id) => archiveOne(ctx, id))), warnings: [] as string[] };
  },
});

export const restoreTask = defineOperation({
  name: 'restore_task',
  title: 'Restore task',
  description:
    'Restore an archived task (managers and admins). It returns to the bottom of the column it was archived from (the top, if that is a done column). ' +
    'Find archived tasks with search_tasks and `include_archived`.',
  access: 'manager',
  hints: { readOnly: false, destructive: false, idempotent: true },
  mcp: true,
  input: z.strictObject({ task: taskIdInput }),
  async handler(ctx, input) {
    const { task } = await requireTask(ctx, input.task, 'manage', 'Restoring archived tasks');
    if (!task.archived_at) return { task: summary(task), warnings: [] as string[] };
    const column = (await listColumns(ctx.db, task.project_id)).find((c) => c.id === task.column_id)!;
    const position = await rankIn(ctx, column, task.uuid, {}, task.project);
    await ctx.db
      .updateTable('task')
      .set({ archived_at: null, position, version: sql`version + 1`, updated_at: sql`clock_timestamp()` })
      .where('id', '=', task.uuid)
      .execute();
    return { task: summary(await reload(ctx, task.uuid)), warnings: await wipWarnings(ctx, column) };
  },
});

export const addComment = defineOperation({
  name: 'add_comment',
  title: 'Add comment',
  description: 'Add a Markdown comment to a task. Pass `idempotency_key` so a retried call does not post twice.',
  access: 'write',
  hints: { readOnly: false, destructive: false, idempotent: false },
  mcp: true,
  input: z.strictObject({
    task: taskIdInput,
    body: z.string().trim().min(1).max(50_000).describe('Markdown comment text'),
    idempotency_key: z.string().min(1).max(200).optional(),
  }),
  async handler(ctx, input) {
    const { task } = await requireTask(ctx, input.task, 'write', 'Commenting');
    return idempotent(ctx, 'add_comment', input.idempotency_key, async () => {
      const row = await ctx.db
        .insertInto('comment')
        .values({ task_id: task.uuid, author_id: ctx.caller.account.id, body: input.body })
        .returning(['id', 'created_at'])
        .executeTakeFirstOrThrow();
      await touchTask(ctx, task);
      return {
        comment: {
          id: row.id,
          author: ctx.caller.account.username,
          body: input.body,
          created_at: row.created_at.toISOString(),
          edited_at: null as string | null,
        },
        task: summary(task),
      };
    });
  },
});

const commentIdInput = z.uuid().describe('Comment id, from get_task or add_comment');

/** The comment and its task, locked for a write. Hidden comments are "not found", like hidden tasks. */
async function requireComment(ctx: Ctx, id: string) {
  const comment = await ctx.db
    .selectFrom('comment as c')
    .innerJoin('account as a', 'a.id', 'c.author_id')
    .select(['c.id', 'c.task_id', 'c.author_id', 'a.username as author', 'c.body', 'c.created_at', 'c.edited_at'])
    .where('c.id', '=', id)
    .where('c.deleted_at', 'is', null)
    .forUpdate('c')
    .executeTakeFirst();
  const [task] = comment ? await selectTasks(ctx.db, sql`t.id = ${comment.task_id} and p.archived_at is null`, sql`for update of t`) : [];
  const access = task ? await projectAccess(ctx.db, ctx.caller.account, task.project_id) : 'none';
  if (!comment || !task || access === 'none') {
    throw new ToralaneError('not_found', 'Comment not found. Call get_task to see the comments of a task and their ids.');
  }
  return { comment, task, access, mine: comment.author_id === ctx.caller.account.id };
}

/** After a comment is added, edited or deleted: the task counts as updated, and may name other tasks now. */
async function touchTask(ctx: Ctx, task: TaskRow) {
  await ctx.db
    .updateTable('task')
    .set({ updated_at: sql`clock_timestamp()` })
    .where('id', '=', task.uuid)
    .execute();
  await syncReferences(ctx.db, sql`t.id = ${task.uuid}`);
}

export const editComment = defineOperation({
  name: 'edit_comment',
  title: 'Edit comment',
  description:
    'Replace the text of a comment you wrote. Only the author can edit a comment. The comment keeps its place and is marked as edited (`edited_at`); the earlier text is not kept.',
  access: 'write',
  hints: { readOnly: false, destructive: true, idempotent: true },
  mcp: true,
  input: z.strictObject({
    comment: commentIdInput,
    body: z.string().trim().min(1).max(50_000).describe('The new Markdown text; it replaces the old text'),
  }),
  async handler(ctx, input) {
    const { comment, task, access, mine } = await requireComment(ctx, input.comment);
    assertAccess(ctx, access, 'write', task.project, 'Editing comments');
    if (!mine) {
      throw new ToralaneError(
        'permission_denied',
        `Only its author, ${comment.author}, can edit this comment. Add a comment of your own instead.`,
      );
    }
    let editedAt = comment.edited_at;
    if (input.body !== comment.body) {
      const row = await ctx.db
        .updateTable('comment')
        .set({ body: input.body, edited_at: sql`clock_timestamp()` })
        .where('id', '=', comment.id)
        .returning('edited_at')
        .executeTakeFirstOrThrow();
      editedAt = row.edited_at;
      await touchTask(ctx, task);
    }
    return {
      comment: {
        id: comment.id,
        author: comment.author,
        body: input.body,
        created_at: comment.created_at.toISOString(),
        edited_at: editedAt?.toISOString() ?? null,
      },
      task: summary(task),
    };
  },
});

export const deleteComment = defineOperation({
  name: 'delete_comment',
  title: 'Delete comment',
  description:
    'Delete a comment. You can delete a comment you wrote; managers and admins can delete any comment. It is no longer shown anywhere and nothing is left in its place; it cannot be restored through the API.',
  access: 'write',
  hints: { readOnly: false, destructive: true, idempotent: false },
  mcp: true,
  input: z.strictObject({ comment: commentIdInput }),
  async handler(ctx, input) {
    const { comment, task, access, mine } = await requireComment(ctx, input.comment);
    assertAccess(ctx, access, 'write', task.project, 'Deleting comments');
    if (!mine && roleAccess(ctx.caller.account.role) === 'none') {
      throw new ToralaneError('permission_denied', `Only its author, ${comment.author}, or a manager or admin can delete this comment.`);
    }
    // Hidden, not removed: nothing is hard-deleted by a normal write.
    await ctx.db
      .updateTable('comment')
      .set({ deleted_at: sql`clock_timestamp()` })
      .where('id', '=', comment.id)
      .execute();
    await touchTask(ctx, task);
    return { deleted: comment.id, task: summary(task) };
  },
});

const isSearchCursor = (v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'string');

export const searchTasks = defineOperation({
  name: 'search_tasks',
  title: 'Search tasks',
  description:
    'Find tasks across the projects you can access, most recently updated first. All filters are optional and combine with AND. ' +
    'Results are summaries unless `detail` is "full". `total` is how many tasks match in all and `pages` how many pages that makes. ' +
    'To read everything, follow `next_cursor`; to jump, pass `page` (1 is the first) instead of a cursor.',
  access: 'read',
  hints: READ,
  mcp: true,
  input: z.strictObject({
    project: projectKeyInput.optional(),
    column: z.string().optional().describe('Column name'),
    category: z.enum(CATEGORIES).optional().describe('Column category, e.g. "review" to find tasks awaiting review'),
    assignee: z.string().optional().describe('Username, "me", or "none" for unassigned'),
    label: z.string().optional(),
    priority: priority.optional(),
    text: z.string().trim().min(1).max(200).optional().describe('Words to find in the title or description'),
    updated_since: z.iso.datetime({ offset: true }).optional().describe('ISO 8601 timestamp'),
    include_archived: z.boolean().default(false),
    detail: z.enum(['summary', 'full']).default('summary'),
    ...pageInput,
    page: z.number().int().min(1).max(1_000_000).optional().describe('Page number, from 1, instead of a cursor'),
  }),
  async handler(ctx, input) {
    if (input.page !== undefined && input.cursor) {
      throw new ToralaneError('validation_failed', 'Pass page or cursor, not both: a cursor already says where to continue.');
    }
    const { account } = ctx.caller;
    const where: RawBuilder<unknown>[] = [sql`p.archived_at is null`];
    if (input.project) {
      const project = await requireProject(ctx, input.project, 'read', 'Searching this project');
      where.push(sql`t.project_id = ${project.id}`);
    } else if (roleAccess(account.role) === 'none') {
      where.push(sql`t.project_id in (select project_id from project_grant where account_id = ${account.id})`);
    }
    if (!input.include_archived) where.push(sql`t.archived_at is null`);
    if (input.column) where.push(sql`c.name = ${input.column}`);
    if (input.category) where.push(sql`c.category = ${input.category}`);
    if (input.assignee === 'none') where.push(sql`t.assignee_id is null`);
    else if (input.assignee) where.push(sql`a.username = ${input.assignee === 'me' ? account.username : input.assignee}`);
    if (input.label) {
      where.push(
        sql`exists (select 1 from task_label tl join label l on l.id = tl.label_id where tl.task_id = t.id and l.name = ${input.label})`,
      );
    }
    if (input.priority) where.push(sql`t.priority = ${input.priority}`);
    if (input.text) {
      const like = `%${input.text.replace(/[\\%_]/g, '\\$&')}%`;
      where.push(sql`(t.search @@ websearch_to_tsquery('simple', ${input.text}) or t.title ilike ${like} or t.description ilike ${like})`);
    }
    if (input.updated_since) where.push(sql`t.updated_at >= ${input.updated_since}::timestamptz`);
    // Everything that matches, wherever the page starts.
    const matching = sql.join(where, sql` and `);
    const counted = await sql<{ total: string }>`select count(*) as total from (${TASK_SELECT} where ${matching}) as matches`.execute(
      ctx.db,
    );
    const total = Number(counted.rows[0].total);
    if (input.cursor) {
      const [at, id] = decodeCursor(input.cursor, isSearchCursor);
      where.push(sql`(t.updated_at, t.id) < (${at}::timestamptz, ${id}::uuid)`);
    }
    // A cursor continues from a task, so it holds its place while tasks change; a page number counts from the top.
    const page = input.cursor ? null : (input.page ?? 1);
    const rows = await selectTasks(
      ctx.db,
      sql.join(where, sql` and `),
      sql`order by t.updated_at desc, t.id desc limit ${input.limit + 1} offset ${page ? (page - 1) * input.limit : 0}`,
    );
    const shown = rows.slice(0, input.limit);
    const last = shown.at(-1);
    return {
      tasks: shown.map((t) => (input.detail === 'full' ? full(t) : summary(t))),
      total,
      page,
      pages: Math.ceil(total / input.limit),
      next_cursor: rows.length > input.limit && last ? encodeCursor([last.updated_cursor, last.uuid]) : null,
    };
  },
});

/** The whole board in one read, for the web UI. Agents get the same data from get_project + search_tasks. */
export const getBoard = defineOperation({
  name: 'get_board',
  title: 'Get board',
  description: 'Return a project with every column and its tasks in board order.',
  access: 'read',
  hints: READ,
  mcp: false,
  input: z.strictObject({ project: projectKeyInput }),
  async handler(ctx, input) {
    const project: ProjectRow = await requireProject(ctx, input.project, 'read', 'Viewing this board');
    const detail = await projectDetail(ctx, project);
    const columns = await listColumns(ctx.db, project.id);
    const tasks = await selectTasks(ctx.db, sql`t.project_id = ${project.id} and t.archived_at is null`, sql`order by t.position, t.seq`);
    return {
      project: detail,
      columns: columns.map((c) => ({
        name: c.name,
        category: c.category as Category,
        wip_limit: c.wip_limit,
        tasks: tasks.filter((t) => t.column_id === c.id).map(summary),
      })),
    };
  },
});
