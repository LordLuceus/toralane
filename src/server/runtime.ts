// Process-wide wiring: one connection pool shared by the service layer and
// Better Auth, and the HTTP adapters built on them.
import 'server-only';
import { env } from 'virtual:solid-env/server';

import { createToralane, type Caller } from '../core';
import { createDb } from '../core/db/client';
import { createAuth, credentialsPort } from './auth-factory';
import { createHttp } from './http';

const { db } = createDb(env.DATABASE_URL);
const trustedOrigins = env.TRUSTED_ORIGINS.split(',')
  .map((o) => o.trim())
  .filter(Boolean);
export const auth = createAuth({ db, secret: env.BETTER_AUTH_SECRET, baseURL: env.APP_URL, trustedOrigins });
export const toralane = createToralane({ db, credentials: credentialsPort(auth), secretKey: env.BETTER_AUTH_SECRET });

/** The caller behind a browser session cookie, or null. */
export async function sessionCaller(request: Request): Promise<Caller | null> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return null;
  return toralane.callerForAuthUser(session.user.id, { kind: 'web', name: 'web UI', session: session.session.token });
}

export const http = createHttp({ toralane, appUrl: env.APP_URL });
