// Result shapes of the service-layer operations the UI uses, inferred from
// the operations themselves (type-only: nothing from core reaches the bundle).
import type { whoami, createToken, listTokens } from '../core/operations/accounts';
import type { getProject, listProjects } from '../core/operations/projects';
import type { getReleaseNotes } from '../core/operations/releases';
import type { createTask, getBoard, getTask } from '../core/operations/tasks';

type Out<T extends { handler: (...args: never[]) => Promise<unknown> }> = Awaited<ReturnType<T['handler']>>;

export type WhoAmI = Out<typeof whoami>;
export type ProjectList = Out<typeof listProjects>;
export type ProjectDetail = Out<typeof getProject>;
export type ReleaseNotes = Out<typeof getReleaseNotes>;
export type Release = ReleaseNotes['releases'][number];
export interface AccountRow {
  username: string;
  name: string;
  email: string | null;
  role: 'admin' | 'manager' | 'member';
  is_agent: boolean;
  active: boolean;
  grants: { project: string; level: 'read' | 'write' }[];
}
export interface AccountList {
  accounts: AccountRow[];
  /** Every account that matches the filters, not only this page. */
  total: number;
  /** How many matching accounts come before this page. */
  offset: number;
  next_cursor: string | null;
  previous_cursor: string | null;
}
export interface AccountFilters {
  text?: string;
  role?: string;
  is_agent?: boolean;
  active?: boolean;
  cursor?: string;
}
export interface SearchFilters {
  text?: string;
  project?: string;
  column?: string;
  category?: string;
  assignee?: string;
  label?: string;
  priority?: string;
  updated_since?: string;
  include_archived?: boolean;
  page?: number;
}
export interface SearchResults {
  tasks: TaskDetail[];
  total: number;
  page: number | null;
  pages: number;
  next_cursor: string | null;
}
export type BoardData = Out<typeof getBoard>;
export type BoardColumn = BoardData['columns'][number];
export type TaskSummary = BoardColumn['tasks'][number];
export type TaskDetail = Out<typeof getTask>;
export type TaskWriteResult = Out<typeof createTask>;
export type TokenList = Out<typeof listTokens>;
export type TokenCreated = Out<typeof createToken>;
export type Category = BoardColumn['category'];

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export const LABEL_COLOURS = ['grey', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'] as const;
export const CATEGORIES = ['backlog', 'ready', 'active', 'blocked', 'review', 'done', 'cancelled'] as const;
export const ROLES = ['admin', 'manager', 'member'] as const;
