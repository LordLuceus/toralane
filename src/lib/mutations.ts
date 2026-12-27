// Client-side writes. Each server function is wrapped in a Solid `action`:
// that is what makes the router treat the call as a mutation, so the
// response carries the refreshed page data (single flight) and every query
// on screen is revalidated in the same transition.
import { action } from 'solid-js';

import * as api from './api';
import type { Result } from './api';

/** Server function arguments are JSON: drop `undefined` fields rather than sending them. */
function compact<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** Calls a server function; a network or server failure becomes an error result instead of an exception. */
export async function attempt<A extends unknown[], T>(fn: (...args: A) => Promise<Result<T>>, ...args: A): Promise<Result<T>> {
  try {
    return await fn(...(args.map(compact) as A));
  } catch (e) {
    console.error(e);
    return { ok: false, error: { error: 'unavailable', message: 'The server could not be reached. Check your connection and try again.' } };
  }
}

function mutation<A extends unknown[], T>(fn: (...args: A) => Promise<Result<T>>): (...args: A) => Promise<Result<T>> {
  return action(function* (...args: A) {
    return (yield attempt(fn, ...args)) as Result<T>;
  }) as (...args: A) => Promise<Result<T>>;
}

export const createProject = mutation(api.createProject);
export const manageProject = mutation(api.manageProject);
export const manageAccess = mutation(api.manageAccess);
export const changePassword = mutation(api.changePassword);
export const twoFactor = mutation(api.manageTwoFactor);
export const updateProfile = mutation(api.updateProfile);
export const createTask = mutation(api.createTask);
export const updateTask = mutation(api.updateTask);
export const moveTask = mutation(api.moveTask);
export const archiveTask = mutation(api.archiveTask);
export const changeTasks = mutation(api.changeTasks);
export const restoreTask = mutation(api.restoreTask);
export const addComment = mutation(api.addComment);
export const editComment = mutation(api.editComment);
export const deleteComment = mutation(api.deleteComment);
export const createToken = mutation(api.createToken);
export const revokeToken = mutation(api.revokeToken);
export const markReleaseSeen = mutation(api.markReleaseSeen);
