// The filters of a project's board and list. They live in the address (`?assignee=wes&label=Bug`),
// so a filtered view can be reloaded, bookmarked and shared, and they are applied in the browser
// to the tasks the page already holds.
import { PRIORITIES, type TaskSummary } from './types';

export interface TaskFilters {
  /**
   * What the search box holds: words that must all be in the title, and task keys, in full
   * ("WEB-12") or by number ("12"), which find those tasks. Separated by spaces or commas.
   */
  text?: string;
  /** A username, or "none" for unassigned tasks. */
  assignee?: string;
  label?: string;
  priority?: string;
  /** Whether the task sits in a blocked column. */
  blocked?: boolean;
}

export const FILTER_FIELDS = ['text', 'assignee', 'label', 'priority', 'blocked'] as const;

/** The filters in an address's query. Values that mean nothing are dropped. */
export function readFilters(params: Record<string, string | string[] | undefined>): TaskFilters {
  const one = (name: string) => {
    const v = params[name];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const out: TaskFilters = {};
  // `key` was a filter of its own before the search box took task keys: old addresses still work.
  const text = [one('text'), one('key')].filter(Boolean).join(' ');
  if (text) out.text = text;
  if (one('assignee')) out.assignee = one('assignee');
  if (one('label')) out.label = one('label');
  const priority = one('priority');
  if (priority && (PRIORITIES as readonly string[]).includes(priority)) out.priority = priority;
  if (one('blocked') === 'yes') out.blocked = true;
  if (one('blocked') === 'no') out.blocked = false;
  return out;
}

export const activeFilters = (f: TaskFilters) => Object.keys(f).length;

/** How many of them are in the Filters panel: all but the search box's text. */
export const panelFilters = (f: TaskFilters) => activeFilters(f) - (f.text ? 1 : 0);

export function showing(shown: number, total: number, filtering: boolean) {
  if (!filtering) return `Showing all ${total} ${total === 1 ? 'task' : 'tasks'}.`;
  return shown ? `Showing ${shown} of ${total} tasks.` : 'No tasks match.';
}

const KEY_OR_NUMBER = /^(?:[a-z][a-z0-9]{1,9}-)?[1-9][0-9]*$/;

function matchesText(task: TaskSummary, text: string): boolean {
  const title = task.title.toLowerCase();
  const id = task.id.toLowerCase();
  const number = id.slice(id.lastIndexOf('-') + 1);
  const words = text
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  const keys = words.filter((word) => KEY_OR_NUMBER.test(word));
  if (!words.every((word) => keys.includes(word) || title.includes(word))) return false;
  // A whole key or a whole number: "1" must not also show 10 to 19. Several keys show any of
  // those tasks. A title can hold a number or a key too ("Fix 2 bugs"), and then it must hold them all.
  return !keys.length || keys.some((k) => k === id || k === number) || keys.every((k) => title.includes(k));
}

export function matches(task: TaskSummary, f: TaskFilters): boolean {
  if (f.text && !matchesText(task, f.text)) return false;
  if (f.assignee && (f.assignee === 'none' ? task.assignee !== null : task.assignee !== f.assignee)) return false;
  if (f.label && !task.labels.some((l) => l.toLowerCase() === f.label!.toLowerCase())) return false;
  if (f.priority && task.priority !== f.priority) return false;
  if (f.blocked !== undefined && (task.category === 'blocked') !== f.blocked) return false;
  return true;
}
