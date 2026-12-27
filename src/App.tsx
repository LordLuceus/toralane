import { Title } from '@solidjs/meta';
import { Loading, Show, createMemo, type ParentProps } from 'solid-js';

import { Announcer } from './components/announcer';
import { ConfirmProvider } from './components/confirm';
import { FreshData } from './components/FreshData';
import { WhatsNew } from './components/WhatsNew';
import { TwoFactor } from './components/TwoFactor';
import { getSession } from './lib/api';
import { mustSetUpTwoFactor } from './lib/gate';
import { Router } from './router';
import './App.css';

async function signOut() {
  await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  window.location.assign('/login');
}

function Header() {
  const session = createMemo(() => getSession());
  return (
    <header class="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-surface px-4 py-1.5">
      <a href="/" class="text-lg font-bold tracking-tight">
        Toralane
      </a>
      <Show when={session().me}>
        {(me) => (
          <>
            {/* An admin who has yet to set up two-factor authentication has nowhere to go. */}
            <Show when={!mustSetUpTwoFactor(me())}>
              <nav class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <a href="/" class="hover:underline">
                  Projects
                </a>
                <a href="/search" class="hover:underline">
                  Search
                </a>
                <Show when={me().can.manage_access}>
                  <a href="/people" class="hover:underline">
                    People
                  </a>
                </Show>
              </nav>
            </Show>
            {/* At the end of the header's one row; on phones, a full-width second row. */}
            <div class="flex min-w-0 items-center justify-between gap-x-4 text-sm max-sm:w-full sm:ml-auto">
              <Show when={!mustSetUpTwoFactor(me())} fallback={<span />}>
                <a href="/account" class="min-w-0 break-words hover:underline">
                  {`${me().name} `}
                  <span class="text-muted">({me().role})</span>
                </a>
              </Show>
              <button type="button" class="btn shrink-0" onClick={signOut}>
                Sign out
              </button>
            </div>
          </>
        )}
      </Show>
    </header>
  );
}

/**
 * The router handles the `#main` link as a navigation, so the browser never
 * moves focus (and screen readers stay where they were). Move it by hand:
 * `<main>` is made focusable for the occasion, without joining the tab order.
 */
/**
 * Admins must have two-factor authentication: until theirs is on, its setup stands in for every
 * page. The service layer refuses them everything else too, so this is not what enforces it.
 */
function Pages(props: ParentProps) {
  const session = createMemo(() => getSession());
  return (
    <Show
      when={!mustSetUpTwoFactor(session().me)}
      fallback={
        <main id="main" class="mx-auto w-full max-w-3xl p-6">
          <Title>Two-factor authentication - Toralane</Title>
          <TwoFactor gate />
        </main>
      }
    >
      {props.children}
    </Show>
  );
}

/** What's new waits until the admin is past the setup. */
function Notes() {
  const session = createMemo(() => getSession());
  return (
    <Show when={!mustSetUpTwoFactor(session().me)}>
      <WhatsNew />
    </Show>
  );
}

function skipToContent(e: MouseEvent) {
  const main = document.querySelector<HTMLElement>('main');
  if (!main) return;
  e.preventDefault();
  main.tabIndex = -1;
  main.focus();
}

export default function App() {
  return (
    <Router>
      {(props) => (
        <Announcer>
          <ConfirmProvider>
            <FreshData />
            <a
              href="#main"
              onClick={skipToContent}
              class="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-raised focus:px-3 focus:py-2"
            >
              Skip to content
            </a>
            <div class="flex h-dvh flex-col">
              <Loading fallback={<div class="h-12 border-b border-line bg-surface" />}>
                <Header />
              </Loading>
              {/* Pages scroll here; the board page fills it and scrolls its own regions. */}
              <div class="relative min-h-0 flex-1 overflow-auto">
                <Loading fallback={<main class="p-6 text-muted">Loading…</main>}>
                  <Pages>{props.children}</Pages>
                </Loading>
              </div>
            </div>
            {/* Waits for the session without holding anything else back. */}
            <Loading>
              <Notes />
            </Loading>
          </ConfirmProvider>
        </Announcer>
      )}
    </Router>
  );
}
