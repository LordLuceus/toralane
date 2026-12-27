// The list view (SPEC §8): the board's tasks as one sortable table. Everything the board can do
// is here too: open a task, move it with the same menu, add one to any column.
import { useLocation, useSearchParams } from '@solidjs/router';
import { For, Show } from 'solid-js';

import { plainDate } from '../../lib/dates';
import { nextSort, sortTasks, type Sort, type SortKey } from '../../lib/list';
import type { BoardColumn, BoardData, TaskSummary } from '../../lib/types';
import { useAnnounce } from '../announcer';
import { MoveMenu, type Placement } from './MoveMenu';
import { PRIORITY_LABEL } from './TaskCard';

/** Where focus goes after a task was added to a blocked column from the list. */
export const LIST_ADD_ID = 'list-add-title';

const HEADERS: { name: string; sort?: SortKey }[] = [
  { name: 'Task', sort: 'title' },
  { name: 'ID', sort: 'id' },
  { name: 'Column', sort: 'column' },
  { name: 'Priority', sort: 'priority' },
  { name: 'Assignee', sort: 'assignee' },
  { name: 'Labels' },
  { name: 'Due', sort: 'due' },
];

export function TaskList(props: {
  project: BoardData['project'];
  /** The columns with the tasks that show. */
  columns: BoardColumn[];
  /** Every column with every task: WIP limits count them all. */
  allColumns: BoardColumn[];
  sort: Sort;
  filtering: boolean;
  selected: string | undefined;
  /** The ids of the tasks ticked to be changed together. */
  picked: ReadonlySet<string>;
  onPick: (ids: string[], on: boolean) => void;
  canWrite: boolean;
  onMove: (task: TaskSummary, column: string, place: Placement) => void;
  onAdd: (column: string, title: string) => Promise<boolean>;
}) {
  const announce = useAnnounce();
  const location = useLocation();
  const [, setParams] = useSearchParams();
  const rows = () => sortTasks(props.columns, props.sort);
  const isAgent = (username: string) => props.project.members.some((m) => m.username === username && m.is_agent);
  // Opening a task keeps the rest of the address: the view, the order and the filters.
  const taskHref = (id: string) => {
    const query = new URLSearchParams(location.search);
    query.set('task', id);
    return `?${query}`;
  };
  const sortBy = (header: { name: string; sort?: SortKey }) => {
    const next = nextSort(props.sort, header.sort!);
    // Board order, the default, needs nothing in the address.
    const isDefault = next.key === 'column' && !next.descending;
    setParams({ sort: isDefault ? undefined : next.key, dir: next.descending ? 'desc' : undefined });
    announce(`Sorted by ${header.name === 'ID' ? 'ID' : header.name.toLowerCase()}, ${next.descending ? 'descending' : 'ascending'}.`);
  };
  const overLimit = () =>
    props.allColumns
      .filter((c) => c.wip_limit !== null && c.tasks.length > c.wip_limit)
      .map((c) => `${c.name} (${c.tasks.length} of ${c.wip_limit})`)
      .join(', ');
  const add = async (e: SubmitEvent) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const input = form.elements.namedItem('title') as HTMLInputElement;
    const title = input.value.trim();
    const column = (form.elements.namedItem('column') as HTMLSelectElement).value;
    if (title && (await props.onAdd(column, title))) input.value = '';
    input.focus();
  };

  return (
    <section class="min-h-0 flex-1 overflow-auto p-4">
      <h2 class="text-lg font-semibold">Tasks</h2>
      <Show when={props.canWrite}>
        <form class="mt-2 flex max-w-3xl flex-wrap items-end gap-2" onSubmit={add}>
          <div class="min-w-48 flex-1">
            <label class="label" for={LIST_ADD_ID}>
              New task title
            </label>
            <input class="field" id={LIST_ADD_ID} name="title" maxlength="200" required autocomplete="off" />
          </div>
          <div>
            <label class="label" for="list-add-column">
              Add to column
            </label>
            <select class="field" id="list-add-column" name="column">
              <For each={props.allColumns} keyed={(c) => c.name}>
                {(c) => <option>{c().name}</option>}
              </For>
            </select>
          </div>
          <button class="btn" type="submit">
            Add task
          </button>
        </form>
      </Show>
      <Show when={overLimit()}>
        <p class="mt-3 text-sm font-semibold text-warn">Over WIP limit: {overLimit()}.</p>
      </Show>
      <Show
        when={rows().length}
        fallback={
          <Show when={!props.filtering}>
            <p class="mt-4 text-muted">No tasks yet.</p>
          </Show>
        }
      >
        <table class="mt-4 w-full text-left text-sm">
          <thead class="text-xs text-muted uppercase">
            <tr>
              <Show when={props.canWrite}>
                <th class="w-8 py-1 pr-3" scope="col">
                  <input
                    type="checkbox"
                    class="size-4 cursor-pointer align-middle"
                    aria-label="Select all"
                    checked={rows().every((t) => props.picked.has(t.id))}
                    onChange={(e) =>
                      props.onPick(
                        rows().map((t) => t.id),
                        e.currentTarget.checked,
                      )
                    }
                  />
                </th>
              </Show>
              <For each={HEADERS}>
                {(h) => (
                  <th
                    class="py-1 pr-4 whitespace-nowrap"
                    scope="col"
                    aria-sort={h.sort === props.sort.key ? (props.sort.descending ? 'descending' : 'ascending') : undefined}
                  >
                    <Show when={h.sort} fallback={h.name}>
                      <button type="button" class="cursor-pointer font-semibold uppercase hover:underline" onClick={() => sortBy(h)}>
                        {h.name}
                        <Show when={h.sort === props.sort.key}>
                          <span aria-hidden="true">{props.sort.descending ? ' ▼' : ' ▲'}</span>
                        </Show>
                      </button>
                    </Show>
                  </th>
                )}
              </For>
              <Show when={props.canWrite}>
                <th class="py-1" scope="col">
                  Move
                </th>
              </Show>
            </tr>
          </thead>
          <tbody>
            {/* Keyed by id: a row keeps its element, and the focus in it, when the order changes. */}
            <For each={rows()} keyed={(t) => t.id}>
              {(task) => (
                <tr data-row={task().id} class={['border-t border-line', { 'bg-raised': props.selected === task().id }]}>
                  <Show when={props.canWrite}>
                    <td class="py-2 pr-3">
                      <input
                        type="checkbox"
                        class="size-4 cursor-pointer align-middle"
                        aria-label={`Select ${task().id}`}
                        checked={props.picked.has(task().id)}
                        onChange={(e) => props.onPick([task().id], e.currentTarget.checked)}
                      />
                    </td>
                  </Show>
                  <th class="min-w-40 py-2 pr-4 font-medium" scope="row">
                    <a class="hover:underline" href={taskHref(task().id)} noscroll data-card-link={task().id}>
                      {task().title}
                    </a>
                  </th>
                  <td class="py-2 pr-4 whitespace-nowrap text-muted">{task().id}</td>
                  <td class="py-2 pr-4">{task().blocked_reason ? `${task().column}: ${task().blocked_reason}` : task().column}</td>
                  <td class="py-2 pr-4">{task().priority === 'none' ? '' : PRIORITY_LABEL[task().priority]}</td>
                  <td class="py-2 pr-4 whitespace-nowrap">
                    {task().assignee ? `@${task().assignee}${isAgent(task().assignee!) ? ' (agent)' : ''}` : ''}
                  </td>
                  <td class="py-2 pr-4">{task().labels.join(', ')}</td>
                  <td class="py-2 pr-4 whitespace-nowrap">{task().due_date ? plainDate(task().due_date!) : ''}</td>
                  <Show when={props.canWrite}>
                    <td class="py-1">
                      <MoveMenu task={task()} columns={props.columns} onMove={(column, place) => props.onMove(task(), column, place)} />
                    </td>
                  </Show>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Show>
    </section>
  );
}
