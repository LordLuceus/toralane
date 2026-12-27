// Words for a change made to several tasks at once: one phrase for the whole operation.
import type { BulkResult } from './types';

export const selectedText = (n: number) => (n === 0 ? 'No tasks selected' : `${n} ${n === 1 ? 'task' : 'tasks'} selected`);

export interface Outcome {
  /** The tasks that got through every step. */
  done: string[];
  failed: { id: string; message: string }[];
  message: string;
}

/** How many ids a spoken message names before it counts the rest: the page lists them all. */
const NAMED = 5;

/** `steps` are the answers of one or more operations over the same tasks, in the order they ran. */
export function outcome(steps: BulkResult[], verb: 'changed' | 'archived'): Outcome {
  const ids = steps[0]?.results.map((r) => r.id) ?? [];
  const failed: Outcome['failed'] = [];
  for (const id of ids) {
    const refusal = steps.flatMap((s) => s.results).find((r) => r.id === id && !r.ok);
    if (refusal && !refusal.ok) failed.push({ id, message: refusal.message });
  }
  const done = ids.filter((id) => !failed.some((f) => f.id === id));
  const parts = [done.length ? `${done.length} ${done.length === 1 ? 'task' : 'tasks'} ${verb}.` : `No tasks ${verb}.`];
  if (failed.length) {
    const named = failed.slice(0, NAMED).map((f) => f.id);
    const rest = failed.length - named.length;
    parts.push(`${failed.length} could not be ${verb}: ${named.join(', ')}${rest ? ` and ${rest} more` : ''}.`);
  }
  parts.push(...new Set(steps.flatMap((s) => s.warnings)));
  return { done, failed, message: parts.join(' ') };
}
