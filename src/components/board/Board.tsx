import { Dialog } from '@kobalte/core/dialog';
import { Accessibility, DragDropManager, Droppable, PointerSensor, defaultPreset } from '@dnd-kit/dom';
import { useLocation, useSearchParams } from '@solidjs/router';
import { For, Show, action, createEffect, createMemo, createOptimisticStore, createSignal, flush, onSettled, snapshot } from 'solid-js';

import { moveTask, type Result } from '../../lib/api';
import { activeFilters, matches, readFilters, showing, type TaskFilters } from '../../lib/filters';
import { readSort } from '../../lib/list';
import { selectedText } from '../../lib/bulk';
import { attempt, createTask } from '../../lib/mutations';
import type { BoardColumn, BoardData, TaskSummary, TaskWriteResult } from '../../lib/types';
import { useAnnounce } from '../announcer';
import { BulkBar } from './BulkBar';
import { FILTERS_ID, FilterBar, SearchBox } from './FilterBar';
import { TaskCard, type Placement } from './TaskCard';
import { LIST_ADD_ID, TaskList } from './TaskList';

export const CATEGORY_LABEL: Record<string, string> = {
  backlog: 'Backlog',
  ready: 'Ready',
  active: 'Active',
  blocked: 'Blocked',
  review: 'Review',
  done: 'Done',
  cancelled: 'Cancelled',
};

interface PendingMove {
  task: TaskSummary;
  column: string;
  place: Placement;
}

/** A new task waiting for its blocked reason; `done` tells the column's form whether it was created. */
interface PendingAdd {
  title: string;
  column: string;
  done: (created: boolean) => void;
}

const addBoxId = (column: string) => `col-${column.replace(/\W+/g, '-')}-add`;

function Column(props: {
  /** The column with the tasks that show. */
  column: BoardColumn;
  /** How many tasks the column holds, shown or not: the WIP limit counts them all. */
  total: number;
  filtering: boolean;
  manager: DragDropManager | undefined;
  canWrite: boolean;
  dropAtEnd: boolean;
  children: unknown;
  onAdd: (title: string) => Promise<boolean>;
  /** Selects every task of the column that shows. */
  onPickAll: () => void;
}) {
  let list!: HTMLOListElement;
  createEffect(
    () => [props.manager, props.column.name] as const,
    ([manager, name]) => {
      if (!manager) return;
      const droppable = new Droppable({ id: `col:${name}`, element: list, data: { column: name }, collisionPriority: 0 }, manager);
      return () => droppable.destroy();
    },
  );
  const over = () => props.column.wip_limit !== null && props.total > props.column.wip_limit;
  const shown = () => (props.filtering ? `${props.column.tasks.length} shown` : '');
  // Enter in the box adds the task. There is no <form> around it on purpose: NVDA lists every
  // form with the landmarks, which put one stop per column between the reader and the task panel.
  const submit = async (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const input = e.currentTarget as HTMLInputElement;
    const title = input.value.trim();
    if (title && (await props.onAdd(title))) input.value = '';
  };
  const summary = () => {
    const n = props.total;
    const count = props.column.wip_limit === null ? `${n} ${n === 1 ? 'task' : 'tasks'}` : `${n} of ${props.column.wip_limit} tasks`;
    return `Category: ${CATEGORY_LABEL[props.column.category]}, ${count}${over() ? ', over WIP limit' : ''}${shown() && n ? `, ${shown()}` : ''}`;
  };
  return (
    // Columns share the board's width: they shrink to 13rem, so six fit a 1080p screen even with
    // the task panel open, and never grow past 18rem. Phones keep one wide column in view.
    <section
      data-column={props.column.name}
      class="flex max-h-full max-w-72 min-w-[min(18rem,85vw)] flex-1 basis-0 flex-col rounded-lg bg-lane md:min-w-52"
    >
      <header class="flex items-baseline justify-between gap-2 px-3 pt-2.5 pb-1.5">
        <h2 class="min-w-0 font-semibold">{props.column.name}</h2>
        <p class="shrink-0 text-xs whitespace-nowrap text-muted">
          {/* One complete phrase for screen readers: adjacent inline fragments lose their spaces. */}
          <span class="sr-only">{summary()}</span>
          <span aria-hidden="true">
            {CATEGORY_LABEL[props.column.category]} ·{' '}
            <span class={{ 'font-semibold text-warn': over() }}>
              {props.total}
              <Show when={props.column.wip_limit !== null}> of {props.column.wip_limit}</Show>
              <Show when={over()}> (over WIP limit)</Show>
            </span>
            <Show when={shown() && props.total}>{` · ${shown()}`}</Show>
          </span>
        </p>
      </header>
      <Show when={props.canWrite && props.column.tasks.length}>
        <p class="px-3 pb-1 text-xs">
          <button type="button" class="cursor-pointer text-accent underline" onClick={() => props.onPickAll()}>
            Select all
          </button>
        </p>
      </Show>
      <ol ref={list} class="flex min-h-16 flex-1 flex-col gap-2 overflow-y-auto px-2 pt-1 pb-6">
        {props.children as never}
        <Show when={props.dropAtEnd}>
          <li aria-hidden="true" class="h-1 rounded bg-accent" />
        </Show>
      </ol>
      {/* Fades out a card cut off by the bottom edge, as a hint that the list scrolls. At the end
          of the list it only covers the list's bottom padding, so nothing looks faded there. */}
      <div
        aria-hidden="true"
        class="pointer-events-none relative -mt-6 h-6 shrink-0 rounded-b-lg bg-linear-to-t from-lane to-transparent"
      />
      <Show when={props.canWrite}>
        <div class="px-2 pb-2">
          <label class="sr-only" for={addBoxId(props.column.name)}>
            Add a task to {props.column.name}
          </label>
          <input
            class="field"
            id={addBoxId(props.column.name)}
            name="title"
            maxlength="200"
            placeholder="+ Add a task"
            autocomplete="off"
            enterkeyhint="done"
            onKeyDown={submit}
          />
        </div>
      </Show>
    </section>
  );
}

/** A project's tasks as a board of columns or, with `view="list"`, as a table. Both share the filters, the moves and their announcements. */
export function Board(props: { data: BoardData; selected: string | undefined; view: 'board' | 'list' }) {
  const announce = useAnnounce();
  const canWrite = () => props.data.project.access !== 'read';

  // The board as shown: server state plus optimistic moves, which revert on
  // their own if the write fails (SPEC §10, §14.1).
  const [columns, setColumns] = createOptimisticStore<BoardColumn[]>(() => props.data.columns, []);

  // The filters in the address decide which cards show. Everything the reader sees and steers by
  // (the cards, the arrow keys, the Move menu's Up and Down) goes by `visible`; moves themselves
  // are made in `columns`, which holds every task.
  const [params] = useSearchParams();
  const location = useLocation();
  const filters = createMemo(() => readFilters(params));
  const sort = createMemo(() => readSort(params));
  // The other view of the same tasks: the filters stay, an open task stays open.
  const viewHref = (view: 'board' | 'list') => {
    const query = new URLSearchParams(location.search);
    for (const name of ['view', 'sort', 'dir']) query.delete(name);
    if (view === 'list') query.set('view', 'list');
    return `?${query}`;
  };
  const filtering = () => activeFilters(filters()) > 0;
  const visible = createMemo(() => columns.map((c) => (filtering() ? { ...c, tasks: c.tasks.filter((t) => matches(t, filters())) } : c)));
  const count = (f: TaskFilters) => {
    const all = columns.flatMap((c) => c.tasks);
    return { shown: all.filter((t) => matches(t, f)).length, total: all.length };
  };
  const otherAssignees = () => {
    const members = new Set(props.data.project.members.map((m) => m.username));
    const on = columns.flatMap((c) => c.tasks.map((t) => t.assignee)).filter((a): a is string => a !== null && !members.has(a));
    return [...new Set(on)].sort();
  };
  /** Said after a write when its task is not among the cards that show. */
  const hiddenNote = (task: TaskSummary, was: 'new' | 'moved') =>
    !filtering() || matches(task, filters())
      ? []
      : [was === 'new' ? "It doesn't match the filters, so it is hidden." : 'It no longer matches the filters, so it is hidden.'];

  // --- Selecting tasks, to change several at once. Only tasks that show can be selected, and one
  // the filters hide leaves the selection for good.
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set());
  const shownIds = createMemo(() => visible().flatMap((c) => c.tasks.map((t) => t.id)));
  /** In the order of the board, whatever order they were ticked in. */
  const pickedIds = createMemo(() => shownIds().filter((id) => picked().has(id)));
  // One phrase once the ticking pauses, not one per checkbox.
  let countPause: ReturnType<typeof setTimeout> | undefined;
  const sayCount = () => {
    clearTimeout(countPause);
    countPause = setTimeout(() => announce(`${selectedText(pickedIds().length)}.`), 500);
  };
  const pick = (ids: string[], on: boolean) => {
    setPicked((now) => {
      const next = new Set(now);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    sayCount();
  };
  let filtersBefore = '';
  createEffect(
    () => [shownIds(), JSON.stringify(filters())] as const,
    ([ids, filtersNow]) => {
      const shown = new Set(ids);
      let dropped = false;
      setPicked((now) => {
        const keep = [...now].filter((id) => shown.has(id));
        dropped = keep.length !== now.size;
        return dropped ? new Set(keep) : now;
      });
      // Said when it was the filters that took tasks out of the selection. A task that went
      // because it was archived or changed has had its own announcement.
      if (dropped && filtersNow !== filtersBefore) sayCount();
      filtersBefore = filtersNow;
    },
  );
  // When the last selected task goes, the actions go with it, and with them whatever had focus:
  // it returns to the board, on the first task that was selected, or to the filters if that is gone.
  let firstPicked: string | undefined;
  createEffect(
    () => pickedIds(),
    (ids) => {
      if (ids.length) return void (firstPicked = ids[0]);
      const id = firstPicked;
      firstPicked = undefined;
      if (!id) return;
      setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        (document.querySelector<HTMLElement>(`[data-card-link="${id}"]`) ?? document.getElementById(FILTERS_ID))?.focus();
      }, 60);
    },
  );

  const [reasonFor, setReasonFor] = createSignal<PendingMove | PendingAdd | null>(null);
  const [drop, setDrop] = createSignal<{ column: string; before: string | null } | null>(null);
  const [manager, setManager] = createSignal<DragDropManager>();

  // Moving a card re-creates its element, so focus is put back on it once the
  // new one exists (and after any menu has finished restoring focus).
  const focusCard = (id: string) =>
    setTimeout(() => {
      // A move into a blocked column asks for a reason first: leave focus in that dialog.
      if (reasonFor()) return;
      // A card the filters have just hidden can't take focus: the filters say why it went.
      (document.querySelector<HTMLElement>(`[data-card-link="${id}"]`) ?? document.getElementById(FILTERS_ID))?.focus();
    }, 60);
  // Where focus goes when the reason dialog closes: the card being moved, or the box a new title was typed in.
  let afterReason = () => {};

  const runMove = action(function* (task: TaskSummary, column: string, place: Placement, blocked_reason?: string) {
    setColumns((cols) => {
      const target = cols.find((c) => c.name === column);
      if (!target) return;
      for (const c of cols) {
        const i = c.tasks.findIndex((t) => t.id === task.id);
        if (i >= 0) c.tasks.splice(i, 1);
      }
      const anchor = place.before ?? place.after;
      // As the server places it: at the bottom, or at the top of a done column (most recent first).
      const where = place.position ?? (target.category === 'done' ? 'top' : 'bottom');
      let at = where === 'top' ? 0 : target.tasks.length;
      if (anchor) {
        const i = target.tasks.findIndex((t) => t.id === anchor);
        if (i >= 0) at = place.before ? i : i + 1;
      }
      target.tasks.splice(at, 0, {
        ...task,
        column: target.name,
        category: target.category,
        blocked_reason: target.category === 'blocked' ? (blocked_reason ?? task.blocked_reason) : null,
      });
    });
    const res: Result<TaskWriteResult> = yield attempt(moveTask, { task: task.id, column, ...place, blocked_reason });
    if (res.ok) {
      const what = task.column === column ? `Reordered ${task.id} in ${column}.` : `Moved ${task.id} to ${res.data.task.column}.`;
      announce([what, ...res.data.warnings, ...hiddenNote(res.data.task, 'moved')].join(' '));
    } else {
      // A refused move returns the card and announces the reason (SPEC §9).
      announce(`${task.id} was not moved. ${res.error.message}`, 'error');
    }
  });

  /** Entry point for every way of moving a card: drag, menu, keyboard, panel. */
  const move = (task: TaskSummary, column: string, place: Placement = {}) => {
    const plain = snapshot(task) as TaskSummary;
    const target = columns.find((c) => c.name === column);
    if (!target) return;
    if (target.category === 'blocked' && plain.column !== column) {
      afterReason = () => focusCard(plain.id);
      setReasonFor({ task: plain, column, place });
      return;
    }
    void runMove(plain, column, place);
  };

  const addTask = async (column: string, title: string, blocked_reason?: string): Promise<boolean> => {
    if (!blocked_reason && columns.find((c) => c.name === column)?.category === 'blocked') {
      afterReason = () => (document.getElementById(addBoxId(column)) ?? document.getElementById(LIST_ADD_ID))?.focus();
      return new Promise((done) => setReasonFor({ title, column, done }));
    }
    const res = await createTask({ project: props.data.project.key, title, column, blocked_reason });
    if (res.ok)
      announce([`Created ${res.data.task.id} in ${column}.`, ...res.data.warnings, ...hiddenNote(res.data.task, 'new')].join(' '));
    else announce(res.error.message, 'error');
    return res.ok;
  };

  // --- Drag and drop (pointer and keyboard sensors; the Move menu and the
  // shortcuts below are the non-drag equivalents) -----------------------------
  onSettled(() => {
    // Pointer dragging only: keyboard and screen-reader users move cards with
    // the Move menu and Shift+arrow shortcuts, so cards keep their list
    // semantics instead of becoming `role=button` drag handles.
    const m = new DragDropManager({
      sensors: [
        // Cards drag from anywhere, including the title link (a click without
        // movement still opens the task); only the Move button is excluded.
        PointerSensor.configure({
          preventActivation: (event) => event.target instanceof Element && event.target.closest('button, input') !== null,
        }),
      ],
      plugins: defaultPreset.plugins.filter((p) => p !== Accessibility),
    });
    const hint = () => {
      const { source, target, position } = m.dragOperation;
      if (!source || !target) return null;
      const data = target.data as { task?: string; column?: string };
      if (data.column) return { column: data.column, before: null };
      const col = visible().find((c) => c.tasks.some((t) => t.id === data.task));
      if (!col || !data.task) return null;
      const rect = (target as Droppable).element!.getBoundingClientRect();
      if (position.current.y < rect.top + rect.height / 2) return { column: col.name, before: data.task };
      const next = col.tasks[col.tasks.findIndex((t) => t.id === data.task) + 1];
      return { column: col.name, before: next?.id ?? null };
    };
    const update = () => setDrop(hint());
    m.monitor.addEventListener('dragmove', update);
    m.monitor.addEventListener('dragover', update);
    m.monitor.addEventListener('dragend', (event) => {
      const where = hint();
      setDrop(null);
      const id = String(event.operation.source?.id ?? '');
      const from = visible().find((c) => c.tasks.some((t) => t.id === id));
      const task = from?.tasks.find((t) => t.id === id);
      if (event.canceled || !where || !task || !from) return;
      // Dropping a card where it already is changes nothing.
      const next = from.tasks[from.tasks.indexOf(task) + 1]?.id ?? null;
      if (where.column === from.name && (where.before === id || where.before === next)) return;
      move(task, where.column, where.before ? { before: where.before } : { position: 'bottom' });
    });
    setManager(m);
    return () => m.destroy();
  });

  // --- Keyboard: arrows walk the board, Shift+arrows move the focused card ---
  const onKeyDown = (e: KeyboardEvent) => {
    const link = (e.target as HTMLElement).closest<HTMLElement>('[data-card-link]');
    if (!link || !e.key.startsWith('Arrow') || e.altKey || e.ctrlKey || e.metaKey) return;
    const id = link.dataset.cardLink!;
    const columns = visible();
    const ci = columns.findIndex((c) => c.tasks.some((t) => t.id === id));
    if (ci < 0) return;
    const col = columns[ci];
    const ti = col.tasks.findIndex((t) => t.id === id);
    const task = col.tasks[ti];
    const dir = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    e.preventDefault();
    if (e.shiftKey) {
      if (!canWrite()) return;
      if (vertical) {
        const other = col.tasks[ti + dir];
        if (!other) return;
        move(task, col.name, dir < 0 ? { before: other.id } : { after: other.id });
      } else {
        const dest = columns[ci + dir];
        if (!dest) return;
        move(task, dest.name, {});
      }
      flush();
      focusCard(id);
      return;
    }
    if (vertical) {
      const other = col.tasks[ti + dir];
      if (other) focusCard(other.id);
      return;
    }
    for (let i = ci + dir; i >= 0 && i < columns.length; i += dir) {
      const tasks = columns[i].tasks;
      if (tasks.length) return void focusCard(tasks[Math.min(ti, tasks.length - 1)].id);
    }
  };

  const submitReason = (e: SubmitEvent) => {
    e.preventDefault();
    const pending = reasonFor();
    const reason = String(new FormData(e.currentTarget as HTMLFormElement).get('reason') ?? '').trim();
    if (!pending || !reason) return;
    setReasonFor(null);
    if ('task' in pending) void runMove(pending.task, pending.column, pending.place, reason);
    else void addTask(pending.column, pending.title, reason).then(pending.done);
  };
  const cancelReason = () => {
    const pending = reasonFor();
    setReasonFor(null);
    // The column's form keeps the title that was typed.
    if (pending && 'done' in pending) pending.done(false);
  };
  const reasonSubject = () => {
    const pending = reasonFor();
    return pending && ('task' in pending ? pending.task.id : `"${pending.title}"`);
  };
  const addingBlocked = () => {
    const pending = reasonFor();
    return pending !== null && 'title' in pending;
  };

  return (
    <>
      <ul class="flex gap-4 px-4 pt-2 text-sm">
        <li>
          <a
            class={['hover:underline', props.view === 'board' ? 'font-semibold' : 'text-accent underline']}
            href={viewHref('board')}
            noscroll
            aria-current={props.view === 'board' ? 'page' : undefined}
            onClick={() => announce('Board view.')}
          >
            Board
          </a>
        </li>
        <li>
          <a
            class={['hover:underline', props.view === 'list' ? 'font-semibold' : 'text-accent underline']}
            href={viewHref('list')}
            noscroll
            aria-current={props.view === 'list' ? 'page' : undefined}
            onClick={() => announce('List view.')}
          >
            List
          </a>
        </li>
      </ul>
      <SearchBox filters={filters()} count={count} />
      <FilterBar project={props.data.project} filters={filters()} otherAssignees={otherAssignees()} count={count} />
      <Show when={filtering()}>
        <p class="px-4 pt-2 text-sm text-muted">{showing(count(filters()).shown, count(filters()).total, true)}</p>
      </Show>
      <Show when={canWrite()}>
        <BulkBar
          project={props.data.project}
          columns={columns}
          picked={pickedIds()}
          onClear={() => pick(pickedIds(), false)}
          onAct={() => clearTimeout(countPause)}
          onDone={(done) => setPicked((now) => new Set([...now].filter((id) => !done.includes(id))))}
        />
      </Show>
      <Show when={props.view === 'list'}>
        <TaskList
          picked={picked()}
          onPick={pick}
          project={props.data.project}
          columns={visible()}
          allColumns={columns}
          sort={sort()}
          filtering={filtering()}
          selected={props.selected}
          canWrite={canWrite()}
          onMove={(task, col, place) => {
            move(task, col, place);
            focusCard(task.id);
          }}
          onAdd={addTask}
        />
      </Show>
      <Show when={props.view === 'board'}>
        <p class="sr-only">
          Use the arrow keys to move between cards. Hold Shift with an arrow key to move the focused card, or use its Move menu.
        </p>
        <div class="relative flex min-h-0 flex-1 items-start gap-3 overflow-auto p-4" onKeyDown={onKeyDown}>
          {/* Keyed by name: `visible` makes new column objects whenever the filters or the tasks change. */}
          <For each={visible()} keyed={(c) => c.name}>
            {(column) => (
              <Column
                column={column()}
                total={columns.find((c) => c.name === column().name)?.tasks.length ?? 0}
                filtering={filtering()}
                manager={manager()}
                canWrite={canWrite()}
                dropAtEnd={drop()?.column === column().name && drop()?.before === null}
                onAdd={(title) => addTask(column().name, title)}
                onPickAll={() =>
                  pick(
                    column().tasks.map((t) => t.id),
                    true,
                  )
                }
              >
                {/* Keyed by id: when the server's answer replaces the optimistic list, each card keeps
                  its element, and with it the keyboard focus. */}
                <For each={column().tasks} keyed={(t) => t.id}>
                  {(task) => (
                    <TaskCard
                      task={task()}
                      project={props.data.project}
                      columns={visible()}
                      manager={manager()}
                      selected={props.selected === task().id}
                      picked={picked().has(task().id)}
                      onPick={(on) => pick([task().id], on)}
                      canWrite={canWrite()}
                      dropBefore={drop()?.before === task().id}
                      onMove={(col, place) => {
                        // Called once the card's menu has closed, so nothing takes focus back afterwards.
                        move(task(), col, place);
                        focusCard(task().id);
                      }}
                    />
                  )}
                </For>
              </Column>
            )}
          </For>
        </div>
      </Show>

      <Dialog open={reasonFor() !== null} onOpenChange={(open) => !open && cancelReason()}>
        <Dialog.Portal>
          <Dialog.Overlay class="dialog-overlay" />
          <Dialog.Content
            class="dialog"
            onCloseAutoFocus={(e: Event) => {
              e.preventDefault();
              afterReason();
            }}
          >
            <Dialog.Title class="text-lg font-semibold break-words">Why is {reasonSubject()} blocked?</Dialog.Title>
            <Dialog.Description class="mt-1 text-sm text-muted">
              A task in {reasonFor()?.column} needs a reason, so others know what it is waiting for.
            </Dialog.Description>
            <form class="mt-4 flex flex-col gap-3" onSubmit={submitReason}>
              <label class="label" for="blocked-reason">
                Blocked reason
              </label>
              <input class="field" id="blocked-reason" name="reason" required maxlength="500" autocomplete="off" />
              <div class="flex justify-end gap-2">
                <button type="button" class="btn" onClick={cancelReason}>
                  Cancel
                </button>
                <button class="btn btn-primary" type="submit">
                  {addingBlocked() ? 'Add task' : 'Move task'}
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
    </>
  );
}
