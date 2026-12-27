// The web UI's data layer: server functions over the service layer. Each
// one authenticates the browser session and passes the account on; none
// contains permission logic of its own (SPEC §7).
import { query } from '@solidjs/router';
import { getRequestEvent, redirect } from '@solidjs/web';

import { ToralaneError } from '../core/errors';
import { toralane, sessionCaller } from '../server/runtime';
import type {
  AccountFilters,
  AccountList,
  AccountRow,
  BoardData,
  ProjectDetail,
  ProjectList,
  ReleaseNotes,
  SearchFilters,
  SearchResults,
  TaskDetail,
  TaskWriteResult,
  BulkChange,
  BulkResult,
  TokenCreated,
  TokenList,
  WhoAmI,
} from './types';

export type Result<T> = { ok: true; data: T } | { ok: false; error: { error: string; message: string; current?: unknown } };

/** Runs an operation as the signed-in account. Service errors come back as values so the UI can show them. */
async function call<T>(op: string, input: unknown = {}): Promise<Result<T>> {
  const caller = await sessionCaller(getRequestEvent()!.request);
  if (!caller) throw redirect('/login');
  try {
    return { ok: true, data: (await toralane.execute(caller, op, input)) as T };
  } catch (e) {
    if (e instanceof ToralaneError) return { ok: false, error: e.toJSON() };
    throw e;
  }
}

// --- Session ------------------------------------------------------------------

/** The signed-in account, or null, and the release notes it has yet to be shown. Never redirects: the shell uses it on every page. */
export const getSession = query(async () => {
  'use server';
  const caller = await sessionCaller(getRequestEvent()!.request);
  if (!caller) return { me: null, needsSetup: await toralane.needsSetup(), whatsNew: null };
  const me = (await toralane.execute(caller, 'whoami', {})) as WhoAmI;
  // The newest release's notes, until this account has been shown them (components/WhatsNew.tsx).
  return { me, needsSetup: false, whatsNew: await toralane.unseenRelease(caller) };
}, 'session');

/** First-run setup: creates the first admin account. */
export async function setupAdmin(input: { username: string; name: string; email: string; password: string }): Promise<Result<true>> {
  'use server';
  try {
    await toralane.bootstrapAdmin(input);
    return { ok: true, data: true };
  } catch (e) {
    if (e instanceof ToralaneError) return { ok: false, error: e.toJSON() };
    throw e;
  }
}

/** Records that the signed-in account has been shown the running version's notes. */
export async function markReleaseSeen(): Promise<Result<true>> {
  'use server';
  const caller = await sessionCaller(getRequestEvent()!.request);
  if (!caller) throw redirect('/login');
  await toralane.markReleaseSeen(caller);
  return { ok: true, data: true };
}

// --- Reads ----------------------------------------------------------------------

export const getReleaseNotes = query(async () => {
  'use server';
  return call<ReleaseNotes>('get_release_notes');
}, 'release-notes');

export const getProjects = query(async () => {
  'use server';
  return call<ProjectList>('list_projects', { limit: 100 });
}, 'projects');

/** Archived projects the caller could restore (always empty for members). */
export const getArchivedProjects = query(async () => {
  'use server';
  const res = await call<ProjectList>('list_projects', { limit: 100, include_archived: true });
  if (res.ok) res.data.projects = res.data.projects.filter((p) => p.archived);
  return res;
}, 'archived-projects');

export const getBoard = query(async (project: string) => {
  'use server';
  return call<BoardData>('get_board', { project });
}, 'board');

export const getTask = query(async (task: string) => {
  'use server';
  return call<TaskDetail>('get_task', { task });
}, 'task');

/** The caller's tokens, or (for admins) another account's. */
export const getTokens = query(async (username?: string) => {
  'use server';
  return call<TokenList>('list_tokens', username ? { username } : {});
}, 'tokens');

export const getProject = query(async (project: string) => {
  'use server';
  return call<ProjectDetail>('get_project', { project });
}, 'project');

export const getAccounts = query(async (filters: AccountFilters) => {
  'use server';
  return call<AccountList>('manage_access', { ...filters, action: 'list_accounts' });
}, 'accounts');

export const getAccount = query(async (username: string) => {
  'use server';
  return call<{ account: AccountRow }>('manage_access', { action: 'get_account', username });
}, 'account');

/** How many search results the web UI shows on a page. */
export const PAGE_SIZE = 50;

export const searchTasks = query(async (filters: SearchFilters) => {
  'use server';
  return call<SearchResults>('search_tasks', { ...filters, detail: 'full', limit: PAGE_SIZE });
}, 'search');

// --- Writes ---------------------------------------------------------------------

export async function createProject(input: { key: string; name: string; description?: string }) {
  'use server';
  return call<{ key: string }>('manage_project', { action: 'create_project', ...input });
}

/** Project configuration: details, columns and labels. `action` is one of manage_project's actions. */
export async function manageProject(input: { action: string; project: string } & Record<string, unknown>) {
  'use server';
  return call<unknown>('manage_project', input);
}

/** Accounts, roles and grants (admin). `action` is one of manage_access's actions. */
export async function manageAccess(input: { action: string } & Record<string, unknown>) {
  'use server';
  return call<unknown>('manage_access', input);
}

export async function updateProfile(input: { name?: string; email?: string; current_password?: string }) {
  'use server';
  return call<{ account: { name: string; email: string | null }; signed_out: boolean }>('update_profile', input);
}

/** Whether two-factor authentication is on for the signed-in account, and how many recovery codes are left. */
export const getTwoFactor = query(async () => {
  'use server';
  return call<{ on: boolean; required: boolean; recovery_codes_left: number }>('manage_two_factor', { action: 'status' });
}, 'two-factor');

export async function manageTwoFactor(input: { action: string; current_password?: string; code?: string }) {
  'use server';
  return call<{ secret?: string; uri?: string; recovery_codes?: string[] }>('manage_two_factor', input);
}

export async function changePassword(input: { current_password: string; new_password: string }) {
  'use server';
  return call<{ changed: true }>('change_password', input);
}

export async function createTask(input: { project: string; title: string; column?: string; blocked_reason?: string }) {
  'use server';
  return call<TaskWriteResult>('create_task', input);
}

export async function updateTask(input: {
  task: string;
  title?: string;
  description?: string;
  assignee?: string | null;
  labels?: string[];
  priority?: string;
  due_date?: string | null;
}) {
  'use server';
  return call<TaskWriteResult>('update_task', input);
}

export async function moveTask(input: {
  task: string;
  column: string;
  position?: 'top' | 'bottom';
  before?: string;
  after?: string;
  blocked_reason?: string;
}) {
  'use server';
  return call<TaskWriteResult>('move_task', input);
}

export async function archiveTask(task: string) {
  'use server';
  return call<TaskWriteResult>('archive_task', { task });
}

/** Changes, moves or archives several tasks. Each step answers for every task; a refused task does not stop the others. */
export async function changeTasks(input: BulkChange): Promise<Result<BulkResult[]>> {
  'use server';
  const steps: [string, Record<string, unknown>][] = [];
  if (input.patch) steps.push(['update_task', { ...input.patch, tasks: input.tasks }]);
  if (input.move) steps.push(['move_task', { ...input.move, tasks: input.tasks }]);
  if (input.archive) steps.push(['archive_task', { tasks: input.tasks }]);
  const out: BulkResult[] = [];
  for (const [op, opInput] of steps) {
    const res = await call<BulkResult>(op, opInput);
    if (!res.ok) return res;
    out.push(res.data);
  }
  return { ok: true, data: out };
}

export async function restoreTask(task: string) {
  'use server';
  return call<TaskWriteResult>('restore_task', { task });
}

export async function addComment(input: { task: string; body: string }) {
  'use server';
  return call<unknown>('add_comment', input);
}

export async function editComment(input: { comment: string; body: string }) {
  'use server';
  return call<unknown>('edit_comment', input);
}

export async function deleteComment(comment: string) {
  'use server';
  return call<unknown>('delete_comment', { comment });
}

export async function createToken(input: { name: string; username?: string; expires_in_days?: number }) {
  'use server';
  return call<TokenCreated>('create_token', input);
}

export async function revokeToken(id: string) {
  'use server';
  return call<unknown>('revoke_token', { id });
}
