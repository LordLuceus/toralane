// The actions for the selected tasks (SPEC §8): one change, made to all of them in one go.
// It appears above the board or the list once a task is selected, under a heading that says how
// many are, and what the last change did stays on the page after the selection has gone.
import { Dialog } from '@kobalte/core/dialog';
import { For, Show, createEffect, createSignal } from 'solid-js';

import { outcome, selectedText, type Outcome } from '../../lib/bulk';
import { changeTasks } from '../../lib/mutations';
import { PRIORITIES, type BoardColumn, type BoardData, type BulkChange } from '../../lib/types';
import { useAnnounce } from '../announcer';
import { PRIORITY_LABEL } from './TaskCard';

/** The "Assign to" choice that clears the assignee. No username can start with a hyphen. */
const NOBODY = '-';

const tasks = (n: number) => `${n} ${n === 1 ? 'task' : 'tasks'}`;

export function BulkBar(props: {
  project: BoardData['project'];
  /** Every column of the board. */
  columns: BoardColumn[];
  /** The ids of the selected tasks, in the order they are on the board. */
  picked: string[];
  onClear: () => void;
  /** An action is about to say something: the count that was waiting to be announced must not follow it. */
  onAct: () => void;
  /** The tasks a change went through for: they leave the selection. */
  onDone: (done: string[]) => void;
}) {
  const announce = useAnnounce();
  const assignable = () => props.project.members.filter((m) => m.access !== 'read');
  const [column, setColumn] = createSignal('');
  const blocked = () => props.columns.find((c) => c.name === column())?.category === 'blocked';
  const [confirming, setConfirming] = createSignal(false);
  const [result, setResult] = createSignal<Pick<Outcome, 'failed' | 'message'>>();
  let form: HTMLFormElement | undefined;
  let busy = false;

  // What the last change did is old news once another task is selected.
  let before: string[] = [];
  createEffect(
    () => props.picked,
    (picked) => {
      if (picked.some((id) => !before.includes(id))) setResult(undefined);
      before = picked;
    },
  );

  const run = async (change: BulkChange, verb: 'changed' | 'archived') => {
    if (busy) return;
    busy = true;
    const res = await changeTasks(change);
    busy = false;
    if (!res.ok) {
      setResult({ message: res.error.message, failed: [] });
      announce(res.error.message, 'error');
      return;
    }
    const out = outcome(res.data, verb);
    setResult(out);
    announce(out.message, out.failed.length ? 'error' : 'info');
    form?.reset();
    setColumn('');
    props.onDone(out.done);
  };

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    props.onAct();
    const data = new FormData(e.currentTarget as HTMLFormElement);
    const one = (name: string) => String(data.get(name) ?? '').trim();
    const patch: NonNullable<BulkChange['patch']> = {};
    if (one('assignee')) patch.assignee = one('assignee') === NOBODY ? null : one('assignee');
    if (one('priority')) patch.priority = one('priority');
    if (one('add_label')) patch.add_labels = [one('add_label')];
    if (one('remove_label')) patch.remove_labels = [one('remove_label')];
    if (one('clear_due')) patch.due_date = null;
    else if (one('due')) patch.due_date = one('due');
    const change: BulkChange = { tasks: props.picked };
    if (Object.keys(patch).length) change.patch = patch;
    if (one('column')) change.move = { column: one('column'), ...(one('reason') ? { blocked_reason: one('reason') } : {}) };
    if (!change.patch && !change.move) return announce('Choose a change to make first.', 'error');
    void run(change, 'changed');
  };
  const archive = () => {
    setConfirming(false);
    props.onAct();
    void run({ tasks: props.picked, archive: true }, 'archived');
  };

  return (
    <>
      <Show when={props.picked.length}>
        <section class="px-4 pt-3 text-sm">
          <h2 class="font-semibold">{selectedText(props.picked.length)}</h2>
          <form ref={form} class="mt-2 grid max-w-6xl gap-3 sm:grid-cols-2 lg:grid-cols-6" onSubmit={submit}>
            <div>
              <label class="label" for="bulk-assignee">
                Assign to
              </label>
              <select class="field" id="bulk-assignee" name="assignee">
                <option value="">No change</option>
                <option value={NOBODY}>Nobody</option>
                <For each={assignable()} keyed={(m) => m.username}>
                  {(m) => <option value={m().username}>{m().name}</option>}
                </For>
              </select>
            </div>
            <div>
              <label class="label" for="bulk-priority">
                Set priority
              </label>
              <select class="field" id="bulk-priority" name="priority">
                <option value="">No change</option>
                <For each={PRIORITIES}>{(p) => <option value={p}>{PRIORITY_LABEL[p]}</option>}</For>
              </select>
            </div>
            <div>
              <label class="label" for="bulk-add-label">
                Add label
              </label>
              <select class="field" id="bulk-add-label" name="add_label">
                <option value="">No change</option>
                <For each={props.project.labels} keyed={(l) => l.name}>
                  {(l) => <option value={l().name}>{l().name}</option>}
                </For>
              </select>
            </div>
            <div>
              <label class="label" for="bulk-remove-label">
                Remove label
              </label>
              <select class="field" id="bulk-remove-label" name="remove_label">
                <option value="">No change</option>
                <For each={props.project.labels} keyed={(l) => l.name}>
                  {(l) => <option value={l().name}>{l().name}</option>}
                </For>
              </select>
            </div>
            <div>
              <label class="label" for="bulk-due">
                Set due date
              </label>
              <input class="field" id="bulk-due" name="due" type="date" />
              <label class="mt-1 flex items-center gap-1.5">
                <input type="checkbox" name="clear_due" value="1" />
                Clear the due date
              </label>
            </div>
            <div>
              <label class="label" for="bulk-column">
                Move to column
              </label>
              <select class="field" id="bulk-column" name="column" onChange={(e) => setColumn(e.currentTarget.value)}>
                <option value="">No change</option>
                <For each={props.columns} keyed={(c) => c.name}>
                  {(c) => <option value={c().name}>{c().name}</option>}
                </For>
              </select>
            </div>
            <Show when={blocked()}>
              <div class="sm:col-span-2 lg:col-span-6">
                <label class="label" for="bulk-reason">
                  Blocked reason
                </label>
                <input class="field max-w-xl" id="bulk-reason" name="reason" required maxlength="500" autocomplete="off" />
              </div>
            </Show>
            <div class="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-6">
              <button class="btn btn-primary" type="submit">
                {`Apply to ${tasks(props.picked.length)}`}
              </button>
              <Dialog open={confirming()} onOpenChange={setConfirming}>
                <Dialog.Trigger class="btn btn-danger" type="button">{`Archive ${tasks(props.picked.length)}`}</Dialog.Trigger>
                <Dialog.Portal>
                  <Dialog.Overlay class="dialog-overlay" />
                  <Dialog.Content class="dialog">
                    <Dialog.Title class="text-lg font-semibold">{`Archive ${tasks(props.picked.length)}?`}</Dialog.Title>
                    <Dialog.Description class="mt-1 text-sm text-muted">
                      {`${props.picked.length === 1 ? 'It leaves' : 'They leave'} the board. Nothing is deleted: a manager or admin can restore ${props.picked.length === 1 ? 'it' : 'them'}.`}
                    </Dialog.Description>
                    <div class="mt-4 flex justify-end gap-2">
                      <button type="button" class="btn" onClick={() => setConfirming(false)}>
                        Cancel
                      </button>
                      <button type="button" class="btn btn-danger" onClick={archive}>
                        Archive
                      </button>
                    </div>
                  </Dialog.Content>
                </Dialog.Portal>
              </Dialog>
              <button class="btn" type="button" onClick={() => props.onClear()}>
                Clear selection
              </button>
            </div>
          </form>
        </section>
      </Show>
      <Show when={result()}>
        {(r) => (
          <div class="px-4 pt-2 text-sm">
            <p class={r().failed.length ? 'text-danger' : 'text-muted'}>{r().message}</p>
            <Show when={r().failed.length}>
              <ul class="mt-1 list-disc pl-5">
                <For each={r().failed} keyed={(f) => f.id}>
                  {(f) => <li>{`${f().id}: ${f().message}`}</li>}
                </For>
              </ul>
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}
