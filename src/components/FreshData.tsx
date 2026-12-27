import { revalidate, useBeforeLeave } from '@solidjs/router';

import { getProjects, getReleaseNotes, getSession, getTwoFactor } from '../lib/api';

/**
 * Queries read by more than one page. The router reuses a cached query, however old, while anything
 * on screen reads it, and the page being left still counts: without this, going from People to
 * Projects would show the project list as it was when People loaded.
 */
const SHARED = [getSession.key, getProjects.key, getReleaseNotes.key, getTwoFactor.key];

/** Makes every page show current data when you switch to it. Renders nothing. */
export function FreshData() {
  useBeforeLeave((e) => {
    // Back and Forward (a number of steps) reuse any cached page for minutes, so drop everything.
    if (typeof e.to === 'number') void revalidate();
    // A change within the page, such as opening a task, is not a switch.
    else if (new URL(e.to, window.location.origin).pathname !== e.from.pathname) void revalidate(SHARED);
  });
  return null;
}
