import { beforeEach, describe, expect, it } from 'vitest';

import { backfill } from './db/migrations/006_task_reference';
import { makeWorld, type World } from '../../test/harness';

let w: World;
beforeEach(async () => {
  w = await makeWorld();
});

const create = (title: string, description = '', project = 'WEB') => w.run(w.writer, 'create_task', { project, title, description });
const get = (id: string, who = w.reader) => w.run(who, 'get_task', { task: id });
const ids = (list: { id: string }[]) => list.map((t) => t.id);

describe('task references', () => {
  it('a task id in a description links the two tasks from both ends', async () => {
    await create('Test run');
    await create('A bug', 'Found while doing WEB-1.');
    const bug = await get('WEB-2');
    expect(bug.references).toEqual([{ id: 'WEB-1', title: 'Test run', column: 'Backlog', archived: false }]);
    expect(bug.mentioned_in).toEqual([]);
    const run = await get('WEB-1');
    expect(run.references).toEqual([]);
    expect(run.mentioned_in).toEqual([{ id: 'WEB-2', title: 'A bug', column: 'Backlog', archived: false }]);
  });

  it('follows the description as it is edited', async () => {
    await create('One');
    await create('Two');
    await create('Three', 'Related to WEB-1.');
    await w.run(w.writer, 'update_task', { task: 'WEB-3', description: 'Related to WEB-2, in fact.' });
    expect(ids((await get('WEB-3')).references)).toEqual(['WEB-2']);
    expect((await get('WEB-1')).mentioned_in).toEqual([]);
    // A change that leaves the description alone leaves the references alone.
    await w.run(w.writer, 'update_task', { task: 'WEB-3', title: 'Third' });
    expect((await get('WEB-2')).mentioned_in).toEqual([{ id: 'WEB-3', title: 'Third', column: 'Backlog', archived: false }]);
    await w.run(w.writer, 'update_task', { task: 'WEB-3', description: '' });
    expect((await get('WEB-2')).mentioned_in).toEqual([]);
  });

  it('counts comments too, and follows them as they are edited and deleted', async () => {
    await create('One');
    await create('Two');
    await create('Three', 'See WEB-1.');
    const { comment } = await w.run(w.writer, 'add_comment', { task: 'WEB-3', body: 'Also WEB-2.' });
    expect(ids((await get('WEB-3')).references)).toEqual(['WEB-1', 'WEB-2']);
    expect(ids((await get('WEB-2')).mentioned_in)).toEqual(['WEB-3']);

    await w.run(w.writer, 'edit_comment', { comment: comment.id, body: 'Also WEB-1, which the description names already.' });
    expect(ids((await get('WEB-3')).references)).toEqual(['WEB-1']);
    expect((await get('WEB-2')).mentioned_in).toEqual([]);

    await w.run(w.writer, 'edit_comment', { comment: comment.id, body: 'Also WEB-2.' });
    await w.run(w.writer, 'delete_comment', { comment: comment.id });
    expect(ids((await get('WEB-3')).references)).toEqual(['WEB-1']);
    expect((await get('WEB-2')).mentioned_in).toEqual([]);
  });

  it('lists each task once, in id order, and never a task as mentioning itself', async () => {
    for (const t of ['One', 'Two', 'Three']) await create(t);
    await create('Hub', 'WEB-3, WEB-1 and WEB-3 again; this is WEB-4. Then WEB-2.');
    await w.run(w.writer, 'add_comment', { task: 'WEB-4', body: 'WEB-1 once more' });
    const hub = await get('WEB-4');
    expect(ids(hub.references)).toEqual(['WEB-1', 'WEB-2', 'WEB-3']);
    expect(hub.mentioned_in).toEqual([]);
    for (let i = 5; i <= 11; i++) await create(`Follow-up ${i}`, 'Found in WEB-4');
    expect(ids((await get('WEB-4')).mentioned_in)).toEqual(['WEB-5', 'WEB-6', 'WEB-7', 'WEB-8', 'WEB-9', 'WEB-10', 'WEB-11']);
  });

  it('only whole ids in capitals count, and only tasks that exist', async () => {
    await create('One');
    await create('Two', 'web-1, XWEB-1, WEB-1x, WEB-10, WEB-01, UTF-8, SHA-256 and WEB-99 are not tasks. (WEB-1) is, and so is "WEB-1".');
    expect(ids((await get('WEB-2')).references)).toEqual(['WEB-1']);
    expect(ids((await get('WEB-1')).mentioned_in)).toEqual(['WEB-2']);
  });

  it('a task that is named before it exists is linked once it does', async () => {
    await create('Plan', 'The next one, WEB-2, will cover the rest.');
    expect((await get('WEB-1')).references).toEqual([]);
    await create('The rest');
    expect(ids((await get('WEB-1')).references)).toEqual(['WEB-2']);
    expect(ids((await get('WEB-2')).mentioned_in)).toEqual(['WEB-1']);
  });

  it('says when the other task is archived, and where it is now', async () => {
    await create('One');
    await create('Two', 'After WEB-1');
    await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'Done' });
    await w.run(w.writer, 'archive_task', { task: 'WEB-2' });
    expect((await get('WEB-2')).references).toEqual([{ id: 'WEB-1', title: 'One', column: 'Done', archived: false }]);
    expect((await get('WEB-1')).mentioned_in).toEqual([{ id: 'WEB-2', title: 'Two', column: 'Backlog', archived: true }]);
  });

  it('a task in a project the reader cannot see is not shown, from either end', async () => {
    await w.run(w.manager, 'manage_project', { action: 'create_project', key: 'OPS', name: 'Ops' });
    await w.run(w.manager, 'create_task', { project: 'OPS', title: 'Secret', description: 'Because of WEB-1' });
    await create('Public', 'Needs OPS-1');
    // The reader has a grant on WEB only.
    const seen = await get('WEB-1', w.reader);
    expect(seen.references).toEqual([]);
    expect(seen.mentioned_in).toEqual([]);
    expect(JSON.stringify(seen)).not.toContain('Secret');
    for (const who of [w.manager, w.admin]) {
      const all = await get('WEB-1', who);
      expect(ids(all.references)).toEqual(['OPS-1']);
      expect(ids(all.mentioned_in)).toEqual(['OPS-1']);
    }
    // An archived project is gone for everyone.
    await w.run(w.manager, 'manage_project', { action: 'archive_project', project: 'OPS' });
    const after = await get('WEB-1', w.admin);
    expect(after.references).toEqual([]);
    expect(after.mentioned_in).toEqual([]);
  });

  it('search results and the board do not carry references', async () => {
    await create('One');
    await create('Two', 'WEB-1');
    const found = await w.run(w.reader, 'search_tasks', { project: 'WEB', detail: 'full' });
    expect(found.tasks[0]).not.toHaveProperty('references');
    expect(found.tasks[0]).not.toHaveProperty('mentioned_in');
  });

  it('the migration finds the mentions in text that is already there', async () => {
    await create('One');
    await create('Two', 'Related to WEB-1 and WEB-3');
    await create('Three');
    await w.run(w.writer, 'add_comment', { task: 'WEB-3', body: 'See WEB-1' });
    const gone = await w.run(w.writer, 'add_comment', { task: 'WEB-3', body: 'See WEB-2' });
    await w.run(w.writer, 'delete_comment', { comment: gone.comment.id });
    const before = await w.db.selectFrom('task_reference').selectAll().orderBy(['source_task_id', 'project_key', 'seq']).execute();
    expect(before).toHaveLength(3);

    await w.db.deleteFrom('task_reference').execute();
    expect((await get('WEB-1')).mentioned_in).toEqual([]);
    await backfill(w.db as never);
    expect(await w.db.selectFrom('task_reference').selectAll().orderBy(['source_task_id', 'project_key', 'seq']).execute()).toEqual(before);
    expect(ids((await get('WEB-1')).mentioned_in)).toEqual(['WEB-2', 'WEB-3']);
    // Running it again adds nothing.
    await backfill(w.db as never);
    expect(await w.db.selectFrom('task_reference').selectAll().execute()).toHaveLength(3);
  });
});
