import { Title } from '@solidjs/meta';
import type { RouteDefinition } from '@solidjs/router';
import { Show, createEffect, createMemo, createSignal } from 'solid-js';

import { getSession, setupAdmin } from '../lib/api';

export const route = {
  preload: () => void getSession(),
} satisfies RouteDefinition;

const PROBLEMS: Record<string, string> = {
  invalid: 'That email and password do not match an account.',
  wrong_code: 'That code is not right. Try the next code from the app, or a recovery code.',
  locked: 'Too many wrong codes. Wait 15 minutes, then try again.',
  too_many: 'Too many attempts. Wait a minute, then try again.',
};

/** Resolves to 'signed_in', to 'code_required' (the password was right; a code is the next step), or to what went wrong. */
async function signIn(email: string, password: string, code?: string): Promise<{ status: string; problem: string | null }> {
  try {
    const res = await fetch('/api/sign-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(code === undefined ? { email, password } : { email, password, code }),
    });
    const { status } = (await res.json()) as { status: string };
    if (status === 'signed_in' || status === 'code_required') return { status, problem: null };
    return { status, problem: PROBLEMS[status] ?? 'Sign-in failed. Try again.' };
  } catch {
    return { status: 'failed', problem: 'Sign-in failed. Try again.' };
  }
}

export default function Login() {
  const session = createMemo(() => getSession());
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  // Set once the password was right and the account has two-factor authentication: the second step.
  const [waiting, setWaiting] = createSignal<{ email: string; password: string } | null>(null);
  let codeField: HTMLInputElement | undefined;
  // Each step replaces the other: focus goes to the new step's first field.
  createEffect(
    () => Boolean(waiting()),
    (asking, prev) => {
      if (asking) codeField?.focus();
      else if (prev) document.getElementById('email')?.focus();
    },
  );
  const submitCode = async (e: SubmitEvent) => {
    e.preventDefault();
    const sofar = waiting();
    if (!sofar) return;
    const code = String(new FormData(e.currentTarget as HTMLFormElement).get('code') ?? '').trim();
    setBusy(true);
    setError(null);
    const { status, problem } = await signIn(sofar.email, sofar.password, code);
    if (status === 'signed_in') return window.location.assign('/');
    setBusy(false);
    setError(problem);
    // The password stopped being right meanwhile: back to the start.
    if (status === 'invalid') setWaiting(null);
    else codeField?.focus();
  };
  const back = () => {
    setError(null);
    setWaiting(null);
  };

  const submit = async (e: SubmitEvent, setup: boolean) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget as HTMLFormElement);
    const field = (name: string) => String(form.get(name) ?? '').trim();
    setBusy(true);
    setError(null);
    let problem: string | null = null;
    if (setup) {
      const created = await setupAdmin({
        username: field('username'),
        name: field('name'),
        email: field('email'),
        password: String(form.get('password') ?? ''),
      });
      if (!created.ok) problem = created.error.message;
    }
    if (!problem) {
      const outcome = await signIn(field('email'), String(form.get('password') ?? ''));
      if (outcome.status === 'code_required') {
        setBusy(false);
        setWaiting({ email: field('email'), password: String(form.get('password') ?? '') });
        return;
      }
      problem = outcome.problem;
    }
    if (problem) {
      setError(problem);
      setBusy(false);
      return;
    }
    window.location.assign('/');
  };

  return (
    <main id="main" class="mx-auto w-full max-w-sm p-6">
      <Title>Sign in - Toralane</Title>
      <Show
        when={!session().me}
        fallback={
          <p>
            You are signed in.{' '}
            <a class="text-accent underline" href="/">
              Go to projects
            </a>
          </p>
        }
      >
        <Show when={waiting()}>
          <form class="card-surface flex flex-col gap-4 p-5" onSubmit={submitCode}>
            <h1 class="text-xl font-semibold">Enter your code</h1>
            <div>
              <label class="label" for="code">
                Code from your authenticator app
              </label>
              <input
                class="field"
                id="code"
                name="code"
                required
                maxlength="20"
                autocomplete="one-time-code"
                aria-describedby="code-hint"
                ref={(el) => (codeField = el)}
              />
              <p id="code-hint" class="mt-1 text-sm text-muted">
                Or one of your recovery codes.
              </p>
            </div>
            <Show when={error()}>
              <p role="alert" class="text-sm text-danger">
                {error()}
              </p>
            </Show>
            <button class="btn btn-primary" type="submit" disabled={busy()}>
              Sign in
            </button>
            <button class="btn" type="button" onClick={back}>
              Back
            </button>
          </form>
        </Show>
        <form class="card-surface flex flex-col gap-4 p-5" hidden={Boolean(waiting())} onSubmit={(e) => submit(e, session().needsSetup)}>
          <Show when={session().needsSetup} fallback={<h1 class="text-xl font-semibold">Sign in</h1>}>
            <h1 class="text-xl font-semibold">Set up Toralane</h1>
            <p class="text-sm text-muted">
              This instance has no accounts yet. Create the first admin account; admins create every other account.
            </p>
            <div>
              <label class="label" for="username">
                Username
              </label>
              <input
                class="field"
                id="username"
                name="username"
                required
                autocomplete="username"
                pattern="[A-Za-z0-9][A-Za-z0-9_\-]{1,31}"
              />
            </div>
            <div>
              <label class="label" for="name">
                Display name
              </label>
              <input class="field" id="name" name="name" required autocomplete="name" />
            </div>
          </Show>
          <div>
            <label class="label" for="email">
              Email
            </label>
            <input class="field" id="email" name="email" type="email" required autocomplete="email" />
          </div>
          <div>
            <label class="label" for="password">
              Password
            </label>
            <input
              class="field"
              id="password"
              name="password"
              type="password"
              required
              minlength="8"
              autocomplete={session().needsSetup ? 'new-password' : 'current-password'}
            />
          </div>
          <Show when={error()}>
            <p role="alert" class="text-sm text-danger">
              {error()}
            </p>
          </Show>
          <button class="btn btn-primary" type="submit" disabled={busy()}>
            {session().needsSetup ? 'Create admin account' : 'Sign in'}
          </button>
        </form>
      </Show>
    </main>
  );
}
