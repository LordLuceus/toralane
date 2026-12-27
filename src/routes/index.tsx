import { Dialog } from '@kobalte/core/dialog';
import { Title } from '@solidjs/meta';
import { useNavigate, useSearchParams, type RouteDefinition } from '@solidjs/router';
import { For, Show, createMemo, createSignal, onFlush } from 'solid-js';

import { useReport } from '../components/announcer';
import { LiveSearch } from '../components/LiveSearch';
import { getArchivedProjects, getProjects, getSession } from '../lib/api';
import { createProject, manageProject } from '../lib/mutations';
import { matchesProject, showingProjects } from '../lib/projects';

export const route = {
  preload: () => {
    void getSession();
    void getProjects();
    void getArchivedProjects();
  },
} satisfies RouteDefinition;

function NewProject() {
  const navigate = useNavigate();
  const [open, setOpen] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget as HTMLFormElement);
    const key = String(form.get('key')).trim().toUpperCase();
    const res = await createProject({ key, name: String(form.get('name')), description: String(form.get('description') ?? '') });
    if (!res.ok) return setError(res.error.message);
    // Close now, rather than holding the dialog open until the board has loaded.
    onFlush(() => setOpen(false));
    navigate(`/p/${key}`);
  };
  return (
    <Dialog open={open()} onOpenChange={setOpen}>
      <Dialog.Trigger class="btn btn-primary">New project</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay class="dialog-overlay" />
        <Dialog.Content class="dialog">
          <Dialog.Title class="text-lg font-semibold">New project</Dialog.Title>
          <Dialog.Description class="mt-1 text-sm text-muted">
            The key prefixes task ids (WEB-142) and can't be changed later. Members can't see the project until an admin grants them access.
          </Dialog.Description>
          <form class="mt-4 flex flex-col gap-3" onSubmit={submit}>
            <div>
              <label class="label" for="np-key">
                Key
              </label>
              <input class="field uppercase" id="np-key" name="key" required pattern="[A-Za-z][A-Za-z0-9]{1,9}" maxlength="10" />
            </div>
            <div>
              <label class="label" for="np-name">
                Name
              </label>
              <input class="field" id="np-name" name="name" required maxlength="80" />
            </div>
            <div>
              <label class="label" for="np-desc">
                Description (optional)
              </label>
              <textarea class="field" id="np-desc" name="description" rows="2" />
            </div>
            <Show when={error()}>
              <p role="alert" class="text-sm text-danger">
                {error()}
              </p>
            </Show>
            <div class="flex justify-end gap-2">
              <button type="button" class="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button class="btn btn-primary" type="submit">
                Create project
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}

export default function Projects() {
  const session = createMemo(() => getSession());
  const result = createMemo(() => getProjects());
  const allProjects = () => {
    const r = result();
    return r?.ok ? r.data.projects : [];
  };
  const archivedResult = createMemo(() => getArchivedProjects());
  const allArchived = () => {
    const r = archivedResult();
    return r?.ok ? r.data.projects : [];
  };
  // The search is in the address (`?text=web`) and is applied here, to both lists.
  const [params, setParams] = useSearchParams();
  const text = () => (typeof params.text === 'string' && params.text.trim() ? params.text.trim() : undefined);
  const projects = createMemo(() => allProjects().filter((p) => matchesProject(p, text())));
  const archived = createMemo(() => allArchived().filter((p) => matchesProject(p, text())));
  const found = () =>
    showingProjects(projects().length + archived().length, allProjects().length + allArchived().length, text() !== undefined);
  const report = useReport();
  const restore = async (key: string, name: string) => {
    if (!(await report(manageProject({ action: 'restore_project', project: key }), `Project ${name} restored.`))) return;
    // The row is gone; its section goes too when it was the last one.
    requestAnimationFrame(() => (document.getElementById('archived-projects') ?? document.getElementById('projects-heading'))?.focus());
  };
  return (
    <main id="main" class="mx-auto w-full max-w-4xl p-6">
      <Title>Projects - Toralane</Title>
      <div class="flex items-center justify-between gap-4">
        <h1 id="projects-heading" tabindex="-1" class="text-2xl font-semibold">
          Projects
        </h1>
        <Show when={session().me?.can.create_projects}>
          <NewProject />
        </Show>
      </div>
      <div class="mt-4 text-sm">
        <LiveSearch
          id="project-search"
          label="Search projects"
          value={text()}
          // Replacing, so that Back leaves the page instead of undoing the typing a letter at a time.
          onSearch={(next) => setParams({ text: next }, { replace: true })}
          result={found}
        />
        <Show when={text()}>
          <p class="mt-2 text-muted">{found()}</p>
        </Show>
      </div>
      <ul class="mt-4 grid gap-3 sm:grid-cols-2">
        <For
          each={projects()}
          keyed={(p) => p.key}
          fallback={
            // While searching, the line above says that nothing matches.
            <Show when={!text()}>
              <li class="text-muted">
                {session().me?.can.create_projects
                  ? 'No projects yet. Create the first one.'
                  : 'You have no project access yet. Ask an admin for a grant.'}
              </li>
            </Show>
          }
        >
          {(p) => (
            <li class="card-surface relative flex flex-col p-4 focus-within:border-accent hover:border-accent">
              {/* Real block elements, not spans: Chrome drops spans from the accessibility tree and
                  screen readers then read their text as one run-together line. */}
              <h2 class="text-lg font-medium">
                {/* The ::after stretches the link over the whole card. */}
                <a href={`/p/${p().key}`} class="after:absolute after:inset-0">
                  {p().name}
                </a>
              </h2>
              <p class="order-first text-xs font-semibold text-muted">{p().key}</p>
              <p class="text-sm text-muted">Your access: {p().access}</p>
            </li>
          )}
        </For>
      </ul>
      <Show when={archived().length}>
        <section class="mt-10">
          <h2 id="archived-projects" tabindex="-1" class="text-lg font-semibold">
            Archived projects
          </h2>
          <ul class="mt-3 flex flex-col gap-2">
            <For each={archived()} keyed={(p) => p.key}>
              {(p) => (
                <li class="card-surface flex flex-wrap items-center justify-between gap-2 p-3">
                  <p>
                    {`${p().name} `}
                    <span class="text-sm text-muted">({p().key})</span>
                  </p>
                  <button type="button" class="btn" onClick={() => void restore(p().key, p().name)}>
                    Restore {p().name}
                  </button>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>
    </main>
  );
}
