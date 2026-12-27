// Admins must have two-factor authentication (SPEC §5.4). Until an admin's is on, the app shows
// its setup in place of every page.
import { createSignal } from 'solid-js';

import type { WhoAmI } from './types';

/**
 * Set once the setup has turned it on, so the recovery codes stay on screen until the admin has
 * them: the session would otherwise open the app underneath. Leaving the codes reloads the page.
 */
export const [showingCodes, setShowingCodes] = createSignal(false);

export const mustSetUpTwoFactor = (me: WhoAmI | null | undefined) =>
  Boolean(me?.two_factor.required && (!me.two_factor.on || showingCodes()));
