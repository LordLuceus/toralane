// The board's search box and filters (SPEC §9), kept in the address. The box is always there and
// narrows the tasks as it is typed in; assignee, label, priority and blocked state are in a native disclosure, closed until filters are wanted or in use, so the way from the page heading
// to the board stays short for keyboard and screen reader users.
import { useSearchParams } from '@solidjs/router';
import { For, createSignal, onSettled } from 'solid-js';

import { FILTER_FIELDS, activeFilters, panelFilters, showing, type TaskFilters } from '../../lib/filters';
import { PRIORITIES, type BoardData } from '../../lib/types';
import { useAnnounce } from '../announcer';
import { LiveSearch } from '../LiveSearch';
import { PRIORITY_LABEL } from './TaskCard';

/** Where focus goes when the card it was on has been filtered away. */
export const FILTERS_ID = 'board-filters';

interface FilterProps {
  project: BoardData['project'];
  filters: TaskFilters;
  /** Usernames on tasks that are no longer members: they can still be filtered by. */
  otherAssignees: string[];
  /** How many tasks the given filters would show, and how many there are. */
  count: (filters: TaskFilters) => { shown: number; total: number };
}

export function SearchBox(props: Pick<FilterProps, 'filters' | 'count'>) {
  const [, setParams] = useSearchParams();
  return (
    <div class="px-4 pt-2 text-sm">
      <LiveSearch
        id="board-search"
        label="Search tasks"
        value={props.filters.text}
        // Replacing, so that Back leaves the board instead of undoing the typing a letter at a time.
        onSearch={(text) => setParams({ text, key: undefined }, { replace: true })}
        result={() => {
          const { shown, total } = props.count(props.filters);
          return showing(shown, total, activeFilters(props.filters) > 0);
        }}
      />
    </div>
  );
}

export function FilterBar(props: FilterProps) {
  // Open when the page arrives with filters; after that it is the reader's to open and close.
  const [toggled, setToggled] = createSignal<boolean>();
  const active = () => panelFilters(props.filters);
  // A disclosure works before the page's scripts arrive. One opened that early fired no event
  // here, and would close again at the next change to the filters: take its state as found.
  let details!: HTMLDetailsElement;
  onSettled(() => {
    setToggled(details.open);
  });
  return (
    <details ref={details} class="px-4 pt-2 text-sm" open={toggled() ?? active() > 0} onToggle={(e) => setToggled(e.currentTarget.open)}>
      <summary id={FILTERS_ID} class="w-fit cursor-pointer text-muted">
        {active() ? `Filters: ${active()} active` : 'Filters'}
      </summary>
      {/* Applying and clearing happen inside the disclosure: it must not close under the button. */}
      <FilterForm {...props} onChange={() => setToggled(true)} />
    </details>
  );
}

// A component of its own on purpose. Solid updates the changing parts of one component's markup
// together, and that rewrites an input's `value`: in the same component as the disclosure, opening
// or closing it wiped whatever had been typed and not yet applied.
function FilterForm(props: FilterProps & { onChange: () => void }) {
  const announce = useAnnounce();
  const [, setParams] = useSearchParams();

  const set = (next: TaskFilters) => {
    props.onChange();
    setParams({
      text: next.text,
      // The filter the search box replaced: an old address may still carry it.
      key: undefined,
      assignee: next.assignee,
      label: next.label,
      priority: next.priority,
      blocked: next.blocked === undefined ? undefined : next.blocked ? 'yes' : 'no',
    } satisfies Record<(typeof FILTER_FIELDS)[number] | 'key', string | undefined>);
    const { shown, total } = props.count(next);
    announce(showing(shown, total, activeFilters(next) > 0));
  };
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget as HTMLFormElement);
    const one = (name: string) => String(form.get(name) ?? '').trim() || undefined;
    // The search box is not part of this form: what it holds stays.
    const next: TaskFilters = {};
    if (props.filters.text) next.text = props.filters.text;
    if (one('assignee')) next.assignee = one('assignee');
    if (one('label')) next.label = one('label');
    if (one('priority')) next.priority = one('priority');
    if (one('blocked')) next.blocked = one('blocked') === 'yes';
    set(next);
  };
  // A label in the address may differ in case from the project's: show the project's.
  const label = () => props.project.labels.find((l) => l.name.toLowerCase() === props.filters.label?.toLowerCase())?.name ?? '';

  return (
    <form class="mt-2 grid max-w-5xl gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={submit}>
      <div>
        <label class="label" for="bf-assignee">
          Assignee
        </label>
        <select class="field" id="bf-assignee" name="assignee" value={props.filters.assignee ?? ''}>
          <option value="">Anyone</option>
          <option value="none">Unassigned</option>
          <For each={props.project.members} keyed={(m) => m.username}>
            {(m) => <option value={m().username}>{m().name}</option>}
          </For>
          <For each={props.otherAssignees}>{(username) => <option value={username}>{username}</option>}</For>
        </select>
      </div>
      <div>
        <label class="label" for="bf-label">
          Label
        </label>
        <select class="field" id="bf-label" name="label" value={label()}>
          <option value="">Any label</option>
          <For each={props.project.labels} keyed={(l) => l.name}>
            {(l) => <option value={l().name}>{l().name}</option>}
          </For>
        </select>
      </div>
      <div>
        <label class="label" for="bf-priority">
          Priority
        </label>
        <select class="field" id="bf-priority" name="priority" value={props.filters.priority ?? ''}>
          <option value="">Any priority</option>
          <For each={PRIORITIES}>{(p) => <option value={p}>{PRIORITY_LABEL[p]}</option>}</For>
        </select>
      </div>
      <div>
        <label class="label" for="bf-blocked">
          Blocked
        </label>
        <select
          class="field"
          id="bf-blocked"
          name="blocked"
          value={props.filters.blocked === undefined ? '' : props.filters.blocked ? 'yes' : 'no'}
        >
          <option value="">Blocked or not</option>
          <option value="yes">Blocked</option>
          <option value="no">Not blocked</option>
        </select>
      </div>
      <div class="flex gap-2 sm:col-span-2 lg:col-span-4">
        <button class="btn" type="submit">
          Apply filters
        </button>
        <button class="btn" type="button" onClick={() => set({})}>
          Clear filters
        </button>
      </div>
    </form>
  );
}
