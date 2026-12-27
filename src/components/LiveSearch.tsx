// A search box that narrows a list as it is typed in: no button, the result announced once typing
// pauses, focus stays in the box, Escape empties it. Used above the board and on the Projects page.
import { createSignal, onCleanup } from 'solid-js';

import { useAnnounce } from './announcer';

/** How long typing must pause before the result is announced: one phrase, not one per key. */
const PAUSE = 600;

export function LiveSearch(props: {
  id: string;
  label: string;
  /** The search as the page has it (from the address). */
  value: string | undefined;
  /** Called with the trimmed text, or undefined when the box is empty. */
  onSearch: (text: string | undefined) => void;
  /** What to announce once typing pauses, such as "Showing 3 of 41 tasks." */
  result: () => string;
}) {
  const announce = useAnnounce();
  // While the box has focus it shows what was typed, not the address: the address holds the text
  // trimmed, and following it would take away the space between two words as it is typed.
  const [draft, setDraft] = createSignal<string>();
  let pause: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(pause));

  const search = (value: string) => {
    setDraft(value);
    const text = value.trim() || undefined;
    if (text === props.value) return;
    props.onSearch(text);
    clearTimeout(pause);
    pause = setTimeout(() => announce(props.result()), PAUSE);
  };

  return (
    <>
      <label class="label" for={props.id}>
        {props.label}
      </label>
      <input
        class="field max-w-sm"
        id={props.id}
        type="search"
        maxlength="200"
        autocomplete="off"
        value={draft() ?? props.value ?? ''}
        onFocus={(e) => setDraft(e.currentTarget.value)}
        onBlur={() => setDraft(undefined)}
        onInput={(e) => search(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !e.currentTarget.value) return;
          e.preventDefault();
          search('');
        }}
      />
    </>
  );
}
