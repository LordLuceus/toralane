// Password sign-in, with the second factor in front of the session (SPEC §5.4). The page posts
// here, not to Better Auth: its own sign-in endpoint would open a session on the password alone,
// so the middleware keeps that endpoint closed to the outside and this is the only way in.
import type { Toralane } from '../core';
import type { Auth } from './auth-factory';

export const SIGN_IN_PATH = '/api/sign-in';
/** Better Auth's endpoint, reached only from here. */
export const AUTH_SIGN_IN_PATH = '/api/auth/sign-in/email';

export type SignInStatus = 'signed_in' | 'invalid' | 'code_required' | 'wrong_code' | 'locked' | 'too_many';

const json = (status: SignInStatus, code: number, headers?: Headers) => {
  const out = new Headers(headers);
  out.set('content-type', 'application/json');
  return new Response(JSON.stringify({ status }), { status: code, headers: out });
};

export async function handleSignIn(request: Request, auth: Auth, toralane: Toralane): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  let body: { email?: unknown; password?: unknown; code?: unknown };
  try {
    body = await request.json();
  } catch {
    return json('invalid', 400);
  }
  const { email, password, code } = body;
  if (typeof email !== 'string' || typeof password !== 'string' || (code !== undefined && typeof code !== 'string')) {
    return json('invalid', 400);
  }

  const check = await toralane.checkSignIn({ email, password, code });
  if (check === 'code_required') return json('code_required', 200);
  // Wrong codes are counted on the account, which stops taking codes for a while after a few.
  if (check === 'wrong_code' || check === 'locked') return json(check, check === 'locked' ? 429 : 401);

  // The password is Better Auth's to check, and the session and its cookie are its to make. The
  // request goes on with the caller's own headers: its Origin check and rate limit still apply.
  // A password already found wrong goes on too, as one that can match nothing (passwords have at
  // least 8 characters), so that Better Auth's rate limit counts every wrong guess.
  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  const res = await auth.handler(
    new Request(new URL(AUTH_SIGN_IN_PATH, request.url), {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, password: check === 'invalid' ? '-' : password }),
    }),
  );
  if (res.status === 429) return json('too_many', 429);
  if (check === 'invalid' || !res.ok) return json('invalid', 401);
  const cookies = new Headers();
  for (const cookie of res.headers.getSetCookie()) cookies.append('set-cookie', cookie);
  return json('signed_in', 200, cookies);
}
