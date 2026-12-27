import { describe, expect, it } from 'vitest';

import { activeFilters, matches, readFilters, showing, type TaskFilters } from './filters';
import type { TaskSummary } from './types';

const task = (over: Partial<TaskSummary> = {}): TaskSummary => ({
  id: 'WEB-7',
  title: 'Fix the Login page',
  column: 'Todo',
  category: 'ready',
  assignee: 'wes',
  priority: 'high',
  labels: ['Bug', 'UI'],
  due_date: null,
  blocked_reason: null,
  version: 1,
  ...over,
});

describe('readFilters', () => {
  it('reads the filters it knows from the address and ignores everything else', () => {
    expect(readFilters({ text: ' login ', assignee: 'wes', label: 'Bug', priority: 'high', blocked: 'yes', task: 'WEB-7' })).toEqual({
      text: 'login',
      assignee: 'wes',
      label: 'Bug',
      priority: 'high',
      blocked: true,
    });
    expect(readFilters({ blocked: 'no' })).toEqual({ blocked: false });
  });

  it('drops empty and unusable values, so a mistyped address shows every task', () => {
    expect(readFilters({ text: '  ', assignee: '', priority: 'enormous', blocked: 'maybe', label: ['a', 'b'] })).toEqual({});
  });

  it('reads the former task key filter of an old address as part of the text', () => {
    expect(readFilters({ key: ' 3, 7 ' })).toEqual({ text: '3, 7' });
    expect(readFilters({ text: 'login', key: 'web-7' })).toEqual({ text: 'login web-7' });
  });
});

describe('activeFilters', () => {
  it('counts the filters in use', () => {
    expect(activeFilters({})).toBe(0);
    expect(activeFilters({ text: 'a', blocked: false })).toBe(2);
  });
});

describe('showing', () => {
  it('says how many tasks show, in one phrase', () => {
    expect(showing(3, 41, true)).toBe('Showing 3 of 41 tasks.');
    expect(showing(41, 41, false)).toBe('Showing all 41 tasks.');
    expect(showing(1, 1, false)).toBe('Showing all 1 task.');
  });

  it('says so when nothing matches', () => {
    expect(showing(0, 41, true)).toBe('No tasks match.');
  });
});

describe('matches', () => {
  const yes = (f: TaskFilters, over?: Partial<TaskSummary>) => expect(matches(task(over), f)).toBe(true);
  const no = (f: TaskFilters, over?: Partial<TaskSummary>) => expect(matches(task(over), f)).toBe(false);

  it('lets every task through when nothing is set', () => yes({}));

  it('finds every word of the text in the title, whatever the case or order', () => {
    yes({ text: 'login' });
    yes({ text: 'PAGE fix' });
    yes({ text: 'log pa' });
    no({ text: 'login signup' });
  });

  it('finds a task by its key in full or by its number alone, never by a part of it', () => {
    yes({ text: 'WEB-7' });
    yes({ text: 'web-7' });
    yes({ text: '7' });
    no({ text: 'WEB-70' });
    no({ text: '70' });
    no({ text: 'WEB' });
    no({ text: 'API-7' });
    no({ text: '7' }, { id: 'WEB-17' });
  });

  it('takes several keys, separated by spaces or commas, and shows any of them', () => {
    yes({ text: '3, 7' });
    yes({ text: 'web-3 WEB-7,9' });
    no({ text: '3, 9' });
    yes({ text: ' , ' });
  });

  it('still finds a number or a key that is written in a title', () => {
    yes({ text: '2' }, { id: 'WEB-9', title: 'Fix 2 bugs' });
    yes({ text: '2 fix' }, { id: 'WEB-9', title: 'Fix 2 bugs' });
    yes({ text: 'web-3' }, { id: 'WEB-9', title: 'Follow up on WEB-3' });
    no({ text: '2 3' }, { id: 'WEB-9', title: 'Fix 2 bugs' });
  });

  it('wants the other words in the title of a task found by its key', () => {
    yes({ text: 'login 7' });
    yes({ text: '3 7 login' });
    no({ text: 'signup 7' });
  });

  it('matches the assignee by username, and "none" means unassigned', () => {
    yes({ assignee: 'wes' });
    no({ assignee: 'rita' });
    no({ assignee: 'none' });
    yes({ assignee: 'none' }, { assignee: null });
  });

  it('matches one label, whatever its case', () => {
    yes({ label: 'bug' });
    no({ label: 'Docs' });
  });

  it('matches the priority exactly, including none', () => {
    yes({ priority: 'high' });
    no({ priority: 'none' });
    yes({ priority: 'none' }, { priority: 'none' });
  });

  it('blocked means sitting in a blocked column', () => {
    no({ blocked: true });
    yes({ blocked: false });
    yes({ blocked: true }, { category: 'blocked', blocked_reason: 'Vendor' });
    no({ blocked: false }, { category: 'blocked', blocked_reason: 'Vendor' });
  });

  it('needs every filter to match', () => {
    yes({ text: 'login', assignee: 'wes', label: 'UI', priority: 'high', blocked: false });
    no({ text: 'login', assignee: 'wes', label: 'UI', priority: 'low', blocked: false });
  });
});
