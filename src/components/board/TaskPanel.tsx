import { Dialog } from '@kobalte/core/dialog';
import { useBeforeLeave, useLocation } from '@solidjs/router';
import { For, Loading, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';

import { getSession, getTask } from '../../lib/api';
import { addComment, archiveTask, deleteComment, editComment, moveTask, restoreTask, updateTask } from '../../lib/mutations';
import { PRIORITIES, type BoardData, type TaskDetail } from '../../lib/types';
import { useAnnounce } from '../announcer';
import { useConfirm } from '../confirm';
import { LocalTime } from '../LocalTime';
import { Markdown } from '../Markdown';
import { PRIORITY_LABEL } from './TaskCard';

/** What would be lost by leaving the task now. */
interface Unsaved {
  description: boolean;
  /** The new comment being written. */
  comment: boolean;
  /** A change to a comment already there. */
  commentEdit: boolean;
}
const NOTHING_UNSAVED: Unsaved = { description: false, comment: false, commentEdit: false };

type TaskComment = TaskDetail['comments'][number];

/**
 * One comment: a named region, so a screen reader can jump from comment to comment instead of
 * reading through a long one. The number keeps the names apart, and lets the buttons inside be
 * plain "Edit" and "Delete".
 */
function CommentItem(props: {
  comment: TaskComment;
  number: number;
  canEdit: boolean;
  canDelete: boolean;
  /** The tasks the comment may name, which become links. */
  tasks: { id: string; title: string }[];
  taskHref: (id: string) => string;
  onDirty: (id: string, dirty: boolean) => void;
  onDeleted: (id: string) => void;
}) {
  const announce = useAnnounce();
  const confirm = useConfirm();
  // The text being edited is the user's own: a refresh of the task must not replace it.
  const [draft, setDraft] = createSignal<string | null>(null);
  const editing = () => draft() !== null;
  let region!: HTMLElement;
  // Opening and closing the editor removes the control that had focus: into the text, then back
  // to the Edit button. In an effect, because after a save the button appears late.
  let moveFocus = false;
  const edit = (on: boolean) => {
    moveFocus = true;
    setDraft(on ? props.comment.body : null);
  };
  createEffect(editing, (on) => {
    if (!moveFocus) return;
    moveFocus = false;
    region.querySelector<HTMLElement>(on ? 'textarea' : '[data-comment-edit]')?.focus();
  });
  createEffect(
    () => editing() && draft() !== props.comment.body,
    (dirty) => {
      props.onDirty(props.comment.id, dirty);
      return () => props.onDirty(props.comment.id, false);
    },
  );
  const save = async (e: SubmitEvent) => {
    e.preventDefault();
    const body = (draft() ?? '').trim();
    if (!body) return;
    if (body === props.comment.body) return edit(false);
    const res = await editComment({ comment: props.comment.id, body });
    if (!res.ok) return announce(res.error.message, 'error');
    announce('Comment saved.');
    edit(false);
  };
  const remove = async () => {
    const sure = await confirm({
      title: 'Delete this comment?',
      consequence: 'It will no longer be shown, and cannot be restored from here.',
      action: 'Delete comment',
    });
    if (!sure) return;
    const res = await deleteComment(props.comment.id);
    if (!res.ok) return announce(res.error.message, 'error');
    announce('Comment deleted.');
    props.onDeleted(props.comment.id);
  };
  const boxId = () => `tp-comment-edit-${props.comment.id}`;
  return (
    <section ref={region} aria-label={`Comment ${props.number} by ${props.comment.author}`} class="rounded border border-line p-2.5">
      <p class="mb-1 text-xs text-muted">
        <strong class="text-ink">@{props.comment.author}</strong>
        {' · '}
        <LocalTime iso={props.comment.created_at} />
        <Show when={props.comment.edited_at}>
          {(at) => (
            <>
              {' · edited '}
              <LocalTime iso={at()} />
            </>
          )}
        </Show>
      </p>
      <Show
        when={editing()}
        fallback={
          <>
            <Markdown text={props.comment.body} tasks={props.tasks} taskHref={props.taskHref} />
            <Show when={props.canEdit || props.canDelete}>
              <div class="mt-2 flex justify-end gap-2">
                <Show when={props.canEdit}>
                  <button type="button" class="btn min-h-6 px-2 text-xs" data-comment-edit onClick={() => edit(true)}>
                    Edit
                  </button>
                </Show>
                <Show when={props.canDelete}>
                  <button type="button" class="btn min-h-6 px-2 text-xs" onClick={remove}>
                    Delete
                  </button>
                </Show>
              </div>
            </Show>
          </>
        }
      >
        <form class="flex flex-col gap-2" onSubmit={save}>
          <label class="sr-only" for={boxId()}>
            Edit comment
          </label>
          <textarea
            class="field"
            id={boxId()}
            data-comment-draft
            rows="4"
            required
            value={draft() ?? ''}
            onInput={(e) => setDraft(e.currentTarget.value)}
          />
          <div class="flex justify-end gap-2">
            <button type="button" class="btn" onClick={() => edit(false)}>
              Cancel
            </button>
            <button type="submit" class="btn btn-primary">
              Save comment
            </button>
          </div>
        </form>
      </Show>
    </section>
  );
}

function TaskForm(props: {
  task: TaskDetail;
  board: BoardData;
  onArchived: () => void;
  onUnsaved: (unsaved: Unsaved) => void;
  /** Says what would be lost, or is empty. */
  unsavedText: string;
}) {
  const announce = useAnnounce();
  // Where a mentioned task opens: in this panel, keeping the board's filters, or on its own board.
  const location = useLocation();
  const taskHref = (id: string) => {
    const project = id.slice(0, id.lastIndexOf('-'));
    if (project !== props.board.project.key) return `/p/${project}?task=${id}`;
    const query = new URLSearchParams(location.search);
    query.set('task', id);
    return `/p/${project}?${query}`;
  };
  const canWrite = () => props.board.project.access !== 'read' && !props.task.archived;
  const assignable = () => props.board.project.members.filter((m) => m.access !== 'read');

  // Drafts are the user's own text: saving another field, or a change made elsewhere, must not
  // replace them. (A signal derived from the task would reset on every refresh of the task.)
  const [titleDraft, setTitleDraft] = createSignal<string | null>(null);
  const title = () => titleDraft() ?? props.task.title;
  const saveTitle = async () => {
    const next = title().trim();
    // An emptied or unchanged title goes back to the saved one.
    if (!next || next === props.task.title || (await save({ title: next }, 'title'))) setTitleDraft(null);
  };
  const [description, setDescription] = createSignal('');
  const [editing, setEditing] = createSignal(false);
  // Opening and closing the editor removes the control that had focus, so move focus along with it:
  // into the text area, then back to the Edit button. Otherwise it falls to the page body.
  let moveFocus = false;
  const editDescription = (on: boolean) => {
    if (on) setDescription(props.task.description);
    moveFocus = true;
    setEditing(on);
  };
  // In an effect, because the new control can appear late: after a save, the page first waits for
  // the task to be fetched again.
  createEffect(editing, (on) => {
    if (!moveFocus) return;
    moveFocus = false;
    document.getElementById(on ? 'tp-desc' : 'tp-desc-edit')?.focus();
  });
  const [blockedColumn, setBlockedColumn] = createSignal<string | null>(null);
  const [confirming, setConfirming] = createSignal(false);
  const [commentDraft, setCommentDraft] = createSignal('');
  // The comments with a change that has not been saved.
  const [dirtyComments, setDirtyComments] = createSignal<string[]>([]);
  const commentDirty = (id: string, dirty: boolean) =>
    setDirtyComments((ids) => (dirty ? [...ids.filter((x) => x !== id), id] : ids.filter((x) => x !== id)));
  createEffect(
    () => ({
      description: editing() && description() !== props.task.description,
      comment: commentDraft().trim() !== '',
      commentEdit: dirtyComments().length > 0,
    }),
    (unsaved) => {
      props.onUnsaved(unsaved);
      return () => props.onUnsaved(NOTHING_UNSAVED);
    },
  );
  // Who may change a comment (the server decides; this only hides buttons that would be refused).
  const session = createMemo(() => getSession());
  const isMine = (c: TaskComment) => c.author === session().me?.username;
  const canDeleteAny = () => session().me?.role === 'admin' || session().me?.role === 'manager';
  // A deleted comment takes its Delete button with it: focus goes to the Comments heading once
  // the comment has left the list. The heading then reads the new count.
  let deleted: string | undefined;
  createEffect(
    () => props.task.comments.map((c) => c.id),
    (ids) => {
      if (!deleted || ids.includes(deleted)) return;
      deleted = undefined;
      document.getElementById('tp-comments')?.focus();
    },
  );

  const save = async (patch: Omit<Parameters<typeof updateTask>[0], 'task'>, what: string) => {
    const res = await updateTask({ task: props.task.id, ...patch });
    if (res.ok) announce(`${props.task.id}: ${what} saved.`);
    else announce(res.error.message, 'error');
    return res.ok;
  };

  const move = async (column: string, blocked_reason?: string) => {
    const target = props.board.columns.find((c) => c.name === column);
    if (target?.category === 'blocked' && !blocked_reason) return setBlockedColumn(column);
    const res = await moveTask({ task: props.task.id, column, blocked_reason });
    setBlockedColumn(null);
    if (res.ok) announce([`Moved ${props.task.id} to ${res.data.task.column}.`, ...res.data.warnings].join(' '));
    else announce(`${props.task.id} was not moved. ${res.error.message}`, 'error');
  };

  const toggleLabel = (name: string, on: boolean) =>
    save({ labels: on ? [...props.task.labels, name] : props.task.labels.filter((l) => l !== name) }, 'labels');

  const comment = async (e: SubmitEvent) => {
    e.preventDefault();
    const formEl = e.currentTarget as HTMLFormElement;
    const body = String(new FormData(formEl).get('body') ?? '').trim();
    if (!body) return;
    const res = await addComment({ task: props.task.id, body });
    if (res.ok) {
      formEl.reset();
      setCommentDraft('');
      announce(`Comment added to ${props.task.id}.`);
    } else announce(res.error.message, 'error');
  };

  const restore = async () => {
    const res = await restoreTask(props.task.id);
    if (res.ok) {
      announce([`${props.task.id} restored to ${res.data.task.column}.`, ...res.data.warnings].join(' '));
      // The Restore button is gone now; don't drop focus back to the top of the page.
      requestAnimationFrame(() => document.getElementById('tp-heading')?.focus());
    } else announce(res.error.message, 'error');
  };

  const archive = async () => {
    const res = await archiveTask(props.task.id);
    if (res.ok) {
      announce(`${props.task.id} archived. A manager or admin can restore it.`);
      props.onArchived();
    } else announce(res.error.message, 'error');
  };

  return (
    <div class="flex flex-col gap-5">
      <Show when={props.task.archived}>
        <div class="rounded border border-line p-2 text-sm">
          <p class="text-muted">
            This task is archived and read-only.
            {props.board.project.access === 'manage' ? '' : ' A manager or admin can restore it.'}
          </p>
          <Show when={props.board.project.access === 'manage'}>
            <button type="button" class="btn mt-2" onClick={restore}>
              Restore task
            </button>
          </Show>
        </div>
      </Show>
      <div>
        <label class="label" for="tp-title">
          Title
        </label>
        <input
          class="field text-base font-medium"
          id="tp-title"
          maxlength="200"
          disabled={!canWrite()}
          value={title()}
          onInput={(e) => setTitleDraft(e.currentTarget.value)}
          onChange={saveTitle}
        />
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="label" for="tp-column">
            Column
          </label>
          <select class="field" id="tp-column" disabled={!canWrite()} onChange={(e) => move(e.currentTarget.value)}>
            <For each={props.board.columns} keyed={(c) => c.name}>
              {(c) => <option selected={c().name === props.task.column}>{c().name}</option>}
            </For>
          </select>
        </div>
        <div>
          <label class="label" for="tp-assignee">
            Assignee
          </label>
          <select
            class="field"
            id="tp-assignee"
            disabled={!canWrite()}
            onChange={(e) => save({ assignee: e.currentTarget.value || null }, 'assignee')}
          >
            <option value="" selected={!props.task.assignee}>
              Unassigned
            </option>
            <For each={assignable()} keyed={(m) => m.username}>
              {(m) => (
                <option value={m().username} selected={m().username === props.task.assignee}>
                  {m().name} (@{m().username}){m().is_agent ? ' · agent' : ''}
                </option>
              )}
            </For>
          </select>
        </div>
        <div>
          <label class="label" for="tp-priority">
            Priority
          </label>
          <select
            class="field"
            id="tp-priority"
            disabled={!canWrite()}
            onChange={(e) => save({ priority: e.currentTarget.value }, 'priority')}
          >
            <For each={PRIORITIES}>
              {(p) => (
                <option value={p} selected={p === props.task.priority}>
                  {PRIORITY_LABEL[p]}
                </option>
              )}
            </For>
          </select>
        </div>
        <div>
          <label class="label" for="tp-due">
            Due date
          </label>
          <input
            class="field"
            id="tp-due"
            type="date"
            disabled={!canWrite()}
            value={props.task.due_date ?? ''}
            onChange={(e) => save({ due_date: e.currentTarget.value || null }, 'due date')}
          />
        </div>
      </div>

      <Show when={blockedColumn()}>
        {(column) => (
          <form
            class="rounded border border-line p-3"
            onSubmit={(e) => {
              e.preventDefault();
              const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim();
              if (reason) void move(column(), reason);
            }}
          >
            <label class="label" for="tp-reason">
              Why is it blocked? (required for {column()})
            </label>
            <div class="flex gap-2">
              <input class="field" id="tp-reason" name="reason" required maxlength="500" autocomplete="off" />
              <button class="btn btn-primary" type="submit">
                Move
              </button>
            </div>
          </form>
        )}
      </Show>
      <Show when={props.task.blocked_reason}>
        <p class="rounded border border-warn p-2 text-sm">
          <strong>Blocked:</strong>
          {` ${props.task.blocked_reason}`}
        </p>
      </Show>

      <Show when={props.board.project.labels.length}>
        <fieldset>
          <legend class="label">Labels</legend>
          <div class="flex flex-wrap gap-x-4 gap-y-1">
            <For each={props.board.project.labels} keyed={(l) => l.name}>
              {(label) => (
                <label class="flex min-h-6 items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    disabled={!canWrite()}
                    checked={props.task.labels.includes(label().name)}
                    onChange={(e) => toggleLabel(label().name, e.currentTarget.checked)}
                  />
                  <span class="chip" data-colour={label().colour}>
                    {label().name}
                  </span>
                </label>
              )}
            </For>
          </div>
        </fieldset>
      </Show>

      <section>
        <div class="flex items-center justify-between">
          <h3 id="tp-desc-h" class="label mb-0">
            Description
          </h3>
          <Show when={canWrite() && !editing()}>
            <button
              id="tp-desc-edit"
              type="button"
              class="btn min-h-7 px-2 text-xs"
              aria-label="Edit description"
              onClick={() => editDescription(true)}
            >
              Edit
            </button>
          </Show>
        </div>
        <Show
          when={editing()}
          fallback={
            <Show when={props.task.description} fallback={<p class="mt-1 text-sm text-muted">No description.</p>}>
              <Markdown class="mt-1" text={props.task.description} tasks={props.task.references} taskHref={taskHref} />
            </Show>
          }
        >
          <textarea
            id="tp-desc"
            class="field mt-1 font-mono"
            rows="8"
            aria-labelledby="tp-desc-h"
            value={description()}
            onInput={(e) => setDescription(e.currentTarget.value)}
          />
          <div class="mt-2 flex justify-end gap-2">
            <button type="button" class="btn" onClick={() => editDescription(false)}>
              Cancel
            </button>
            <button
              type="button"
              class="btn btn-primary"
              onClick={async () => (await save({ description: description() }, 'description')) && editDescription(false)}
            >
              Save description
            </button>
          </div>
        </Show>
      </section>

      {/* The other end of a mention: tasks whose description or comments name this one. */}
      <Show when={props.task.mentioned_in.length > 0}>
        <section>
          <h3 class="label">Mentioned in ({props.task.mentioned_in.length})</h3>
          <ul class="mt-1 flex flex-col gap-1 text-sm">
            <For each={props.task.mentioned_in} keyed={(t) => t.id}>
              {(t) => (
                <li>
                  <a class="text-accent underline" href={taskHref(t().id)} noscroll>
                    {`${t().id}: ${t().title}`}
                  </a>
                  {` · ${t().column}${t().archived ? ' · archived' : ''}`}
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>

      <section>
        <h3 id="tp-comments" tabindex="-1" class="label">
          Comments ({props.task.comments.length})
        </h3>
        <div class="flex flex-col gap-3">
          <For each={props.task.comments} keyed={(c) => c.id}>
            {(c, i) => (
              <CommentItem
                comment={c()}
                number={i() + 1}
                canEdit={canWrite() && isMine(c())}
                canDelete={canWrite() && (isMine(c()) || canDeleteAny())}
                tasks={props.task.references}
                taskHref={taskHref}
                onDirty={commentDirty}
                onDeleted={(id) => (deleted = id)}
              />
            )}
          </For>
        </div>
        <Show when={canWrite()}>
          <form class="mt-3 flex flex-col gap-2" onSubmit={comment}>
            <label class="sr-only" for="tp-comment">
              Add a comment
            </label>
            <textarea
              class="field"
              id="tp-comment"
              name="body"
              rows="3"
              required
              placeholder="Add a comment (Markdown)"
              onInput={(e) => setCommentDraft(e.currentTarget.value)}
            />
            <button class="btn self-end" type="submit">
              Comment
            </button>
          </form>
        </Show>
      </section>

      <footer class="flex items-center justify-between border-t border-line pt-3 text-xs text-muted">
        <span>
          Created by @{props.task.created_by} · updated <LocalTime iso={props.task.updated_at} /> · v{props.task.version}
        </span>
        <Show when={canWrite()}>
          <Dialog open={confirming()} onOpenChange={setConfirming}>
            <Dialog.Trigger class="btn btn-danger">Archive</Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay class="dialog-overlay" />
              <Dialog.Content class="dialog">
                <Dialog.Title class="text-lg font-semibold">Archive {props.task.id}?</Dialog.Title>
                <Dialog.Description class="mt-1 text-sm text-muted">
                  {`It leaves the board. Nothing is deleted: a manager or admin can restore it. ${props.unsavedText}`}
                </Dialog.Description>
                <div class="mt-4 flex justify-end gap-2">
                  <button type="button" class="btn" onClick={() => setConfirming(false)}>
                    Cancel
                  </button>
                  <button type="button" class="btn btn-danger" onClick={archive}>
                    Archive task
                  </button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog>
        </Show>
      </footer>
    </div>
  );
}

export function TaskPanel(props: { id: string; board: BoardData; onClose: () => void }) {
  let heading!: HTMLHeadingElement;
  const result = createMemo(() => getTask(props.id));
  const [unsaved, setUnsaved] = createSignal<Unsaved>(NOTHING_UNSAVED);
  const unsavedText = () => {
    const { description, comment, commentEdit } = unsaved();
    const lost = [
      description && 'your changes to the description',
      commentEdit && 'your changes to a comment',
      comment && 'your unsent comment',
    ].filter((x): x is string => Boolean(x));
    if (!lost.length) return '';
    const list = lost.length > 1 ? `${lost.slice(0, -1).join(', ')} and ${lost.at(-1)}` : lost[0];
    return `${list[0].toUpperCase()}${list.slice(1)} will be lost.`;
  };
  // The way out that is waiting for an answer in the "without saving?" dialog.
  const [leaving, setLeaving] = createSignal<{ go: () => void } | null>(null);
  let confirmed = false;
  const leave = (go: () => void) => {
    confirmed = true;
    go();
    confirmed = false;
  };
  const requestClose = () => {
    if (unsavedText()) setLeaving({ go: () => props.onClose() });
    else props.onClose();
  };
  // Links, other tasks and the Back button. (A link to the task already open leads nowhere.)
  useBeforeLeave((e) => {
    if (confirmed || !unsavedText() || e.to === e.from.pathname + e.from.search) return;
    e.preventDefault();
    setLeaving({ go: () => e.retry(true) });
  });
  const discard = () => {
    const pending = leaving();
    setLeaving(null);
    if (!pending) return;
    leave(pending.go);
    // When another task opens in this panel, start at its heading instead of the top of the page.
    setTimeout(() => document.activeElement === document.body && heading.isConnected && heading.focus(), 100);
  };
  // When another task opens in the panel from a link inside it (a mention), that link has gone
  // with the old task and focus with it: start at the heading. Opened from a card, focus is still
  // on the card and stays there.
  createEffect(
    () => {
      const r = result();
      return r?.ok ? r.data.id : undefined;
    },
    (id, before) => {
      if (id && before && id !== before && document.activeElement === document.body) heading.focus();
    },
  );
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    requestClose();
  };
  onSettled(() => {
    heading.focus();
    // If focus is ever lost to the page body while the panel is open, Escape still closes it.
    const onKey = (e: KeyboardEvent) => {
      if (document.activeElement === document.body) onEscape(e);
    };
    // Reloading, closing the tab and signing out leave the app: only the browser can ask then.
    const onUnload = (e: BeforeUnloadEvent) => unsavedText() && e.preventDefault();
    document.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onUnload);
    };
  });
  return (
    <aside
      class="flex w-full shrink-0 flex-col overflow-y-auto border-l border-line bg-surface p-4 max-md:fixed max-md:inset-0 max-md:z-30 md:w-[26rem]"
      // Solid passes on key presses from dialogs opened by the panel, though they are elsewhere in
      // the page: those belong to the dialog.
      onKeyDown={(e) => e.currentTarget.contains(e.target as Node) && onEscape(e)}
    >
      <div class="mb-4 flex items-center justify-between">
        <h2 ref={heading} id="tp-heading" tabindex="-1" class="text-sm font-semibold text-muted">
          Task {props.id}
        </h2>
        <button type="button" class="btn min-h-7 px-2" onClick={requestClose}>
          Close
        </button>
      </div>
      <Loading fallback={<p class="text-muted">Loading…</p>} on={props.id}>
        <Show
          when={(() => {
            const r = result();
            return r?.ok ? r.data : null;
          })()}
          fallback={
            <p role="alert">
              {(() => {
                const r = result();
                return !r || r.ok ? '' : r.error.message;
              })()}
            </p>
          }
        >
          {(task) => (
            // A fresh form for each task, so a draft never carries over to the next one.
            <Show when={task().id} keyed>
              {(_id) => (
                <TaskForm
                  task={task()}
                  board={props.board}
                  onArchived={() => leave(props.onClose)}
                  onUnsaved={setUnsaved}
                  unsavedText={unsavedText()}
                />
              )}
            </Show>
          )}
        </Show>
      </Loading>
      <Dialog open={leaving() !== null} onOpenChange={(open) => !open && setLeaving(null)}>
        <Dialog.Portal>
          <Dialog.Overlay class="dialog-overlay" />
          <Dialog.Content
            class="dialog"
            onCloseAutoFocus={(e: Event) => {
              // Back to the draft, wherever focus was; to the heading if another task has opened.
              e.preventDefault();
              const { description, comment, commentEdit } = unsaved();
              const draft = description
                ? document.getElementById('tp-desc')
                : commentEdit
                  ? document.querySelector<HTMLElement>('[data-comment-draft]')
                  : document.getElementById(comment ? 'tp-comment' : 'tp-heading');
              draft?.focus();
            }}
          >
            <Dialog.Title class="text-lg font-semibold">Leave {props.id} without saving?</Dialog.Title>
            <Dialog.Description class="mt-1 text-sm text-muted">{unsavedText()}</Dialog.Description>
            <div class="mt-4 flex justify-end gap-2">
              <button type="button" class="btn" onClick={() => setLeaving(null)}>
                Keep editing
              </button>
              <button type="button" class="btn btn-danger" onClick={discard}>
                Discard
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
    </aside>
  );
}
