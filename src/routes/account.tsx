import { Title } from '@solidjs/meta';
import type { RouteDefinition } from '@solidjs/router';
import { Show, createMemo } from 'solid-js';

import { NameAndEmail } from '../components/NameAndEmail';
import { Tokens } from '../components/Tokens';
import { useAnnounce } from '../components/announcer';
import { getReleaseNotes, getSession, getTokens, getTwoFactor } from '../lib/api';
import { changePassword } from '../lib/mutations';

export const route = {
  preload: () => {
    void getSession();
    void getTokens();
    void getTwoFactor();
    void getReleaseNotes();
  },
} satisfies RouteDefinition;

function ChangePassword() {
  const announce = useAnnounce();
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const formEl = e.currentTarget as HTMLFormElement;
    const form = new FormData(formEl);
    const next = String(form.get('new') ?? '');
    if (next !== String(form.get('repeat') ?? '')) {
      announce('The new password and its repeat are not the same. Nothing was changed.', 'error');
      formEl.querySelector<HTMLInputElement>('#cp-repeat')?.focus();
      return;
    }
    const res = await changePassword({ current_password: String(form.get('current') ?? ''), new_password: next });
    if (res.ok) {
      formEl.reset();
      announce('Password changed. Other browsers signed in to this account have been signed out.');
    } else {
      announce(res.error.message, 'error');
    }
  };
  return (
    <section class="mt-8">
      <h2 class="text-lg font-semibold">Password</h2>
      <p class="mt-1 text-sm text-muted">
        Changing it signs this account out of other browsers. This browser stays signed in, and tokens keep working.
      </p>
      <form class="mt-3 flex max-w-sm flex-col gap-3" onSubmit={submit}>
        <div>
          <label class="label" for="cp-current">
            Current password
          </label>
          <input class="field" id="cp-current" name="current" type="password" required autocomplete="current-password" />
        </div>
        <div>
          <label class="label" for="cp-new">
            New password (at least 8 characters)
          </label>
          <input class="field" id="cp-new" name="new" type="password" required minlength="8" maxlength="200" autocomplete="new-password" />
        </div>
        <div>
          <label class="label" for="cp-repeat">
            Repeat new password
          </label>
          <input
            class="field"
            id="cp-repeat"
            name="repeat"
            type="password"
            required
            minlength="8"
            maxlength="200"
            autocomplete="new-password"
          />
        </div>
        <div>
          <button class="btn btn-primary" type="submit">
            Change password
          </button>
        </div>
      </form>
    </section>
  );
}

export default function Account() {
  const session = createMemo(() => getSession());
  const notes = createMemo(() => getReleaseNotes());
  const twoFactor = createMemo(() => getTwoFactor());
  const twoFactorNow = () => {
    const r = twoFactor();
    if (!r?.ok) return '';
    const n = r.data.recovery_codes_left;
    return r.data.on ? `On. ${n} recovery ${n === 1 ? 'code' : 'codes'} left.` : 'Off.';
  };
  const version = () => {
    const r = notes();
    return r?.ok ? r.data.version : '';
  };
  return (
    <main id="main" class="mx-auto w-full max-w-3xl p-6">
      <Title>Account - Toralane</Title>
      <h1 class="text-2xl font-semibold">Account</h1>
      <Show when={session().me}>
        {(me) => (
          <p class="mt-1 text-muted">
            {me().name} · @{me().username} · {me().role}
          </p>
        )}
      </Show>
      <Show when={session().me}>
        {(me) => (
          <section class="mt-8">
            <h2 class="text-lg font-semibold">Name and email</h2>
            <p class="mt-1 text-sm text-muted">
              You sign in with your email. Changing it signs this account out of other browsers; this browser stays signed in.
            </p>
            <NameAndEmail account={me()} self />
          </section>
        )}
      </Show>
      <ChangePassword />
      <section class="mt-8">
        <h2 class="text-lg font-semibold">Two-factor authentication</h2>
        <p class="mt-1 text-sm text-muted">Signing in can ask for a code from an authenticator app after your password.</p>
        <p class="mt-2">{twoFactorNow()}</p>
        <p class="mt-1">
          <a class="text-accent underline" href="/two-factor">
            Manage two-factor authentication
          </a>
        </p>
      </section>
      <section class="mt-8">
        <h2 class="text-lg font-semibold">Personal access tokens</h2>
        <p class="mt-1 text-sm text-muted">
          Tokens let agents and scripts act as this account over MCP (<code>/mcp</code>) and the REST API (<code>/api/v1</code>). A token
          carries this account's full permissions.
        </p>
        <Tokens />
      </section>
      <section class="mt-8">
        <h2 class="text-lg font-semibold">About Toralane</h2>
        <p class="mt-1 text-sm">
          {`Version ${version()}. `}
          <a class="text-accent underline" href="/whats-new">
            What's new
          </a>
        </p>
      </section>
    </main>
  );
}
