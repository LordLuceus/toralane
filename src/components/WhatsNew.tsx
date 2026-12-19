// The "What's new" dialog: the first page someone loads after an update opens with the newest
// release's notes, once per account. It is decided once, when the page loads (signing in loads a
// page too). A version that changes under an open page waits for the next load: nothing may take
// focus away in the middle of work.
import { Dialog } from '@kobalte/core/dialog';
import { For, createEffect, createMemo, createSignal } from 'solid-js';

import { getSession } from '../lib/api';
import { markReleaseSeen } from '../lib/mutations';
import type { Release } from '../lib/types';

export function WhatsNew() {
  const session = createMemo(() => getSession());
  // Stays in place while the dialog closes, so its text doesn't vanish mid-animation.
  const [release, setRelease] = createSignal<Release | null>(null);
  const [open, setOpen] = createSignal(false);
  let decided = false;
  let heading: HTMLHeadingElement | undefined;
  createEffect(
    () => session().whatsNew,
    (unseen) => {
      if (decided) return;
      decided = true;
      // Someone who opened the address of one task came for that task: the notes keep until the next page.
      if (!unseen || new URLSearchParams(window.location.search).has('task')) return;
      setRelease(unseen);
      setOpen(true);
    },
  );
  const close = () => {
    setOpen(false);
    // If this fails the dialog opens again on the next page load, which is the right outcome.
    void markReleaseSeen();
  };
  return (
    <Dialog open={open()} onOpenChange={(isOpen) => !isOpen && close()}>
      <Dialog.Portal>
        <Dialog.Overlay class="dialog-overlay" />
        <Dialog.Content
          class="dialog max-h-[90dvh] overflow-y-auto"
          onOpenAutoFocus={(e: Event) => {
            // Focus goes to the heading, not the Close button below the list: a screen reader then
            // says what this is and reads on from the top.
            e.preventDefault();
            heading?.focus();
          }}
          onCloseAutoFocus={(e: Event) => {
            // Nothing opened this dialog, so there is no button to go back to. Go to the page's heading.
            e.preventDefault();
            const target = document.querySelector<HTMLElement>('main h1') ?? document.querySelector<HTMLElement>('main');
            if (!target) return;
            if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
            target.focus();
          }}
        >
          <Dialog.Title ref={heading} tabindex="-1" class="text-lg font-semibold">
            {`What's new in version ${release()?.version ?? ''}`}
          </Dialog.Title>
          <ul class="mt-3 list-disc space-y-2 pl-5 text-sm">
            <For each={release()?.changes ?? []}>{(change) => <li>{change}</li>}</For>
          </ul>
          <div class="mt-4 flex justify-end">
            <button type="button" class="btn btn-primary" onClick={close}>
              Close
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}
