import { beforeEach, describe, expect, it } from 'vitest';

import { expectError, makeWorld, resetDb, type World } from '../../test/harness';
import { CURRENT_VERSION } from './releases';
import { exportProject, importProject, type ProjectExport } from './transfer';

let w: World;
beforeEach(async () => {
  w = await makeWorld();
});

/** A project with a bit of everything: labels, moved, blocked and archived tasks, comments, a WIP limit. */
async function populate() {
  const mp = (input: Record<string, unknown>) => w.run(w.manager, 'manage_project', { project: 'WEB', ...input });
  await mp({ action: 'update_project', description: 'The **site**' });
  await mp({ action: 'add_label', name: 'bug', colour: 'red' });
  await mp({ action: 'update_column', column: 'In Progress', wip_limit: 2 });
  await w.run(w.writer, 'create_task', {
    project: 'WEB',
    title: 'First',
    description: 'Body',
    labels: ['bug'],
    priority: 'high',
    due_date: '2027-01-15',
  });
  await w.run(w.writer, 'create_task', { project: 'WEB', title: 'Second', assignee: 'wes' });
  await w.run(w.writer, 'create_task', { project: 'WEB', title: 'Third', description: 'Follows WEB-1' });
  await w.run(w.writer, 'move_task', { task: 'WEB-2', column: 'Blocked', blocked_reason: 'Waiting' });
  await w.run(w.writer, 'add_comment', { task: 'WEB-1', body: 'On it' });
  const { comment } = await w.run(w.manager, 'add_comment', { task: 'WEB-1', body: 'Thanx' });
  await w.run(w.manager, 'edit_comment', { comment: comment.id, body: 'Thanks' });
  // A deleted comment travels too, and stays deleted.
  const gone = await w.run(w.writer, 'add_comment', { task: 'WEB-1', body: 'Never mind' });
  await w.run(w.writer, 'delete_comment', { comment: gone.comment.id });
  await w.run(w.writer, 'archive_task', { task: 'WEB-3' });
}

const snapshotOf = async () => ({
  project: await w.run(w.admin, 'get_project', { project: 'WEB' }),
  board: await w.run(w.admin, 'get_board', { project: 'WEB' }),
  tasks: await Promise.all(['WEB-1', 'WEB-2', 'WEB-3'].map((task) => w.run(w.admin, 'get_task', { task }))),
});

/** A fresh instance that has the same people but no projects. */
async function freshInstance(usernames: string[]) {
  await resetDb(w.db);
  w.admin = await w.toralane.bootstrapAdmin({ username: 'ada', name: 'Ada', email: 'ada@example.com' });
  for (const username of usernames) {
    await w.run(w.admin, 'manage_access', {
      action: 'create_account',
      username,
      name: username,
      role: username === 'maya' ? 'manager' : 'member',
    });
  }
}

describe('project export and import', () => {
  it('round-trips a project into another instance: same board, tasks, comments, labels, grants and numbering', async () => {
    await populate();
    const before = await snapshotOf();
    const data: ProjectExport = JSON.parse(JSON.stringify(await exportProject(w.db, 'WEB')));

    await freshInstance(['maya', 'wes', 'rita']);
    const result = await importProject(w.db, data);
    expect(result).toEqual({ project: 'WEB', tasks: 3, comments: 3, created_accounts: [] });

    expect(await snapshotOf()).toEqual(before);
    // Mentions of one task in another are found again in the imported text.
    const admin = await w.toralane.callerFor('maya', { kind: 'system', name: 'test' });
    expect((await w.run(admin, 'get_task', { task: 'WEB-1' })).mentioned_in.map((t: any) => t.id)).toEqual(['WEB-3']);
    // Numbering carries on where the source left off.
    const wes = await w.toralane.callerFor('wes', { kind: 'system', name: 'test' });
    expect((await w.run(wes, 'create_task', { project: 'WEB', title: 'Fourth' })).task.id).toBe('WEB-4');
  });

  it('carries no credentials, tokens or email addresses', async () => {
    await populate();
    await w.run(w.writer, 'create_token', { name: 'script' });
    const text = JSON.stringify(await exportProject(w.db, 'WEB'));
    expect(text).not.toMatch(/token|password|example\.com/i);
  });

  it('refuses to import when people are missing, naming them, and changes nothing', async () => {
    await populate();
    const data = await exportProject(w.db, 'WEB');
    await freshInstance(['maya']);
    const err = await expectError(importProject(w.db, data), 'validation_failed', /rita, wes/);
    expect(err.message).toMatch(/create them first|createAccounts|--create-accounts/i);
    expect((await w.run(w.admin, 'list_projects')).projects).toEqual([]);
  });

  it('can create the missing people as deactivated placeholders', async () => {
    await populate();
    const data = await exportProject(w.db, 'WEB');
    await freshInstance(['maya']);
    const result = await importProject(w.db, data, { createAccounts: true });
    expect(result.created_accounts).toEqual(['rita', 'wes']);
    const { accounts } = await w.run(w.admin, 'manage_access', { action: 'list_accounts' });
    expect(accounts.find((a: any) => a.username === 'wes')).toMatchObject({ active: false, role: 'member', email: null });
    // A placeholder has nothing to catch up on when it is reactivated: no "what's new" for old versions.
    const placeholder = await w.db.selectFrom('account').select('seen_release').where('username', '=', 'wes').executeTakeFirstOrThrow();
    expect(placeholder.seen_release).toBe(CURRENT_VERSION);
    expect((await w.run(w.admin, 'get_task', { task: 'WEB-2' })).assignee).toBe('wes');
  });

  it('refuses to overwrite a project that already exists, and unknown projects cannot be exported', async () => {
    await populate();
    const data = await exportProject(w.db, 'WEB');
    await expectError(importProject(w.db, data), 'conflict', /WEB already exists/);
    await expectError(exportProject(w.db, 'NOPE'), 'not_found');
  });

  it('imports a file exported before the rename (format "lanes-project")', async () => {
    await populate();
    const data = JSON.parse(JSON.stringify(await exportProject(w.db, 'WEB')));
    expect(data.format).toBe('toralane-project');
    await freshInstance(['maya', 'wes', 'rita']);
    const result = await importProject(w.db, { ...data, format: 'lanes-project' });
    expect(result.project).toBe('WEB');
  });

  it('rejects a file that is not a Toralane project export', async () => {
    await expectError(importProject(w.db, { hello: 'world' } as never), 'validation_failed', /not a Toralane project export/);
  });
});
