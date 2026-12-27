import { describe, expect, it } from 'vitest';

import { outcome, selectedText } from './bulk';
import type { BulkResult } from './types';

const ok = (id: string) => ({ id, ok: true as const, task: { id } as never });
const no = (id: string, message = `${id} is archived.`) => ({ id, ok: false as const, error: 'validation_failed', message });
const result = (results: BulkResult['results'], warnings: string[] = []): BulkResult => ({
  results,
  changed: results.filter((r) => r.ok).length,
  failed: results.filter((r) => !r.ok).length,
  warnings,
});

describe('selectedText', () => {
  it('counts the selected tasks in words', () => {
    expect(selectedText(0)).toBe('No tasks selected');
    expect(selectedText(1)).toBe('1 task selected');
    expect(selectedText(13)).toBe('13 tasks selected');
  });
});

describe('outcome', () => {
  it('says how many tasks changed', () => {
    expect(outcome([result([ok('A-1'), ok('A-2')])], 'changed')).toEqual({ done: ['A-1', 'A-2'], failed: [], message: '2 tasks changed.' });
    expect(outcome([result([ok('A-1')])], 'archived').message).toBe('1 task archived.');
  });

  it('names the tasks that could not be changed and keeps why', () => {
    const out = outcome([result([ok('A-1'), no('A-2'), ok('A-3'), no('A-4', 'Nope.')])], 'changed');
    expect(out.message).toBe('2 tasks changed. 2 could not be changed: A-2, A-4.');
    expect(out.done).toEqual(['A-1', 'A-3']);
    expect(out.failed).toEqual([
      { id: 'A-2', message: 'A-2 is archived.' },
      { id: 'A-4', message: 'Nope.' },
    ]);
  });

  it('says so when nothing changed', () => {
    expect(outcome([result([no('A-1')])], 'archived').message).toBe('No tasks archived. 1 could not be archived: A-1.');
  });

  it('a task must get through every step: a change and then a move', () => {
    const out = outcome(
      [result([ok('A-1'), ok('A-2'), no('A-3')]), result([ok('A-1'), no('A-2', 'Needs a reason.'), no('A-3', 'Later.')])],
      'changed',
    );
    expect(out.done).toEqual(['A-1']);
    expect(out.failed).toEqual([
      { id: 'A-2', message: 'Needs a reason.' },
      { id: 'A-3', message: 'A-3 is archived.' },
    ]);
  });

  it('names five tasks at most, and counts the rest', () => {
    const out = outcome([result(Array.from({ length: 8 }, (_, i) => no(`A-${i + 1}`)))], 'changed');
    expect(out.message).toBe('No tasks changed. 8 could not be changed: A-1, A-2, A-3, A-4, A-5 and 3 more.');
  });

  it('passes warnings on', () => {
    expect(outcome([result([ok('A-1')], ['WIP limit exceeded in Doing: 3 of 2.'])], 'changed').message).toBe(
      '1 task changed. WIP limit exceeded in Doing: 3 of 2.',
    );
  });
});
