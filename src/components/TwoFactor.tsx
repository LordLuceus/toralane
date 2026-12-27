// Two-factor authentication for your own account: its state, the setup with an authenticator
// app, and the recovery codes. Shown on its own page, and in place of every page to an admin
// who has yet to turn it on (`gate`).
import { For, Match, Show, Switch, createEffect, createMemo, createSignal } from 'solid-js';
import { renderSVG } from 'uqr';

import { getTwoFactor } from '../lib/api';
import { setShowingCodes } from '../lib/gate';
import { twoFactor } from '../lib/mutations';
import { useAnnounce } from './announcer';
import { useConfirm } from './confirm';

type View = { kind: 'state' } | { kind: 'setup'; secret: string; uri: string } | { kind: 'codes'; codes: string[] };

/** Server messages name the field first ("code: that is not…"); next to the field that is noise. */
const sentence = (message: string) => {
  const text = message.replace(/^[a-z_]+: /, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const left = (n: number) => `${n} recovery ${n === 1 ? 'code' : 'codes'} left.`;

export function TwoFactor(props: { gate?: boolean }) {
  const announce = useAnnounce();
  const confirm = useConfirm();
  const result = createMemo(() => getTwoFactor());
  const state = () => {
    const r = result();
    return r?.ok ? r.data : undefined;
  };
  const [view, setView] = createSignal<View>({ kind: 'state' });
  const [problem, setProblem] = createSignal<string | null>(null);
  const setup = () => {
    const v = view();
    return v.kind === 'setup' ? v : undefined;
  };
  const codes = () => {
    const v = view();
    return v.kind === 'codes' ? v.codes : [];
  };

  let heading: HTMLHeadingElement | undefined;
  let setupHeading: HTMLHeadingElement | undefined;
  let codesHeading: HTMLHeadingElement | undefined;
  let codeField: HTMLInputElement | undefined;
  // Each step replaces the one before, so focus goes to the new step's heading; leaving a step
  // puts it back on the button that began it, or on the page's heading if that is gone.
  createEffect(
    () => view().kind,
    (kind, prev) => {
      if (kind === 'setup') setupHeading?.focus();
      else if (kind === 'codes') codesHeading?.focus();
      else if (prev === 'setup') (document.getElementById('tf-start') ?? heading)?.focus();
      else if (prev === 'codes') heading?.focus();
    },
  );
  // Turning it off removes the form that did it.
  createEffect(
    () => state()?.on,
    (on, prev) => {
      if (prev === true && on === false) heading?.focus();
    },
  );

  const start = async (current_password?: string) => {
    const res = await twoFactor(current_password ? { action: 'start', current_password } : { action: 'start' });
    if (res.ok && res.data.secret && res.data.uri) {
      setProblem(null);
      setView({ kind: 'setup', secret: res.data.secret, uri: res.data.uri });
    } else if (!res.ok) announce(res.error.message, 'error');
    return res.ok;
  };
  const confirmCode = async (e: SubmitEvent) => {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget as HTMLFormElement).get('code') ?? '').trim();
    if (props.gate) setShowingCodes(true);
    const res = await twoFactor({ action: 'confirm', code });
    if (res.ok && res.data.recovery_codes) {
      setView({ kind: 'codes', codes: res.data.recovery_codes });
      announce('Two-factor authentication is on.');
      return;
    }
    setShowingCodes(false);
    setProblem(res.ok ? 'That did not work. Try again.' : sentence(res.error.message));
    codeField?.focus();
  };
  const withPassword = async (e: SubmitEvent) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const current_password = String(new FormData(form).get('current') ?? '');
    if ((e.submitter as HTMLButtonElement | null)?.value === 'off') {
      const res = await twoFactor({ action: 'disable', current_password });
      if (res.ok) announce('Two-factor authentication is off.');
      else announce(res.error.message, 'error');
    } else if (await start(current_password)) form.reset();
  };
  const newCodes = async () => {
    const sure = await confirm({
      title: 'Replace your recovery codes?',
      consequence: 'The recovery codes you have now stop working. The new ones are shown once.',
      action: 'Replace codes',
    });
    if (!sure) return;
    const res = await twoFactor({ action: 'new_recovery_codes' });
    if (res.ok && res.data.recovery_codes) {
      setView({ kind: 'codes', codes: res.data.recovery_codes });
      announce('New recovery codes made. The old ones no longer work.');
    } else if (!res.ok) announce(res.error.message, 'error');
  };
  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      announce(done);
    } catch {
      announce('Copying is not allowed in this browser. Select the text and copy it instead.', 'error');
    }
  };
  const leaveCodes = () => {
    // An admin who has just finished the required setup gets the page they asked for, loaded afresh.
    if (props.gate) window.location.reload();
    else setView({ kind: 'state' });
  };

  return (
    <>
      <h1 class="text-2xl font-semibold" tabindex="-1" ref={(el) => (heading = el)}>
        Two-factor authentication
      </h1>
      <Switch>
        <Match when={view().kind === 'state'}>
          <Show when={props.gate}>
            <p class="mt-3 font-medium">Admins must turn on two-factor authentication. Set it up to continue.</p>
          </Show>
          <p class="mt-3">{state()?.on ? 'Two-factor authentication is on.' : 'Two-factor authentication is off.'}</p>
          <p class="mt-1 text-sm text-muted">
            When it is on, signing in asks for a code from an authenticator app on your phone or computer after your password. Tokens for
            agents and scripts are not affected.
          </p>
          <Show
            when={state()?.on}
            fallback={
              <button id="tf-start" type="button" class="btn btn-primary mt-4" onClick={() => void start()}>
                Set up two-factor authentication
              </button>
            }
          >
            <section class="mt-8">
              <h2 class="text-lg font-semibold">Recovery codes</h2>
              <p class="mt-1">{left(state()?.recovery_codes_left ?? 0)}</p>
              <p class="mt-1 text-sm text-muted">
                Each recovery code works once in place of a code from the app, for when you don't have your device. Making new ones stops
                the old ones working.
              </p>
              <button type="button" class="btn mt-3" onClick={newCodes}>
                New recovery codes
              </button>
            </section>
            <section class="mt-8">
              <h2 class="text-lg font-semibold">{state()?.required ? 'Change device' : 'Change device or turn off'}</h2>
              <p class="mt-1 text-sm text-muted">
                Both need your password. Setting up on a new device gives a new setup key and new recovery codes; the old device keeps
                working until the new one is confirmed.
              </p>
              <Show when={state()?.required}>
                <p class="mt-1 text-sm text-muted">Admins must keep two-factor authentication on.</p>
              </Show>
              <form class="mt-3 flex flex-col gap-3" onSubmit={withPassword}>
                <div class="max-w-sm">
                  <label class="label" for="tf-current">
                    Current password
                  </label>
                  <input class="field" id="tf-current" name="current" type="password" required autocomplete="current-password" />
                </div>
                <div class="flex flex-wrap gap-2">
                  <button class="btn" type="submit" value="new">
                    Set up on a new device
                  </button>
                  <Show when={!state()?.required}>
                    <button class="btn btn-danger" type="submit" value="off">
                      Turn off two-factor authentication
                    </button>
                  </Show>
                </div>
              </form>
            </section>
          </Show>
        </Match>
        <Match when={setup()}>
          {(s) => (
            <section class="mt-6">
              <h2 class="text-lg font-semibold" tabindex="-1" ref={(el) => (setupHeading = el)}>
                Set up your authenticator app
              </h2>
              <p class="mt-1 text-sm text-muted">
                Add an account in your authenticator app, either by scanning the QR code or by typing the setup key. Then enter the
                six-digit code the app shows. Nothing changes until you do.
              </p>
              <img
                class="mt-3 size-48 rounded border border-line"
                alt="QR code of the setup key"
                src={`data:image/svg+xml,${encodeURIComponent(renderSVG(s().uri, { border: 2 }))}`}
              />
              <div class="mt-3 max-w-md">
                <label class="label" for="tf-key">
                  Setup key
                </label>
                {/* On a phone the button goes below, so the whole key can be read. */}
                <div class="flex flex-wrap gap-2 sm:flex-nowrap">
                  <input class="field font-mono max-sm:basis-full" id="tf-key" readonly value={s().secret} />
                  <button type="button" class="btn shrink-0" onClick={() => copy(s().secret, 'Setup key copied.')}>
                    Copy setup key
                  </button>
                </div>
              </div>
              <form class="mt-4 flex max-w-md flex-col gap-3" onSubmit={confirmCode}>
                <div>
                  <label class="label" for="tf-code">
                    Code from the app
                  </label>
                  <input
                    class="field"
                    id="tf-code"
                    name="code"
                    required
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    maxlength="20"
                    ref={(el) => (codeField = el)}
                  />
                </div>
                <Show when={problem()}>
                  <p role="alert" class="text-sm text-danger">
                    {problem()}
                  </p>
                </Show>
                <div class="flex flex-wrap gap-2">
                  <button class="btn btn-primary" type="submit">
                    Turn on two-factor authentication
                  </button>
                  <button class="btn" type="button" onClick={() => setView({ kind: 'state' })}>
                    Cancel
                  </button>
                </div>
              </form>
            </section>
          )}
        </Match>
        <Match when={view().kind === 'codes'}>
          <section class="mt-6">
            <h2 class="text-lg font-semibold" tabindex="-1" ref={(el) => (codesHeading = el)}>
              Recovery codes
            </h2>
            <p class="mt-1 text-sm text-muted">
              Each of these codes works once in place of a code from the app, for when you don't have your device. They are shown only this
              once: keep them somewhere safe, such as a password manager.
            </p>
            <ul class="mt-3 grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 font-mono">
              <For each={codes()}>{(code) => <li>{code}</li>}</For>
            </ul>
            <div class="mt-4 flex flex-wrap gap-2">
              <button type="button" class="btn" onClick={() => copy(codes().join('\n'), 'Recovery codes copied.')}>
                Copy recovery codes
              </button>
              <button type="button" class="btn btn-primary" onClick={leaveCodes}>
                {props.gate ? 'Continue' : 'Done'}
              </button>
            </div>
          </section>
        </Match>
      </Switch>
    </>
  );
}
