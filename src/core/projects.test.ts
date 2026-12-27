import { beforeEach, describe, expect, it } from 'vitest';

import { expectError, makeWorld, type World } from '../../test/harness';

let w: World;
beforeEach(async () => {
  w = await makeWorld();
});

const cols = async () => (await w.run(w.manager, 'get_project', { project: 'WEB' })).columns;
const mp = (input: Record<string, unknown>) => w.run(w.manager, 'manage_project', { project: 'WEB', ...input });

describe('projects', () => {
  it('a new project gets the default board (SPEC §4.1)', async () => {
    expect((await cols()).map((c: any) => [c.name, c.category])).toEqual([
      ['Backlog', 'backlog'],
      ['Todo', 'ready'],
      ['In Progress', 'active'],
      ['Blocked', 'blocked'],
      ['Ready for Review', 'review'],
      ['Done', 'done'],
    ]);
  });

  it('validates and uniquifies project keys', async () => {
    await expectError(mp({ action: 'create_project', key: 'web', name: 'x', project: undefined }), 'validation_failed');
    await expectError(w.run(w.manager, 'manage_project', { action: 'create_project', key: 'WEB', name: 'Again' }), 'conflict');
  });

  it('updates name and description', async () => {
    const p = await mp({ action: 'update_project', name: 'Site', description: 'The **site**' });
    expect(p).toMatchObject({ key: 'WEB', name: 'Site', description: 'The **site**' });
  });

  it('archived projects can be listed and restored by managers and admins', async () => {
    await w.run(w.writer, 'create_task', { project: 'WEB', title: 'Survives' });
    await mp({ action: 'archive_project' });

    // Only on request, and never to members, who can't restore.
    expect((await w.run(w.manager, 'list_projects')).projects).toEqual([]);
    expect((await w.run(w.manager, 'list_projects', { include_archived: true })).projects).toEqual([
      { key: 'WEB', name: 'Website', access: 'manage', archived: true },
    ]);
    expect((await w.run(w.writer, 'list_projects', { include_archived: true })).projects).toEqual([]);
    await expectError(
      w.run(w.writer, 'manage_project', { action: 'restore_project', project: 'WEB' }),
      'permission_denied',
      /manager or admin/,
    );
    await expectError(w.run(w.outsider, 'manage_project', { action: 'restore_project', project: 'WEB' }), 'not_found');

    const restored = await mp({ action: 'restore_project' });
    expect(restored).toMatchObject({ key: 'WEB', name: 'Website' });
    expect((await w.run(w.writer, 'list_projects')).projects).toEqual([{ key: 'WEB', name: 'Website', access: 'write', archived: false }]);
    // Tasks and grants come back with it.
    expect((await w.run(w.reader, 'get_task', { task: 'WEB-1' })).title).toBe('Survives');
  });

  it('restoring a project that is not archived changes nothing', async () => {
    expect(await mp({ action: 'restore_project' })).toMatchObject({ key: 'WEB' });
  });

  it('archived projects disappear from lists and lookups', async () => {
    await mp({ action: 'archive_project' });
    expect((await w.run(w.manager, 'list_projects')).projects).toEqual([]);
    await expectError(w.run(w.manager, 'get_project', { project: 'WEB' }), 'not_found');
    // The key is never reused.
    await expectError(w.run(w.manager, 'manage_project', { action: 'create_project', key: 'WEB', name: 'Again' }), 'conflict');
  });

  it('list_projects finds projects by words in the name or the key', async () => {
    for (const [key, name] of [
      ['OPS', 'Operations'],
      ['APP', 'Mobile app'],
      ['SITE', 'Web shop 100%'],
    ]) {
      await w.run(w.manager, 'manage_project', { action: 'create_project', key, name });
    }
    const find = async (text: string, extra = {}) =>
      (await w.run(w.manager, 'list_projects', { text, ...extra })).projects.map((p: any) => p.key);
    expect(await find('web')).toEqual(['SITE', 'WEB']);
    expect(await find('  OPERA ')).toEqual(['OPS']);
    expect(await find('app')).toEqual(['APP']);
    // Every word, each in the name or the key.
    expect(await find('shop site')).toEqual(['SITE']);
    expect(await find('shop mobile')).toEqual([]);
    // Not the description, and no wildcards.
    await w.run(w.manager, 'manage_project', { action: 'update_project', project: 'OPS', description: 'Runs the website' });
    expect(await find('runs')).toEqual([]);
    expect(await find('%')).toEqual(['SITE']);
    expect(await find('_')).toEqual([]);
    expect(await find('   ')).toHaveLength(4);
    // Archived projects, for those who may see them.
    await w.run(w.manager, 'manage_project', { action: 'archive_project', project: 'APP' });
    expect(await find('app')).toEqual([]);
    expect(await find('app', { include_archived: true })).toEqual(['APP']);
    // Only among the projects the caller can see.
    expect((await w.run(w.writer, 'list_projects', { text: 'o' })).projects.map((p: any) => p.key)).toEqual([]);
    expect((await w.run(w.writer, 'list_projects', { text: 'site' })).projects.map((p: any) => p.key)).toEqual(['WEB']);
  });

  it('list_projects paginates with a cursor', async () => {
    for (const key of ['AA', 'BB', 'CC']) {
      await w.run(w.manager, 'manage_project', { action: 'create_project', key, name: key });
    }
    const first = await w.run(w.manager, 'list_projects', { limit: 2 });
    expect(first.projects.map((p: any) => p.key)).toEqual(['AA', 'BB']);
    const second = await w.run(w.manager, 'list_projects', { limit: 2, cursor: first.next_cursor });
    expect(second.projects.map((p: any) => p.key)).toEqual(['CC', 'WEB']);
    expect(second.next_cursor).toBeNull();
  });
});

describe('columns', () => {
  it('adds a column at a position, with a category and WIP limit', async () => {
    await mp({ action: 'add_column', name: 'QA', category: 'review', wip_limit: 2, position: 2 });
    const c = await cols();
    expect(c.map((x: any) => x.name)).toEqual(['Backlog', 'QA', 'Todo', 'In Progress', 'Blocked', 'Ready for Review', 'Done']);
    expect(c[1]).toMatchObject({ name: 'QA', category: 'review', wip_limit: 2, task_count: 0 });
  });

  it('new columns go last by default; names are unique per project', async () => {
    await mp({ action: 'add_column', name: "Won't do", category: 'cancelled' });
    expect((await cols()).at(-1).name).toBe("Won't do");
    await expectError(mp({ action: 'add_column', name: 'todo', category: 'ready' }), 'conflict');
    await expectError(mp({ action: 'add_column', name: 'X', category: 'nonsense' }), 'validation_failed');
  });

  it('renames, reorders and re-limits a column', async () => {
    await mp({ action: 'update_column', column: 'Todo', name: 'Up next', wip_limit: 5, position: 1 });
    const c = await cols();
    expect(c[0]).toMatchObject({ name: 'Up next', category: 'ready', wip_limit: 5 });
    await mp({ action: 'update_column', column: 'Up next', wip_limit: null, position: 6 });
    const c2 = await cols();
    expect(c2.at(-1)).toMatchObject({ name: 'Up next', wip_limit: null });
  });

  it('a project keeps at least one ready, active and done column', async () => {
    for (const name of ['Todo', 'In Progress', 'Done']) {
      await expectError(mp({ action: 'remove_column', column: name }), 'validation_failed', /at least one/);
    }
    await expectError(mp({ action: 'update_column', column: 'Done', category: 'cancelled' }), 'validation_failed', /at least one `done`/);
    // With a second done column, the first can go.
    await mp({ action: 'add_column', name: 'Shipped', category: 'done' });
    await mp({ action: 'remove_column', column: 'Done' });
  });

  it('the review column is optional and can be removed', async () => {
    await mp({ action: 'remove_column', column: 'Ready for Review' });
    expect((await cols()).map((c: any) => c.category)).not.toContain('review');
  });

  it('a column can only be removed once its tasks have been moved', async () => {
    await w.run(w.writer, 'create_task', { project: 'WEB', title: 'T', column: 'Blocked', blocked_reason: 'waiting' });
    await expectError(mp({ action: 'remove_column', column: 'Blocked' }), 'validation_failed', /1 task/);
    await w.run(w.writer, 'move_task', { task: 'WEB-1', column: 'Todo' });
    await mp({ action: 'remove_column', column: 'Blocked' });
  });

  it('unknown columns are not_found', async () => {
    await expectError(mp({ action: 'remove_column', column: 'Nope' }), 'not_found');
  });
});

describe('labels', () => {
  it('adds, renames, recolours and removes labels', async () => {
    await mp({ action: 'add_label', name: 'bug', colour: 'red' });
    await expectError(mp({ action: 'add_label', name: 'Bug', colour: 'blue' }), 'conflict');
    await expectError(mp({ action: 'add_label', name: 'x', colour: '#ff0000' }), 'validation_failed');
    await mp({ action: 'update_label', label: 'bug', name: 'defect', colour: 'orange' });
    let p = await w.run(w.reader, 'get_project', { project: 'WEB' });
    expect(p.labels).toEqual([{ name: 'defect', colour: 'orange' }]);

    await w.run(w.writer, 'create_task', { project: 'WEB', title: 'T', labels: ['defect'] });
    await mp({ action: 'remove_label', label: 'defect' });
    p = await w.run(w.reader, 'get_project', { project: 'WEB' });
    expect(p.labels).toEqual([]);
    expect((await w.run(w.reader, 'get_task', { task: 'WEB-1' })).labels).toEqual([]);
  });
});
