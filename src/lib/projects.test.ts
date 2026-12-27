import { describe, expect, it } from 'vitest';

import { matchesProject, showingProjects } from './projects';

describe('matchesProject', () => {
  const site = { key: 'SITE', name: 'Web shop 100%' };
  it('finds every word in the name or the key, whatever the case', () => {
    expect(matchesProject(site, 'web')).toBe(true);
    expect(matchesProject(site, 'SHOP site')).toBe(true);
    expect(matchesProject(site, ' sit ')).toBe(true);
    expect(matchesProject(site, 'shop mobile')).toBe(false);
    expect(matchesProject(site, '%')).toBe(true);
    expect(matchesProject(site, '_')).toBe(false);
  });
  it('lets everything through with no text', () => {
    expect(matchesProject(site, '')).toBe(true);
    expect(matchesProject(site, '   ')).toBe(true);
    expect(matchesProject(site, undefined)).toBe(true);
  });
});

describe('showingProjects', () => {
  it('says how many projects show, in one phrase', () => {
    expect(showingProjects(2, 14, true)).toBe('Showing 2 of 14 projects.');
    expect(showingProjects(0, 14, true)).toBe('No projects match.');
    expect(showingProjects(14, 14, false)).toBe('Showing all 14 projects.');
    expect(showingProjects(1, 1, false)).toBe('Showing all 1 project.');
  });
});
