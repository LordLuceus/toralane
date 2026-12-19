import { Title } from '@solidjs/meta';
import type { RouteDefinition } from '@solidjs/router';
import { For, createMemo } from 'solid-js';

import { getReleaseNotes } from '../lib/api';
import { plainDate } from '../lib/dates';

export const route = {
  preload: () => void getReleaseNotes(),
} satisfies RouteDefinition;

/** Every version's notes, newest first. The dialog shows only the newest, once; this is where to read them again. */
export default function WhatsNewPage() {
  const result = createMemo(() => getReleaseNotes());
  const releases = () => {
    const r = result();
    return r?.ok ? r.data.releases : [];
  };
  return (
    <main id="main" class="mx-auto w-full max-w-3xl p-6">
      <Title>What's new - Toralane</Title>
      <h1 class="text-2xl font-semibold">What's new</h1>
      <For each={releases()} keyed={(r) => r.version}>
        {(r) => (
          <section class="mt-8">
            <h2 class="text-lg font-semibold">{`Version ${r().version}`}</h2>
            <p class="mt-1 text-sm text-muted">{`Released ${plainDate(r().date)}`}</p>
            <ul class="mt-3 list-disc space-y-2 pl-5">
              <For each={r().changes}>{(change) => <li>{change}</li>}</For>
            </ul>
          </section>
        )}
      </For>
      {/* Also what makes this page, which is otherwise all text, scrollable from the keyboard. */}
      <p class="mt-8">
        <a class="text-accent underline" href="/account">
          Back to Account
        </a>
      </p>
    </main>
  );
}
