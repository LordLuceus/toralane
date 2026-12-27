import { beforeEach, describe, expect, it } from 'vitest';

import * as doneNewestFirst from './db/migrations/002_done_newest_first';
import { expectError, makeWorld, type World } from '../../test/harness';

let w: World;
beforeEach(async () => {
  w = await makeWorld();
});

const create = (input: Record<string, unknown> = {}) => w.run(w.writer, 'create_task', { project: 'WEB', title: 'A task', ...input });
const board = async () => {
  const b = await w.run(w.reader, 'get_board', { project: 'WEB' });
  return Object.fromEntries(b.columns.map((c: any) => [c.name, c.tasks.map((t: any) => t.id)]));
};
const column = async (name: string) => (await board())[name];

describe('create_task', () => {
  it('returns a compact summary with a human-readable id', async () => {
    const { task, warnings } = await create({ title: 'Ship it' });
    expect(task).toEqual({
      id: 'WEB-1',
      title: 'Ship it',
      column: 'Backlog',
      category: 'backlog',
      assignee: null,
      priority: 'none',
      labels: [],
      due_date: null,
      blocked_reason: null,
      version: 1,
    });
    expect(warnings).toEqual([]);
  });

  it('defaults to the first backlog column, or the first ready column without one', async () => {
    await w.run(w.manager, 'manage_project', { action: 'remove_column', project: 'WEB', column: 'Backlog' });
    expect((await create()).task.column).toBe('Todo');
  });

  it('ids are sequential and never reused, even after archiving', async () => {
    await create();
    await create();
    await w.run(w.writer, 'archive_task', { task: 'WEB-2' });
    expect((await create()).task.id).toBe('WEB-3');
  });

  it('concurrent creates get distinct ids', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => create()));
    expect(new Set(results.map((r) => r.task.id)).size).toBe(8);
  });

  it('accepts every optional field', async () => {
    await w.run(w.manager, 'manage_project', { action: 'add_label', project: 'WEB', name: 'bug', colour: 'red' });
    const { task } = await create({
      description: '# Hello',
      column: 'Todo',
      assignee: 'wes',
      labels: ['bug'],
      priority: 'high',
      due_date: '2027-01-31',
    });
    expect(task).toMatchObject({
      column: 'Todo',
      category: 'ready',
      assignee: 'wes',
      labels: ['bug'],
      priority: 'high',
      due_date: '2027-01-31',
    });
    expect((await w.run(w.reader, 'get_task', { task: task.id })).description).toBe('# Hello');
  });

  it('validates input', async () => {
    await expectError(create({ title: '' }), 'validation_failed');
    await expectError(create({ title: 'x'.repeat(201) }), 'validation_failed');
    await expectError(create({ priority: 'asap' }), 'validation_failed');
    await expectError(create({ due_date: 'tomorrow' }), 'validation_failed');
    await expectError(create({ labels: ['nope'] }), 'validation_failed', /label/i);
    await expectError(create({ column: 'Nope' }), 'validation_failed', /column/i);
  });

  it('the assignee must have write access to the project', async () => {
    await expectError(create({ assignee: 'rita' }), 'validation_failed', /write access/);
    await expectError(create({ assignee: 'otto' }), 'validation_failed', /write access/);
    await expectError(create({ assignee: 'ghost' }), 'validation_failed');
    expect((await create({ assignee: 'maya' })).task.assignee).toBe('maya'); // by role
  });

  it('is safe to retry with an idempotency key', async () => {
    const a = await create({ title: 'Once', idempotency_key: 'k1' });
    const b = await create({ title: 'Once', idempotency_key: 'k1' });
    expect(b).toEqual(a);
    expect((await w.run(w.reader, 'search_tasks', { project: 'WEB' })).tasks).toHaveLength(1);
    // Keys are scoped to the account.
    const c = await w.run(w.manager, 'create_task', { project: 'WEB', title: 'Once', idempotency_key: 'k1' });
    expect(c.task.id).toBe('WEB-2');
  });

  it('creating into a blocked column needs a reason', async () => {
    await expectError(create({ column: 'Blocked' }), 'validation_failed', /blocked_reason/);
    await create({ column: 'Blocked', blocked_reason: 'Waiting on legal' });
    expect((await w.run(w.reader, 'get_task', { task: 'WEB-1' })).blocked_reason).toBe('Waiting on legal');
  });
});

describe('get_task', () => {
  it('returns the full task with recent comments', async () => {
    await create({ description: 'Body' });
    await w.run(w.writer, 'add_comment', { task: 'WEB-1', body: 'First!' });
    const t = await w.run(w.reader, 'get_task', { task: 'WEB-1' });
    expect(t).toMatchObject({
      id: 'WEB-1',
      project: 'WEB',
      description: 'Body',
      created_by: 'wes',
      archived: false,
      comments: [{ author: 'wes', body: 'First!' }],
    });
    expect(t.created_at).toBeTruthy();
  });

  it('accepts ids case-insensitively and rejects malformed or missing ones', async () => {
    await create();
    expect((await w.run(w.reader, 'get_task', { task: 'web-1' })).id).toBe('WEB-1');
    await expectError(w.run(w.reader, 'get_task', { task: 'WEB-99' }), 'not_found');
    await expectError(w.run(w.reader, 'get_task', { task: 'garbage' }), 'validation_failed');
  });
});

describe('update_task', () => {
  it('patches fields and bumps the version', async () => {
    await create();
    const { task } = await w.run(w.writer, 'update_task', {
      task: 'WEB-1',
      title: 'Renamed',
      priority: 'urgent',
      assignee: 'wes',
      due_date: '2027-02-01',
    });
    expect(task).toMatchObject({ title: 'Renamed', priority: 'urgent', assignee: 'wes', due_date: '2027-02-01', version: 2 });
    const cleared = await w.run(w.writer, 'update_task', { task: 'WEB-1', assignee: null, due_date: null });
    expect(cleared.task).toMatchObject({ assignee: null, due_date: null, version: 3 });
  });

  it('replaces the label set', async () => {
    for (const name of ['a', 'b', 'c']) {
      await w.run(w.manager, 'manage_project', { action: 'add_label', project: 'WEB', name, colour: 'blue' });
    }
    await create({ labels: ['a', 'b'] });
    const { task } = await w.run(w.writer, 'update_task', { task: 'WEB-1', labels: ['b', 'c'] });
    expect(task.labels).toEqual(['b', 'c']);
  });

  it('a stale expected_version is a conflict carrying the current state', async () => {
    await create();
    await w.run(w.writer, 'update_task', { task: 'WEB-1', title: 'Second', expected_version: 1 });
    const err = await expectError(
      w.run(w.manager, 'update_task', { task: 'WEB-1', title: 'Stale', expected_version: 1 }),
      'conflict',
      /version 2/,
    );
    expect(err.current).toMatchObject({ id: 'WEB-1', title: 'Second', version: 2 });
  });

  it('archived tasks cannot be edited', async () => {
    await create();
    await w.run(w.writer, 'archive_task', { task: 'WEB-1' });
    await expectError(w.run(w.writer, 'update_task', { task: 'WEB-1', title: 'x' }), 'validation_failed', /archived/);
  });
});

describe('move_task', () => {
  it('moves by column name or by category', async () => {
    await create();
    expect((await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'In Progress' })).task).toMatchObject({
      column: 'In Progress',
      category: 'active',
      version: 2,
    });
    expect((await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'review' })).task).toMatchObject({
      column: 'Ready for Review',
      category: 'review',
    });
    expect((await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'done' })).task).toMatchObject({
      column: 'Done',
      category: 'done',
    });
    await expectError(w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'cancelled' }), 'validation_failed', /column/i);
  });

  it('new and moved tasks land at the bottom by default', async () => {
    await create();
    await create();
    await create();
    expect(await column('Backlog')).toEqual(['WEB-1', 'WEB-2', 'WEB-3']);
    await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'Todo' });
    await w.run(w.writer, 'move_task', { task: 'WEB-3', column: 'Todo' });
    expect(await board()).toMatchObject({ Backlog: ['WEB-2'], Todo: ['WEB-1', 'WEB-3'] });
  });

  it('positions with top, before and after', async () => {
    for (let i = 0; i < 4; i++) await create();
    await w.run(w.writer, 'move_task', { task: 'WEB-4', column: 'Backlog', position: 'top' });
    expect(await column('Backlog')).toEqual(['WEB-4', 'WEB-1', 'WEB-2', 'WEB-3']);
    await w.run(w.writer, 'move_task', { task: 'WEB-3', column: 'Backlog', before: 'WEB-1' });
    expect(await column('Backlog')).toEqual(['WEB-4', 'WEB-3', 'WEB-1', 'WEB-2']);
    await w.run(w.writer, 'move_task', { task: 'WEB-4', column: 'Backlog', after: 'WEB-1' });
    expect(await column('Backlog')).toEqual(['WEB-3', 'WEB-1', 'WEB-4', 'WEB-2']);
    await expectError(
      w.run(w.writer, 'move_task', { task: 'WEB-4', column: 'Todo', before: 'WEB-1' }),
      'validation_failed',
      /WEB-1 is not in Todo/,
    );
  });

  it('ordering survives many inserts at the same spot', async () => {
    await create();
    await create();
    for (let i = 0; i < 80; i++) {
      await w.run(w.writer, 'move_task', { task: i % 2 ? 'WEB-1' : 'WEB-2', column: 'Backlog', position: 'top' });
    }
    await create();
    await w.run(w.writer, 'move_task', { task: 'WEB-3', column: 'Backlog', after: 'WEB-1' });
    expect(await column('Backlog')).toEqual(['WEB-1', 'WEB-3', 'WEB-2']);
  });

  it('a blocked column requires a reason, cleared on leaving', async () => {
    await create();
    await expectError(w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'Blocked' }), 'validation_failed', /blocked_reason/);
    await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'Blocked', blocked_reason: 'API down' });
    expect((await w.run(w.reader, 'get_task', { task: 'WEB-1' })).blocked_reason).toBe('API down');
    // Summaries carry the reason too, so a board or search result shows why without opening the task.
    const onBoard = (await w.run(w.reader, 'get_board', { project: 'WEB' })).columns.find((c: any) => c.name === 'Blocked').tasks[0];
    expect(onBoard.blocked_reason).toBe('API down');
    const found = (await w.run(w.reader, 'search_tasks', { category: 'blocked' })).tasks[0];
    expect(found.blocked_reason).toBe('API down');
    await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'In Progress' });
    expect((await w.run(w.reader, 'get_task', { task: 'WEB-1' })).blocked_reason).toBeNull();
  });

  it('WIP limits are soft: exceeding one succeeds with a warning', async () => {
    await w.run(w.manager, 'manage_project', { action: 'update_column', project: 'WEB', column: 'In Progress', wip_limit: 1 });
    await create();
    await create();
    expect((await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'In Progress' })).warnings).toEqual([]);
    const second = await w.run(w.writer, 'move_task', { task: 'WEB-2', column: 'In Progress' });
    expect(second.task.column).toBe('In Progress');
    expect(second.warnings).toEqual([expect.stringMatching(/WIP limit.*In Progress.*2 of 1/)]);
    // Reordering inside the column does not warn again.
    expect((await w.run(w.writer, 'move_task', { task: 'WEB-2', column: 'In Progress', position: 'top' })).warnings).toEqual([]);
  });

  it('honours expected_version', async () => {
    await create();
    await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'Todo' });
    const err = await expectError(w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'Done', expected_version: 1 }), 'conflict');
    expect(err.current).toMatchObject({ column: 'Todo', version: 2 });
  });
});

describe('archive_task', () => {
  it('soft-deletes: hidden from the board and search, still readable', async () => {
    await create();
    const res = await w.run(w.writer, 'archive_task', { task: 'WEB-1' });
    expect(res.task.id).toBe('WEB-1');
    expect((await w.run(w.reader, 'search_tasks', { project: 'WEB' })).tasks).toEqual([]);
    expect((await board()).Backlog).toEqual([]);
    expect((await w.run(w.reader, 'get_task', { task: 'WEB-1' })).archived).toBe(true);
    expect((await w.run(w.reader, 'search_tasks', { project: 'WEB', include_archived: true })).tasks).toHaveLength(1);
    expect(await w.db.selectFrom('task').select('id').execute()).toHaveLength(1);
  });
});

describe('done columns show the most recent first', () => {
  it('a task moved or created into a done column lands at the top', async () => {
    await create({ column: 'Todo' });
    await create({ column: 'Todo' });
    await create({ column: 'Todo' });
    await w.run(w.writer, 'move_task', { task: 'WEB-2', column: 'Done' });
    await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'done' });
    expect(await column('Done')).toEqual(['WEB-1', 'WEB-2']);
    await create({ column: 'Done' });
    expect(await column('Done')).toEqual(['WEB-4', 'WEB-1', 'WEB-2']);
    // Every other column still adds at the bottom.
    await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'Todo' });
    expect(await column('Todo')).toEqual(['WEB-3', 'WEB-1']);
  });

  it('a place that is asked for still wins', async () => {
    await create({ column: 'Done' });
    await create({ column: 'Done' });
    await create({ column: 'Todo' });
    await create({ column: 'Todo' });
    expect(await column('Done')).toEqual(['WEB-2', 'WEB-1']);
    await w.run(w.writer, 'move_task', { task: 'WEB-3', column: 'Done', position: 'bottom' });
    await w.run(w.writer, 'move_task', { task: 'WEB-4', column: 'Done', after: 'WEB-2' });
    expect(await column('Done')).toEqual(['WEB-2', 'WEB-4', 'WEB-1', 'WEB-3']);
  });

  it('a task restored into a done column goes to the top too', async () => {
    await create({ column: 'Done' });
    await create({ column: 'Done' });
    await w.run(w.writer, 'archive_task', { task: 'WEB-1' });
    await w.run(w.manager, 'restore_task', { task: 'WEB-1' });
    expect(await column('Done')).toEqual(['WEB-1', 'WEB-2']);
  });

  it('the migration turns the old order of done columns round and leaves the others alone', async () => {
    for (let i = 0; i < 3; i++) await create({ column: 'Todo' });
    for (let i = 0; i < 3; i++) await create({ column: 'Done' });
    // As it was before the change: oldest first.
    await w.run(w.writer, 'move_task', { task: 'WEB-4', column: 'Done', position: 'top' });
    await w.run(w.writer, 'move_task', { task: 'WEB-6', column: 'Done', position: 'bottom' });
    expect(await column('Done')).toEqual(['WEB-4', 'WEB-5', 'WEB-6']);
    await w.run(w.writer, 'archive_task', { task: 'WEB-5' });

    await doneNewestFirst.up(w.db as never);
    expect(await column('Done')).toEqual(['WEB-6', 'WEB-4']);
    expect(await column('Todo')).toEqual(['WEB-1', 'WEB-2', 'WEB-3']);
    // Archived tasks keep their place among the others.
    await w.db.updateTable('task').set({ archived_at: null }).where('seq', '=', 5).execute();
    expect(await column('Done')).toEqual(['WEB-6', 'WEB-5', 'WEB-4']);
    // New arrivals go above them all.
    await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'Done' });
    expect(await column('Done')).toEqual(['WEB-1', 'WEB-6', 'WEB-5', 'WEB-4']);
  });
});

describe('restore_task', () => {
  it('puts an archived task back at the bottom of its column, editable again', async () => {
    await create({ title: 'One', column: 'Todo' });
    await create({ title: 'Two', column: 'Todo' });
    await w.run(w.writer, 'archive_task', { task: 'WEB-1' });
    const before = (await w.run(w.reader, 'get_task', { task: 'WEB-1' })).version;

    const res = await w.run(w.manager, 'restore_task', { task: 'WEB-1' });
    expect(res.task).toMatchObject({ id: 'WEB-1', column: 'Todo', version: before + 1 });
    expect(res.warnings).toEqual([]);
    expect((await w.run(w.reader, 'get_task', { task: 'WEB-1' })).archived).toBe(false);
    expect(await column('Todo')).toEqual(['WEB-2', 'WEB-1']);
    await w.run(w.writer, 'update_task', { task: 'WEB-1', title: 'Edited' });
  });

  it('is a no-op on a task that is not archived', async () => {
    await create();
    const res = await w.run(w.manager, 'restore_task', { task: 'WEB-1' });
    expect(res.task.version).toBe(1);
  });

  it('warns when the restore takes the column over its WIP limit', async () => {
    await w.run(w.manager, 'manage_project', { action: 'update_column', project: 'WEB', column: 'In Progress', wip_limit: 1 });
    await create({ column: 'In Progress' });
    await w.run(w.writer, 'archive_task', { task: 'WEB-1' });
    await create({ column: 'In Progress' });
    const res = await w.run(w.manager, 'restore_task', { task: 'WEB-1' });
    expect(res.warnings).toEqual([expect.stringMatching(/WIP limit exceeded in In Progress: 2 of 1/)]);
  });

  it('needs the manager or admin role, and says so', async () => {
    await create();
    await w.run(w.writer, 'archive_task', { task: 'WEB-1' });
    await expectError(w.run(w.writer, 'restore_task', { task: 'WEB-1' }), 'permission_denied', /manager or admin/);
  });
});

describe('add_comment', () => {
  it('adds a Markdown comment and supports idempotent retries', async () => {
    await create();
    const a = await w.run(w.writer, 'add_comment', { task: 'WEB-1', body: 'Looks **good**', idempotency_key: 'c1' });
    const b = await w.run(w.writer, 'add_comment', { task: 'WEB-1', body: 'Looks **good**', idempotency_key: 'c1' });
    expect(a.comment).toMatchObject({ author: 'wes', body: 'Looks **good**' });
    expect(b).toEqual(a);
    expect((await w.run(w.reader, 'get_task', { task: 'WEB-1' })).comments).toHaveLength(1);
    await expectError(w.run(w.writer, 'add_comment', { task: 'WEB-1', body: '   ' }), 'validation_failed');
  });
});

describe('editing and deleting comments', () => {
  const comment = async (who: World['writer'], body: string) =>
    (await w.run(who, 'add_comment', { task: 'WEB-1', body })).comment.id as string;
  const comments = async () => (await w.run(w.reader, 'get_task', { task: 'WEB-1' })).comments;
  beforeEach(async () => {
    await create();
  });

  it('a new comment has not been edited', async () => {
    const added = await w.run(w.writer, 'add_comment', { task: 'WEB-1', body: 'First' });
    expect(added.comment.edited_at).toBeNull();
    expect((await comments())[0].edited_at).toBeNull();
  });

  it('the author edits their comment, which marks it as edited and keeps its place', async () => {
    const first = await comment(w.writer, 'Frist');
    await comment(w.manager, 'Second');
    const before = await w.run(w.reader, 'get_task', { task: 'WEB-1' });

    const res = await w.run(w.writer, 'edit_comment', { comment: first, body: '  First  ' });
    expect(res.comment).toMatchObject({ id: first, author: 'wes', body: 'First', created_at: before.comments[0].created_at });
    expect(res.task.id).toBe('WEB-1');
    const after = await w.run(w.reader, 'get_task', { task: 'WEB-1' });
    expect(after.comments.map((c: any) => c.body)).toEqual(['First', 'Second']);
    expect(after.comments[0].edited_at).toEqual(res.comment.edited_at);
    expect(Date.parse(after.comments[0].edited_at)).toBeGreaterThan(Date.parse(after.comments[0].created_at));
    expect(after.comments[1].edited_at).toBeNull();
    // Like a new comment, an edit counts as activity on the task but is not a new version of it.
    expect(after.version).toBe(before.version);
    expect(Date.parse(after.updated_at)).toBeGreaterThan(Date.parse(before.updated_at));
  });

  it('saving a comment without changing it does not mark it as edited', async () => {
    const id = await comment(w.writer, 'Same');
    const res = await w.run(w.writer, 'edit_comment', { comment: id, body: 'Same' });
    expect(res.comment.edited_at).toBeNull();
  });

  it('nobody but the author can edit a comment, whatever their role', async () => {
    const id = await comment(w.writer, 'Mine');
    for (const other of [w.manager, w.admin]) {
      await expectError(
        w.run(other, 'edit_comment', { comment: id, body: 'Theirs' }),
        'permission_denied',
        /Only its author, wes, can edit/,
      );
    }
    await expectError(w.run(w.reader, 'edit_comment', { comment: id, body: 'Theirs' }), 'permission_denied');
    expect((await comments())[0]).toMatchObject({ body: 'Mine', edited_at: null });
  });

  it('rejects an empty edit', async () => {
    const id = await comment(w.writer, 'Mine');
    await expectError(w.run(w.writer, 'edit_comment', { comment: id, body: '   ' }), 'validation_failed');
  });

  it('the author deletes their comment and it is gone', async () => {
    const first = await comment(w.writer, 'First');
    await comment(w.manager, 'Second');
    const res = await w.run(w.writer, 'delete_comment', { comment: first });
    expect(res).toMatchObject({ deleted: first, task: { id: 'WEB-1' } });
    expect((await comments()).map((c: any) => c.body)).toEqual(['Second']);
    await expectError(w.run(w.writer, 'delete_comment', { comment: first }), 'not_found');
    await expectError(w.run(w.writer, 'edit_comment', { comment: first, body: 'Back again' }), 'not_found');
  });

  it('a deleted comment is kept in the database, marked with when it was deleted', async () => {
    const first = await comment(w.writer, 'First');
    const kept = await comment(w.writer, 'Kept');
    await w.run(w.writer, 'delete_comment', { comment: first });
    const rows = await w.db.selectFrom('comment').select(['id', 'body', 'deleted_at']).orderBy('created_at').execute();
    expect(rows).toEqual([
      { id: first, body: 'First', deleted_at: expect.any(Date) },
      { id: kept, body: 'Kept', deleted_at: null },
    ]);
  });

  it("managers and admins can delete anyone's comment; other members cannot", async () => {
    const mine = await comment(w.writer, 'One');
    const also = await comment(w.writer, 'Two');
    await w.run(w.admin, 'manage_access', { action: 'set_grant', username: 'otto', project: 'WEB', level: 'write' });
    await expectError(
      w.run(w.outsider, 'delete_comment', { comment: mine }),
      'permission_denied',
      /Only its author, wes, or a manager or admin can delete/,
    );
    await expectError(w.run(w.reader, 'delete_comment', { comment: mine }), 'permission_denied');
    await w.run(w.manager, 'delete_comment', { comment: mine });
    await w.run(w.admin, 'delete_comment', { comment: also });
    expect(await comments()).toEqual([]);
  });

  it('an author who has lost write access can no longer edit or delete', async () => {
    const id = await comment(w.writer, 'Mine');
    await w.run(w.admin, 'manage_access', { action: 'set_grant', username: 'wes', project: 'WEB', level: 'read' });
    await expectError(w.run(w.writer, 'edit_comment', { comment: id, body: 'Changed' }), 'permission_denied');
    await expectError(w.run(w.writer, 'delete_comment', { comment: id }), 'permission_denied');
  });

  it('a comment the caller cannot see is not found, and neither is a made-up id', async () => {
    const id = await comment(w.writer, 'Mine');
    await expectError(w.run(w.outsider, 'edit_comment', { comment: id, body: 'x' }), 'not_found');
    await expectError(w.run(w.outsider, 'delete_comment', { comment: id }), 'not_found');
    await expectError(
      w.run(w.writer, 'edit_comment', { comment: '00000000-0000-4000-8000-000000000000', body: 'x' }),
      'not_found',
      /get_task/,
    );
    await expectError(w.run(w.writer, 'delete_comment', { comment: 'not-an-id' }), 'validation_failed');
  });
});

describe('search_tasks', () => {
  beforeEach(async () => {
    await w.run(w.manager, 'manage_project', { action: 'add_label', project: 'WEB', name: 'bug', colour: 'red' });
    await create({ title: 'Fix login redirect', labels: ['bug'], priority: 'high', assignee: 'wes' });
    await create({ title: 'Write docs', description: 'Explain the login flow', column: 'Todo' });
    await create({ title: 'Deploy', column: 'In Progress', assignee: 'maya', priority: 'high' });
  });
  const ids = async (filter: Record<string, unknown>) => (await w.run(w.reader, 'search_tasks', filter)).tasks.map((t: any) => t.id).sort();

  it('filters by column, category, assignee, label, priority and text', async () => {
    expect(await ids({ project: 'WEB', column: 'Todo' })).toEqual(['WEB-2']);
    expect(await ids({ category: 'active' })).toEqual(['WEB-3']);
    expect(await ids({ assignee: 'wes' })).toEqual(['WEB-1']);
    expect(await ids({ assignee: 'none' })).toEqual(['WEB-2']);
    expect(await ids({ label: 'bug' })).toEqual(['WEB-1']);
    expect(await ids({ priority: 'high' })).toEqual(['WEB-1', 'WEB-3']);
    expect(await ids({ text: 'login' })).toEqual(['WEB-1', 'WEB-2']);
    expect(await ids({ text: 'depl' })).toEqual(['WEB-3']);
    expect(await ids({ priority: 'high', assignee: 'maya' })).toEqual(['WEB-3']);
  });

  it('"me" means the caller', async () => {
    expect((await w.run(w.writer, 'search_tasks', { assignee: 'me' })).tasks.map((t: any) => t.id)).toEqual(['WEB-1']);
  });

  it('filters by updated_since', async () => {
    const since = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 5));
    await w.run(w.writer, 'update_task', { task: 'WEB-2', priority: 'low' });
    expect(await ids({ updated_since: since })).toEqual(['WEB-2']);
  });

  it('defaults to summaries; detail "full" adds the description', async () => {
    const summary = (await w.run(w.reader, 'search_tasks', { column: 'Todo', project: 'WEB' })).tasks[0];
    expect(summary).not.toHaveProperty('description');
    const full = (await w.run(w.reader, 'search_tasks', { column: 'Todo', project: 'WEB', detail: 'full' })).tasks[0];
    expect(full.description).toBe('Explain the login flow');
  });

  it('pages with a cursor, 25 by default', async () => {
    for (let i = 0; i < 27; i++) await create({ title: `Bulk ${i}` });
    const first = await w.run(w.reader, 'search_tasks', { project: 'WEB' });
    expect(first.tasks).toHaveLength(25);
    const second = await w.run(w.reader, 'search_tasks', { project: 'WEB', cursor: first.next_cursor });
    expect(second.tasks).toHaveLength(5);
    expect(second.next_cursor).toBeNull();
    const all = new Set([...first.tasks, ...second.tasks].map((t: any) => t.id));
    expect(all.size).toBe(30);
    await expectError(w.run(w.reader, 'search_tasks', { limit: 500 }), 'validation_failed');
    await expectError(w.run(w.reader, 'search_tasks', { cursor: 'garbage' }), 'validation_failed');
  });

  it('says how many tasks match in all, and can jump to a page by number', async () => {
    for (let i = 0; i < 9; i++) await create({ title: `Bulk ${i}` });
    const everything = (await w.run(w.reader, 'search_tasks', { project: 'WEB', limit: 100 })).tasks.map((t: any) => t.id);
    const total = everything.length;
    expect(total).toBe(12);

    const first = await w.run(w.reader, 'search_tasks', { project: 'WEB', limit: 5 });
    expect(first).toMatchObject({ total, page: 1, pages: 3 });
    const second = await w.run(w.reader, 'search_tasks', { project: 'WEB', limit: 5, page: 2 });
    expect(second).toMatchObject({ total, page: 2, pages: 3 });
    expect(second.tasks.map((t: any) => t.id)).toEqual(everything.slice(5, 10));
    // The cursor of a numbered page leads to the page after it.
    const third = await w.run(w.reader, 'search_tasks', { project: 'WEB', limit: 5, cursor: second.next_cursor });
    expect(third.tasks.map((t: any) => t.id)).toEqual(everything.slice(10));
    const last = await w.run(w.reader, 'search_tasks', { project: 'WEB', limit: 5, page: 3 });
    expect(last.tasks.map((t: any) => t.id)).toEqual(everything.slice(10));
    expect(last.next_cursor).toBeNull();
    // A page reached by cursor has no number: its place depends on what changed since.
    expect(third).toMatchObject({ total, page: null, pages: 3 });

    // Past the end there is nothing, but the counts still say where the end is.
    expect(await w.run(w.reader, 'search_tasks', { project: 'WEB', limit: 5, page: 9 })).toMatchObject({
      tasks: [],
      total,
      page: 9,
      pages: 3,
    });
    // The total counts matches, not everything.
    expect(await w.run(w.reader, 'search_tasks', { project: 'WEB', text: 'Bulk 3' })).toMatchObject({ total: 1, page: 1, pages: 1 });
    expect(await w.run(w.reader, 'search_tasks', { project: 'WEB', text: 'nothing like this' })).toMatchObject({
      total: 0,
      page: 1,
      pages: 0,
    });

    await expectError(w.run(w.reader, 'search_tasks', { page: 0 }), 'validation_failed');
    await expectError(w.run(w.reader, 'search_tasks', { page: 2, cursor: second.next_cursor }), 'validation_failed', /page or cursor/);
  });
});

describe('get_board', () => {
  it('returns every column with its tasks in order', async () => {
    await create();
    await create({ column: 'Todo' });
    const b = await w.run(w.reader, 'get_board', { project: 'WEB' });
    expect(b.project).toMatchObject({ key: 'WEB', access: 'read' });
    expect(b.columns.map((c: any) => c.name)).toHaveLength(6);
    expect(b.columns[0].tasks[0]).toMatchObject({ id: 'WEB-1', title: 'A task' });
  });
});
