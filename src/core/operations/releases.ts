import { z } from 'zod';

import { CURRENT_VERSION, RELEASES, releasesSince, versionInput } from '../releases';
import { READ, defineOperation } from '../types';

export const getReleaseNotes = defineOperation({
  name: 'get_release_notes',
  title: 'Release notes',
  description:
    'Return the version of Toralane that is running (`version`) and what changed in each version, newest first. ' +
    'Pass `since` to get only the versions after the one you last saw; an empty list means nothing has changed since then.',
  access: 'any',
  hints: READ,
  mcp: true,
  beforeTwoFactor: true,
  input: z.strictObject({
    since: versionInput.optional().describe('Only versions newer than this one, e.g. 0.1.0'),
  }),
  async handler(_ctx, input) {
    return { version: CURRENT_VERSION, releases: input.since ? releasesSince(input.since) : RELEASES };
  },
});
