// The server middleware chain: auth endpoints, then the external REST API
// and the MCP endpoint, then everything the framework serves (pages and
// server functions).
import type { StartMiddleware } from '@solidjs/vite-plugin';

import { auth, http, toralane } from './server/runtime';
import { AUTH_SIGN_IN_PATH, SIGN_IN_PATH, handleSignIn } from './server/sign-in';

const external: StartMiddleware = async (event, next) => {
  const { pathname } = new URL(event.request.url);
  if (pathname === SIGN_IN_PATH) return handleSignIn(event.request, auth, toralane);
  // A password alone must not open a session: signing in goes through the handler above.
  if (pathname === AUTH_SIGN_IN_PATH) return new Response(null, { status: 404 });
  if (pathname.startsWith('/api/auth/')) return auth.handler(event.request);
  return (await http.handle(event.request)) ?? next();
};

export default [external] satisfies StartMiddleware[];
