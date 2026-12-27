// Changing several tasks in one call: update_task, move_task and archive_task take `tasks` in place of `task`.
import { beforeEach, describe, expect, it } from 'vitest';

import { expectError, makeWorld, type World } from '../../test/harness';

let w: World;
beforeEach(async () => {
  w = await makeWorld();
});

const create = (input: Record<string, unknown> = {}) => w.run(w.writer, 'create_task', { project: 'WEB', title: 'A task', ...input });
const three = async () => {
  for (const title of ['One', 'Two', 'Three']) await create({ title });
};
const get = (id: string) => w.run(w.reader, 'get_task', { task: id });
const column = async (name: string) => {
  const b = await w.run(w.reader, 'get_board', { project: 'WEB' });
  return b.columns.find((c: any) => c.name === name).tasks.map((t: any) => t.id);
};
const label = (name: string) => w.run(w.manager, 'manage_project', { action: 'add_label', project: 'WEB', name, colour: 'blue' });

describe('update_task with several tasks', () => {
  it('applies one patch to every task and answers for each, in the order given', async () => {
    await three();
    const res = await w.run(w.writer, 'update_task', {
      tasks: ['WEB-3', 'web-1'],
      assignee: 'wes',
      priority: 'high',
      due_date: '2027-02-01',
    });
    expect(res.changed).toBe(2);
    expect(res.failed).toBe(0);
    expect(res.results).toEqual([
      {
        id: 'WEB-3',
        ok: true,
        task: expect.objectContaining({ id: 'WEB-3', assignee: 'wes', priority: 'high', due_date: '2027-02-01', version: 2 }),
      },
      { id: 'WEB-1', ok: true, task: expect.objectContaining({ id: 'WEB-1', assignee: 'wes', version: 2 }) },
    ]);
    expect(await get('WEB-2')).toMatchObject({ assignee: null, priority: 'none', version: 1 });
  });

  it('changes the tasks it can and says which it could not, and why', async () => {
    await three();
    await w.run(w.writer, 'archive_task', { task: 'WEB-2' });
    await w.run(w.manager, 'manage_project', { action: 'create_project', key: 'OPS', name: 'Operations' });
    await w.run(w.manager, 'create_task', { project: 'OPS', title: 'Hidden' });
    const res = await w.run(w.writer, 'update_task', { tasks: ['WEB-1', 'WEB-2', 'OPS-1', 'WEB-99', 'WEB-3'], priority: 'urgent' });
    expect(res.changed).toBe(2);
    expect(res.failed).toBe(3);
    expect(res.results.map((r: any) => [r.id, r.ok, r.error])).toEqual([
      ['WEB-1', true, undefined],
      ['WEB-2', false, 'validation_failed'],
      ['OPS-1', false, 'not_found'],
      ['WEB-99', false, 'not_found'],
      ['WEB-3', true, undefined],
    ]);
    expect(res.results[1].message).toMatch(/archived/);
    expect(res.results[1].task).toBeUndefined();
    expect((await get('WEB-3')).priority).toBe('urgent');
    expect((await get('WEB-2')).priority).toBe('none');
  });

  it('a task that fails part of the way through is left as it was', async () => {
    await three();
    await label('a');
    // The assignee is fine and the label is not: nothing of the patch may stay.
    const res = await w.run(w.writer, 'update_task', { tasks: ['WEB-1'], assignee: 'wes', add_labels: ['nope'] });
    expect(res.results[0]).toMatchObject({ id: 'WEB-1', ok: false, error: 'validation_failed' });
    expect(await get('WEB-1')).toMatchObject({ assignee: null, version: 1 });
  });

  it('refuses each task the caller may not change', async () => {
    await three();
    const res = await w.run(w.reader, 'update_task', { tasks: ['WEB-1', 'WEB-2'], priority: 'low' });
    expect(res.changed).toBe(0);
    expect(res.results.map((r: any) => r.error)).toEqual(['permission_denied', 'permission_denied']);
  });

  it('takes task or tasks, never both and never neither', async () => {
    await three();
    await expectError(w.run(w.writer, 'update_task', { priority: 'low' }), 'validation_failed', /task or tasks/);
    await expectError(
      w.run(w.writer, 'update_task', { task: 'WEB-1', tasks: ['WEB-2'], priority: 'low' }),
      'validation_failed',
      /task or tasks/,
    );
    await expectError(w.run(w.writer, 'update_task', { tasks: [], priority: 'low' }), 'validation_failed');
    await expectError(w.run(w.writer, 'update_task', { tasks: ['nonsense'], priority: 'low' }), 'validation_failed');
  });

  it('a task named twice is changed once', async () => {
    await three();
    const res = await w.run(w.writer, 'update_task', { tasks: ['WEB-1', 'web-1'], priority: 'low' });
    expect(res.results).toHaveLength(1);
    expect((await get('WEB-1')).version).toBe(2);
  });

  it('has no limit on how many tasks', async () => {
    for (let i = 0; i < 120; i++) await create();
    const res = await w.run(w.writer, 'update_task', { tasks: Array.from({ length: 120 }, (_, i) => `WEB-${i + 1}`), assignee: 'wes' });
    expect(res.changed).toBe(120);
  });

  it('expected_version is for one task only', async () => {
    await three();
    await expectError(
      w.run(w.writer, 'update_task', { tasks: ['WEB-1'], priority: 'low', expected_version: 1 }),
      'validation_failed',
      /expected_version/,
    );
  });
});

describe('adding and removing labels', () => {
  beforeEach(async () => {
    for (const name of ['a', 'b', 'c']) await label(name);
    await create({ labels: ['a'] });
    await create({ labels: ['b', 'c'] });
    await create();
  });

  it('adds and removes single labels and leaves the others alone', async () => {
    const res = await w.run(w.writer, 'update_task', { tasks: ['WEB-1', 'WEB-2', 'WEB-3'], add_labels: ['C'], remove_labels: ['a'] });
    expect(res.results.map((r: any) => r.task.labels)).toEqual([['c'], ['b', 'c'], ['c']]);
  });

  it('works on one task too', async () => {
    const { task } = await w.run(w.writer, 'update_task', { task: 'WEB-2', remove_labels: ['b'] });
    expect(task.labels).toEqual(['c']);
  });

  it('removing a label a task does not have is not an error, but a label the project lacks is', async () => {
    expect((await w.run(w.writer, 'update_task', { task: 'WEB-3', remove_labels: ['a'] })).task.labels).toEqual([]);
    await expectError(w.run(w.writer, 'update_task', { task: 'WEB-3', add_labels: ['nope'] }), 'validation_failed', /labels/);
    await expectError(w.run(w.writer, 'update_task', { task: 'WEB-3', remove_labels: ['nope'] }), 'validation_failed', /labels/);
  });

  it('cannot be combined with replacing the whole set', async () => {
    await expectError(w.run(w.writer, 'update_task', { task: 'WEB-1', labels: ['a'], add_labels: ['b'] }), 'validation_failed', /labels/);
  });
});

describe('move_task with several tasks', () => {
  it('moves them to the bottom of the column in the order given', async () => {
    await three();
    await create({ title: 'There already', column: 'Todo' });
    const res = await w.run(w.writer, 'move_task', { tasks: ['WEB-3', 'WEB-1'], column: 'ready' });
    expect(res.changed).toBe(2);
    expect(res.results.map((r: any) => r.task.column)).toEqual(['Todo', 'Todo']);
    expect(await column('Todo')).toEqual(['WEB-4', 'WEB-3', 'WEB-1']);
    expect(await column('Backlog')).toEqual(['WEB-2']);
  });

  it('keeps the order given at the top too, and before another task', async () => {
    await three();
    await create({ title: 'There already', column: 'Todo' });
    await w.run(w.writer, 'move_task', { tasks: ['WEB-1', 'WEB-2'], column: 'Todo', position: 'top' });
    expect(await column('Todo')).toEqual(['WEB-1', 'WEB-2', 'WEB-4']);
    await w.run(w.writer, 'move_task', { tasks: ['WEB-2', 'WEB-1'], column: 'Done' });
    expect(await column('Done')).toEqual(['WEB-2', 'WEB-1']);
    await w.run(w.writer, 'move_task', { tasks: ['WEB-3'], column: 'Done', before: 'WEB-1' });
    expect(await column('Done')).toEqual(['WEB-2', 'WEB-3', 'WEB-1']);
  });

  it('a blocked column needs the reason, which every task gets', async () => {
    await three();
    const refused = await w.run(w.writer, 'move_task', { tasks: ['WEB-1', 'WEB-2'], column: 'Blocked' });
    expect(refused.changed).toBe(0);
    expect(refused.results[0]).toMatchObject({ ok: false, error: 'validation_failed', message: expect.stringMatching(/blocked_reason/) });
    const res = await w.run(w.writer, 'move_task', { tasks: ['WEB-1', 'WEB-2'], column: 'Blocked', blocked_reason: 'Vendor' });
    expect(res.results.map((r: any) => r.task.blocked_reason)).toEqual(['Vendor', 'Vendor']);
  });

  it('warns once for a column taken over its WIP limit', async () => {
    await three();
    await w.run(w.manager, 'manage_project', { action: 'update_column', project: 'WEB', column: 'In Progress', wip_limit: 1 });
    const res = await w.run(w.writer, 'move_task', { tasks: ['WEB-1', 'WEB-2', 'WEB-3'], column: 'In Progress' });
    expect(res.changed).toBe(3);
    expect(res.warnings).toEqual([expect.stringMatching(/WIP limit.*In Progress.*3 of 1/)]);
  });

  it('says which tasks could not be moved', async () => {
    await three();
    await w.run(w.writer, 'archive_task', { task: 'WEB-2' });
    const res = await w.run(w.writer, 'move_task', { tasks: ['WEB-1', 'WEB-2', 'WEB-3'], column: 'Done' });
    expect(res.results.map((r: any) => r.ok)).toEqual([true, false, true]);
    expect(res.failed).toBe(1);
    expect(await column('Done')).toEqual(['WEB-1', 'WEB-3']);
  });
});

describe('archive_task with several tasks', () => {
  it('archives them all', async () => {
    await three();
    const res = await w.run(w.writer, 'archive_task', { tasks: ['WEB-1', 'WEB-3', 'WEB-9'] });
    expect(res.changed).toBe(2);
    expect(res.results.map((r: any) => [r.id, r.ok])).toEqual([
      ['WEB-1', true],
      ['WEB-3', true],
      ['WEB-9', false],
    ]);
    expect(await column('Backlog')).toEqual(['WEB-2']);
    expect((await get('WEB-3')).archived).toBe(true);
  });
});
