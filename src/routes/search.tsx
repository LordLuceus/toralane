import { Title } from '@solidjs/meta';
import { useSearchParams, type RouteDefinition } from '@solidjs/router';
import { For, Show, createEffect, createMemo } from 'solid-js';

import { useAnnounce } from '../components/announcer';
import { CATEGORY_LABEL } from '../components/board/Board';
import { PRIORITY_LABEL } from '../components/board/TaskCard';
import { PAGE_SIZE, getProjects, getSession, searchTasks } from '../lib/api';
import { longDate } from '../lib/dates';
import { CATEGORIES, PRIORITIES, type SearchFilters, type SearchResults } from '../lib/types';

export const route = {
  preload: () => {
    void getSession();
    void getProjects();
  },
} satisfies RouteDefinition;

const compact = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

const FIELDS = ['text', 'project', 'column', 'category', 'assignee', 'label', 'priority', 'updated_since', 'archived'] as const;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the results are, in a sentence: shown above them and announced when they arrive. */
function summary(data: SearchResults, page: number): string {
  if (data.total === 0) return 'No tasks match.';
  if (data.tasks.length === 0) {
    return `There is no page ${page}: ${count(data.total, 'task matches', 'tasks match')}, on ${count(data.pages, 'page', 'pages')}.`;
  }
  if (data.pages === 1) return `${count(data.total, 'task', 'tasks')}, most recently updated first.`;
  const from = (page - 1) * PAGE_SIZE + 1;
  return `Tasks ${from} to ${from + data.tasks.length - 1} of ${data.total}, most recently updated first. Page ${page} of ${data.pages}.`;
}

export default function Search() {
  const [params, setParams] = useSearchParams();
  const announce = useAnnounce();
  const one = (name: (typeof FIELDS)[number] | 'page') => {
    const v = params[name];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const page = () => (/^[1-9]\d{0,5}$/.test(one('page') ?? '') ? Number(one('page')) : 1);
  // Server function arguments are JSON, so unset filters are left out rather than sent as undefined.
  const filters = createMemo<SearchFilters>(() =>
    compact({
      text: one('text'),
      project: one('project')?.toUpperCase(),
      column: one('column'),
      category: one('category'),
      assignee: one('assignee'),
      label: one('label'),
      priority: one('priority'),
      // A date picked in the form means "from the start of that day".
      updated_since: one('updated_since') ? `${one('updated_since')}T00:00:00Z` : undefined,
      include_archived: one('archived') === '1' ? true : undefined,
      page: page() > 1 ? page() : undefined,
    }),
  );
  const result = createMemo(() => searchTasks(filters()));
  const projectsResult = createMemo(() => getProjects());
  const projects = () => {
    const r = projectsResult();
    return r?.ok ? r.data.projects : [];
  };

  // A search or a change of page is answered once its results are here: focus goes to the Results
  // heading (the link that was followed may be gone) and the summary is announced.
  let asked = false;
  let heading: HTMLHeadingElement | undefined;
  const answer = (data: SearchResults) => {
    heading?.focus();
    announce(summary(data, page()));
  };
  createEffect(
    () => result(),
    (r) => {
      if (!asked) return;
      asked = false;
      if (r?.ok) answer(r.data);
      else heading?.focus();
    },
  );

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget as HTMLFormElement);
    // A new search starts at its first page.
    const next: Record<string, string | undefined> = { page: undefined };
    for (const f of FIELDS) next[f] = String(form.get(f) ?? '').trim() || undefined;
    const same = one('page') === undefined && FIELDS.every((f) => one(f) === next[f]);
    const now = result();
    // Nothing new to fetch: answer with what is already here.
    if (same) return void (now?.ok ? answer(now.data) : heading?.focus());
    asked = true;
    setParams(next);
  };
  const pageHref = (n: number) => {
    const q = new URLSearchParams();
    for (const f of FIELDS) if (one(f)) q.set(f, one(f)!);
    if (n > 1) q.set('page', String(n));
    return `/search${q.size ? `?${q}` : ''}`;
  };
  const goToPage = (e: SubmitEvent, pages: number) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const n = Number(new FormData(form).get('page'));
    form.reset();
    if (!Number.isInteger(n) || n < 1 || n > pages) return;
    const now = result();
    if (n === page()) return void (now?.ok && answer(now.data));
    asked = true;
    setParams({ page: n > 1 ? String(n) : undefined });
  };

  return (
    <main id="main" class="mx-auto w-full max-w-4xl p-6">
      <Title>Search - Toralane</Title>
      <h1 class="text-2xl font-semibold">Search tasks</h1>
      <form class="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={submit}>
        <div class="sm:col-span-2 lg:col-span-3">
          <label class="label" for="s-text">
            Words in the title or description
          </label>
          <input class="field" id="s-text" name="text" type="search" maxlength="200" value={one('text') ?? ''} />
        </div>
        <div>
          <label class="label" for="s-project">
            Project
          </label>
          <select class="field" id="s-project" name="project">
            <option value="">Any project</option>
            <For each={projects()} keyed={(p) => p.key}>
              {(p) => (
                <option value={p().key} selected={p().key === one('project')?.toUpperCase()}>
                  {p().name}
                </option>
              )}
            </For>
          </select>
        </div>
        <div>
          <label class="label" for="s-category">
            Column category
          </label>
          <select class="field" id="s-category" name="category">
            <option value="">Any category</option>
            <For each={CATEGORIES}>
              {(c) => (
                <option value={c} selected={c === one('category')}>
                  {CATEGORY_LABEL[c]}
                </option>
              )}
            </For>
          </select>
        </div>
        <div>
          <label class="label" for="s-column">
            Column name
          </label>
          <input class="field" id="s-column" name="column" maxlength="40" value={one('column') ?? ''} />
        </div>
        <div>
          <label class="label" for="s-assignee">
            Assignee (username, "me" or "none")
          </label>
          <input class="field" id="s-assignee" name="assignee" maxlength="40" value={one('assignee') ?? ''} />
        </div>
        <div>
          <label class="label" for="s-label">
            Label
          </label>
          <input class="field" id="s-label" name="label" maxlength="40" value={one('label') ?? ''} />
        </div>
        <div>
          <label class="label" for="s-priority">
            Priority
          </label>
          <select class="field" id="s-priority" name="priority">
            <option value="">Any priority</option>
            <For each={PRIORITIES}>
              {(p) => (
                <option value={p} selected={p === one('priority')}>
                  {PRIORITY_LABEL[p]}
                </option>
              )}
            </For>
          </select>
        </div>
        <div>
          <label class="label" for="s-since">
            Updated on or after
          </label>
          <input class="field" id="s-since" name="updated_since" type="date" value={one('updated_since') ?? ''} />
        </div>
        <label class="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" name="archived" value="1" checked={one('archived') === '1'} />
          Include archived tasks
        </label>
        <div class="sm:col-span-2 lg:col-span-3">
          <button class="btn btn-primary" type="submit">
            Search
          </button>
        </div>
      </form>

      <section class="mt-8">
        <h2 ref={heading} id="results" tabindex="-1" class="text-lg font-semibold">
          Results
        </h2>
        <Show
          when={(() => {
            const r = result();
            return r?.ok ? r.data : null;
          })()}
          fallback={
            <p role="alert" class="mt-2 text-danger">
              {(() => {
                const r = result();
                return !r || r.ok ? '' : r.error.message;
              })()}
            </p>
          }
        >
          {(data) => (
            <>
              <p class="mt-1 text-sm text-muted">{summary(data(), page())}</p>
              <ul class="mt-3 flex flex-col gap-2">
                <For each={data().tasks} keyed={(t) => t.id}>
                  {(t) => (
                    <li class="card-surface p-3">
                      <h3 class="font-medium">
                        <a class="hover:underline" href={`/p/${t().project}?task=${t().id}`}>
                          {t().title}
                        </a>
                      </h3>
                      <p class="text-sm text-muted">
                        {[
                          t().id,
                          t().column,
                          t().priority === 'none' ? null : `${PRIORITY_LABEL[t().priority]} priority`,
                          t().assignee ? `assigned to ${t().assignee}` : 'unassigned',
                          t().labels.length ? `labels: ${t().labels.join(', ')}` : null,
                          t().due_date ? `due ${longDate(t().due_date!)}` : null,
                          t().blocked_reason ? `blocked: ${t().blocked_reason}` : null,
                          t().archived ? 'archived' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </li>
                  )}
                </For>
              </ul>
              {/* Only the ways that lead somewhere: no First on the first page, no Next on the last. */}
              <Show when={data().pages > 1 || page() > 1}>
                <div class="mt-4 flex flex-wrap items-end justify-between gap-4">
                  <ul class="flex flex-wrap gap-2">
                    <Show when={page() > 1}>
                      <li>
                        <a class="btn" href={pageHref(1)} onClick={() => (asked = true)}>
                          First page
                        </a>
                      </li>
                    </Show>
                    <Show when={page() > 1 && page() <= data().pages}>
                      <li>
                        <a class="btn" href={pageHref(page() - 1)} onClick={() => (asked = true)}>
                          Previous page
                        </a>
                      </li>
                    </Show>
                    <Show when={page() < data().pages}>
                      <li>
                        <a class="btn" href={pageHref(page() + 1)} onClick={() => (asked = true)}>
                          Next page
                        </a>
                      </li>
                      <li>
                        <a class="btn" href={pageHref(data().pages)} onClick={() => (asked = true)}>
                          Last page
                        </a>
                      </li>
                    </Show>
                  </ul>
                  <Show when={data().pages > 1}>
                    <form class="flex items-end gap-2" onSubmit={(e) => goToPage(e, data().pages)}>
                      <div>
                        <label class="label" for="s-page">
                          {`Go to page (1 to ${data().pages})`}
                        </label>
                        <input class="field w-28" id="s-page" name="page" type="number" min="1" max={data().pages} required />
                      </div>
                      <button class="btn" type="submit">
                        Go
                      </button>
                    </form>
                  </Show>
                </div>
              </Show>
            </>
          )}
        </Show>
      </section>
    </main>
  );
}
