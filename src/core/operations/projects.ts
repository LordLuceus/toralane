import { sql } from 'kysely';
import { z } from 'zod';

import {
  assertAccess,
  projectAccess,
  projectNotFound,
  requireProject,
  requireRole,
  roleAccess,
  type ProjectAccess,
  type ProjectRow,
} from '../access';
import { ToralaneError } from '../errors';
import { decodeCursor, encodeCursor, nameInput, newProjectKey, pageInput, plural, projectKeyInput } from '../shared';
import { CATEGORIES, LABEL_COLOURS, READ, defineOperation, type Category, type Ctx } from '../types';

/** The default board (SPEC §4.1). */
export const DEFAULT_COLUMNS: { name: string; category: Category }[] = [
  { name: 'Backlog', category: 'backlog' },
  { name: 'Todo', category: 'ready' },
  { name: 'In Progress', category: 'active' },
  { name: 'Blocked', category: 'blocked' },
  { name: 'Ready for Review', category: 'review' },
  { name: 'Done', category: 'done' },
];
const REQUIRED_CATEGORIES: Category[] = ['ready', 'active', 'done'];

/** Per-project settings. Later phases add keys here (enforce_dependencies, prevent_self_approval). */
export const projectSettings = z.object({});

export async function listColumns(db: Ctx['db'], projectId: string) {
  return db
    .selectFrom('board_column as c')
    .select((eb) => [
      'c.id',
      'c.name',
      'c.category',
      'c.wip_limit',
      'c.position',
      eb
        .selectFrom('task as t')
        .select(eb.fn.countAll<string>().as('n'))
        .whereRef('t.column_id', '=', 'c.id')
        .where('t.archived_at', 'is', null)
        .as('task_count'),
    ])
    .where('c.project_id', '=', projectId)
    .orderBy('c.position')
    .execute();
}
export type ColumnRow = Awaited<ReturnType<typeof listColumns>>[number];

export async function projectDetail(ctx: Ctx, project: ProjectRow) {
  // Sequential on purpose: inside a transaction all queries share one connection.
  const columns = await listColumns(ctx.db, project.id);
  const labels = await ctx.db.selectFrom('label').select(['name', 'colour']).where('project_id', '=', project.id).orderBy('name').execute();
  const granted = await ctx.db
    .selectFrom('project_grant as g')
    .innerJoin('account as a', 'a.id', 'g.account_id')
    .select(['a.username', 'a.name', 'a.is_agent', 'g.level as access'])
    .where('g.project_id', '=', project.id)
    .where('a.active', '=', true)
    .where('a.role', '=', 'member')
    .execute();
  const byRole = await ctx.db
    .selectFrom('account')
    .select(['username', 'name', 'is_agent'])
    .where('active', '=', true)
    .where('role', 'in', ['admin', 'manager'])
    .execute();
  const members = [
    ...byRole.map((a) => ({ ...a, access: 'manage' as ProjectAccess })),
    ...granted.map((a) => ({ ...a, access: a.access as ProjectAccess })),
  ].sort((a, b) => a.username.localeCompare(b.username));
  return {
    key: project.key,
    name: project.name,
    description: project.description,
    access: project.access,
    settings: projectSettings.parse(project.settings),
    columns: columns.map((c) => ({
      name: c.name,
      category: c.category as Category,
      wip_limit: c.wip_limit,
      task_count: Number(c.task_count ?? 0),
    })),
    labels,
    members,
  };
}

export const listProjects = defineOperation({
  name: 'list_projects',
  title: 'List projects',
  description:
    'List the projects you can access, with your access level on each. `text` narrows the list to projects whose name or key holds every word.',
  access: 'read',
  hints: READ,
  mcp: true,
  input: z.strictObject({
    text: z.string().max(200).optional().describe('Words that must all be in the project name or key, in any case'),
    include_archived: z.boolean().default(false).describe('Managers and admins: also list archived projects, which can be restored'),
    ...pageInput,
  }),
  async handler(ctx, input) {
    const { account } = ctx.caller;
    const after = input.cursor ? decodeCursor(input.cursor, (v): v is string => typeof v === 'string') : null;
    let q = ctx.db
      .selectFrom('project as p')
      .leftJoin('project_grant as g', (j) => j.onRef('g.project_id', '=', 'p.id').on('g.account_id', '=', account.id))
      .select(['p.key', 'p.name', 'g.level', 'p.archived_at'])
      .orderBy('p.key')
      .limit(input.limit + 1);
    // Archived projects are shown only on request, and only to those who can restore them.
    if (!input.include_archived || roleAccess(account.role) === 'none') q = q.where('p.archived_at', 'is', null);
    if (roleAccess(account.role) === 'none') q = q.where('g.level', 'is not', null);
    if (after) q = q.where('p.key', '>', after);
    // The same rule as the Projects page's search box (`matchesProject` in src/lib/projects.ts).
    for (const word of (input.text ?? '').toLowerCase().split(/\s+/).filter(Boolean)) {
      q = q.where(sql<boolean>`(strpos(lower(p.name), ${word}) > 0 or strpos(lower(p.key), ${word}) > 0)`);
    }
    const rows = await q.execute();
    const page = rows.slice(0, input.limit);
    return {
      projects: page.map((r) => ({
        key: r.key,
        name: r.name,
        access: roleAccess(account.role) === 'none' ? (r.level as ProjectAccess) : ('manage' as ProjectAccess),
        archived: r.archived_at !== null,
      })),
      next_cursor: rows.length > input.limit ? encodeCursor(page.at(-1)!.key) : null,
    };
  },
});

export const getProject = defineOperation({
  name: 'get_project',
  title: 'Get project',
  description: 'Return a project: its columns with categories and WIP limits, labels, settings, and the accounts that have access.',
  access: 'read',
  hints: READ,
  mcp: true,
  input: z.strictObject({ project: projectKeyInput }),
  async handler(ctx, input) {
    return projectDetail(ctx, await requireProject(ctx, input.project, 'read', 'Viewing this project'));
  },
});

// --- manage_project -------------------------------------------------------

const columnName = nameInput.max(40).describe('Column name');
const category = z.enum(CATEGORIES);
const wipLimit = z.number().int().min(1).max(999);
const position = z.number().int().min(1).describe('1 is the leftmost column');
const labelName = nameInput.max(40);
const colour = z.enum(LABEL_COLOURS);

const actions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create_project'), key: newProjectKey, name: nameInput, description: z.string().max(10_000).default('') }),
  z.object({
    action: z.literal('update_project'),
    project: projectKeyInput,
    name: nameInput.optional(),
    description: z.string().max(10_000).optional(),
  }),
  z.object({ action: z.literal('archive_project'), project: projectKeyInput }),
  z.object({ action: z.literal('restore_project'), project: projectKeyInput }),
  z.object({
    action: z.literal('add_column'),
    project: projectKeyInput,
    name: columnName,
    category,
    wip_limit: wipLimit.optional(),
    position: position.optional(),
  }),
  z.object({
    action: z.literal('update_column'),
    project: projectKeyInput,
    column: columnName,
    name: columnName.optional(),
    category: category.optional(),
    wip_limit: wipLimit.nullable().optional(),
    position: position.optional(),
  }),
  z.object({ action: z.literal('remove_column'), project: projectKeyInput, column: columnName }),
  z.object({ action: z.literal('add_label'), project: projectKeyInput, name: labelName, colour }),
  z.object({
    action: z.literal('update_label'),
    project: projectKeyInput,
    label: labelName,
    name: labelName.optional(),
    colour: colour.optional(),
  }),
  z.object({ action: z.literal('remove_label'), project: projectKeyInput, label: labelName }),
]);

/** Rewrites column positions as 1..n in the given order. */
async function reorder(ctx: Ctx, ids: string[]) {
  for (const [i, id] of ids.entries()) {
    await ctx.db
      .updateTable('board_column')
      .set({ position: i + 1 })
      .where('id', '=', id)
      .execute();
  }
}

function findColumn(columns: ColumnRow[], name: string, key: string): ColumnRow {
  const col = columns.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (!col) {
    throw new ToralaneError('not_found', `Column not found in ${key}. Call get_project to see its columns.`);
  }
  return col;
}

function assertRequiredCategories(remaining: { category: string }[]) {
  for (const cat of REQUIRED_CATEGORIES) {
    if (!remaining.some((c) => c.category === cat)) {
      throw new ToralaneError(
        'validation_failed',
        `A project must keep at least one \`${cat}\` column. Add another \`${cat}\` column first.`,
      );
    }
  }
}

export const manageProject = defineOperation({
  name: 'manage_project',
  title: 'Manage project',
  description:
    'Create, update or archive a project, and configure its columns and labels. ' +
    'Set `action` to one of: create_project (key, name, description), update_project (project, name, description), ' +
    'archive_project (project), restore_project (project; list archived ones with list_projects include_archived), add_column (project, name, category, wip_limit, position), ' +
    'update_column (project, column, name, category, wip_limit, position), remove_column (project, column), ' +
    'add_label (project, name, colour), update_label (project, label, name, colour), remove_label (project, label). ' +
    'Returns the updated project.',
  access: 'manager',
  hints: { readOnly: false, destructive: true, idempotent: false },
  mcp: true,
  input: z.strictObject({
    action: z.enum(actions.options.map((o) => o.shape.action.value) as [string, ...string[]]),
    project: projectKeyInput.optional().describe('Project key (every action except create_project)'),
    key: z.string().optional().describe('create_project: the new project key, 2-10 uppercase letters/digits'),
    name: z.string().optional().describe('New name of the project, column or label'),
    description: z.string().optional().describe('Project description (Markdown)'),
    column: z.string().optional().describe('Existing column name'),
    label: z.string().optional().describe('Existing label name'),
    category: category.optional().describe('Column category'),
    wip_limit: wipLimit.nullable().optional().describe('Soft WIP limit; null removes it'),
    position: position.optional(),
    colour: colour.optional().describe('Label colour'),
  }),
  async handler(ctx, raw) {
    const input = actions.parse(raw);

    if (input.action === 'create_project') {
      requireRole(ctx, 'manager', 'Creating projects');
      const row = await ctx.db
        .insertInto('project')
        .values({ key: input.key, name: input.name, description: input.description, created_by: ctx.caller.account.id })
        .onConflict((oc) => oc.column('key').doNothing())
        .returningAll()
        .executeTakeFirst();
      if (!row) {
        throw new ToralaneError(
          'conflict',
          `The key ${input.key} is already used (keys are never reused, even after archiving). Pick another key.`,
        );
      }
      await ctx.db
        .insertInto('board_column')
        .values(DEFAULT_COLUMNS.map((c, i) => ({ ...c, project_id: row.id, position: i + 1 })))
        .execute();
      return projectDetail(ctx, { ...row, access: 'manage' });
    }

    if (input.action === 'restore_project') {
      // The one action that must find an archived project, so it can't use requireProject.
      const key = input.project.toUpperCase();
      const row = await ctx.db.selectFrom('project').selectAll().where('key', '=', key).executeTakeFirst();
      const access = row ? await projectAccess(ctx.db, ctx.caller.account, row.id) : 'none';
      if (!row || access === 'none') throw projectNotFound(key);
      assertAccess(ctx, access, 'manage', key, 'Restoring archived projects');
      if (row.archived_at) await ctx.db.updateTable('project').set({ archived_at: null }).where('id', '=', row.id).execute();
      return projectDetail(ctx, { ...row, archived_at: null, access });
    }

    const noun = input.action.endsWith('_project') ? 'this project' : input.action.endsWith('_label') ? 'labels' : 'columns';
    const project = await requireProject(ctx, input.project, 'manage', `Configuring ${noun}`);
    const done = async () =>
      projectDetail(ctx, {
        ...(await ctx.db.selectFrom('project').selectAll().where('id', '=', project.id).executeTakeFirstOrThrow()),
        access: project.access,
      });

    switch (input.action) {
      case 'update_project': {
        await ctx.db
          .updateTable('project')
          .set({
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.description === undefined ? {} : { description: input.description }),
            version: sql`version + 1`,
          })
          .where('id', '=', project.id)
          .execute();
        return done();
      }
      case 'archive_project': {
        await ctx.db.updateTable('project').set({ archived_at: new Date() }).where('id', '=', project.id).execute();
        return { key: project.key, archived: true as const };
      }
      case 'add_column': {
        const columns = await listColumns(ctx.db, project.id);
        if (columns.some((c) => c.name.toLowerCase() === input.name.toLowerCase())) {
          throw new ToralaneError('conflict', `${project.key} already has a column with that name. Pick another name.`);
        }
        const created = await ctx.db
          .insertInto('board_column')
          .values({
            project_id: project.id,
            name: input.name,
            category: input.category,
            wip_limit: input.wip_limit ?? null,
            position: columns.length + 1,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const ids = columns.map((c) => c.id);
        ids.splice(Math.min((input.position ?? ids.length + 1) - 1, ids.length), 0, created.id);
        await reorder(ctx, ids);
        return done();
      }
      case 'update_column': {
        const columns = await listColumns(ctx.db, project.id);
        const col = findColumn(columns, input.column, project.key);
        if (input.name && columns.some((c) => c.id !== col.id && c.name.toLowerCase() === input.name!.toLowerCase())) {
          throw new ToralaneError('conflict', `${project.key} already has a column with that name. Pick another name.`);
        }
        if (input.category && input.category !== col.category) {
          assertRequiredCategories(columns.map((c) => (c.id === col.id ? { category: input.category! } : c)));
        }
        const patch = {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.category === undefined ? {} : { category: input.category }),
          ...(input.wip_limit === undefined ? {} : { wip_limit: input.wip_limit }),
        };
        if (Object.keys(patch).length) {
          await ctx.db.updateTable('board_column').set(patch).where('id', '=', col.id).execute();
        }
        if (input.position !== undefined) {
          const ids = columns.map((c) => c.id).filter((id) => id !== col.id);
          ids.splice(Math.min(input.position - 1, ids.length), 0, col.id);
          await reorder(ctx, ids);
        }
        return done();
      }
      case 'remove_column': {
        const columns = await listColumns(ctx.db, project.id);
        const col = findColumn(columns, input.column, project.key);
        assertRequiredCategories(columns.filter((c) => c.id !== col.id));
        const held = await ctx.db
          .selectFrom('task')
          .select((eb) => [
            eb.fn.countAll<string>().as('total'),
            eb.fn.count<string>('id').filterWhere('archived_at', 'is', null).as('live'),
          ])
          .where('column_id', '=', col.id)
          .executeTakeFirstOrThrow();
        if (Number(held.total) > 0) {
          const live = Number(held.live);
          const archived = Number(held.total) - live;
          const what = [live ? plural(live, 'task') : '', archived ? plural(archived, 'archived task') : ''].filter(Boolean).join(' and ');
          throw new ToralaneError(
            'validation_failed',
            `This column still holds ${what}. Move them to another column first, then remove it.`,
          );
        }
        await ctx.db.deleteFrom('board_column').where('id', '=', col.id).execute();
        return done();
      }
      case 'add_label': {
        const created = await ctx.db
          .insertInto('label')
          .values({ project_id: project.id, name: input.name, colour: input.colour })
          .onConflict((oc) => oc.doNothing())
          .returning('id')
          .executeTakeFirst();
        if (!created) {
          throw new ToralaneError('conflict', `${project.key} already has a label with that name. Pick another name.`);
        }
        return done();
      }
      case 'update_label':
      case 'remove_label': {
        const label = await ctx.db
          .selectFrom('label')
          .select('id')
          .where('project_id', '=', project.id)
          .where('name', '=', input.label)
          .executeTakeFirst();
        if (!label) throw new ToralaneError('not_found', `Label not found in ${project.key}. Call get_project to see its labels.`);
        if (input.action === 'remove_label') {
          await ctx.db.deleteFrom('label').where('id', '=', label.id).execute();
          return done();
        }
        if (input.name) {
          const clash = await ctx.db
            .selectFrom('label')
            .select('id')
            .where('project_id', '=', project.id)
            .where('name', '=', input.name)
            .where('id', '!=', label.id)
            .executeTakeFirst();
          if (clash) throw new ToralaneError('conflict', `${project.key} already has a label with that name. Pick another name.`);
        }
        if (input.name || input.colour) {
          await ctx.db
            .updateTable('label')
            .set({ ...(input.name ? { name: input.name } : {}), ...(input.colour ? { colour: input.colour } : {}) })
            .where('id', '=', label.id)
            .execute();
        }
        return done();
      }
    }
  },
});
