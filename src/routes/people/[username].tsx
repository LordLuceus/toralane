import { Title } from '@solidjs/meta';
import { useParams, type RouteDefinition } from '@solidjs/router';
import { For, Show, createEffect, createMemo } from 'solid-js';

import { NameAndEmail } from '../../components/NameAndEmail';
import { Tokens } from '../../components/Tokens';
import { useReport } from '../../components/announcer';
import { useConfirm } from '../../components/confirm';
import { RoleSelect } from '../../components/RoleSelect';
import { getAccount, getProjects, getSession } from '../../lib/api';
import { manageAccess } from '../../lib/mutations';
import type { AccountRow, ProjectList } from '../../lib/types';

export const route = {
  preload: ({ params }) => {
    void getSession();
    void getAccount(params.username!);
    void getProjects();
  },
} satisfies RouteDefinition;

type Project = ProjectList['projects'][number];
const text = (form: FormData, field: string) => String(form.get(field) ?? '').trim();

function Account(props: { account: AccountRow; projects: Project[]; isSelf: boolean }) {
  const report = useReport();
  const confirm = useConfirm();
  const a = () => props.account;
  const id = () => `acct-${a().username}`;
  const levelOf = (project: string) => a().grants.find((g) => g.project === project)?.level ?? 'none';

  const saveRole = (e: SubmitEvent) => {
    e.preventDefault();
    const role = text(new FormData(e.currentTarget as HTMLFormElement), 'role');
    void report(
      manageAccess({ action: 'set_role', username: a().username, role }),
      `${a().name} is now a${role === 'admin' ? 'n' : ''} ${role}.`,
    );
  };
  const setActive = async (active: boolean) => {
    if (!active) {
      const sure = await confirm({
        title: `Deactivate ${a().name}?`,
        consequence: 'They can no longer sign in and their tokens stop working. You can reactivate the account later.',
        action: 'Deactivate',
      });
      if (!sure) return;
    }
    void report(
      manageAccess({ action: active ? 'reactivate_account' : 'deactivate_account', username: a().username }),
      `${a().name} ${active ? 'reactivated' : 'deactivated'}.`,
    );
  };
  let twoFactorHeading: HTMLHeadingElement | undefined;
  const resetTwoFactor = async () => {
    const sure = await confirm({
      title: `Reset two-factor authentication for ${a().name}?`,
      consequence: `This turns it off, so ${a().name} signs in with their password alone and can set it up again. An admin is asked to set it up again straight away.`,
      action: 'Reset',
    });
    if (!sure) return;
    void report(manageAccess({ action: 'reset_two_factor', username: a().username }), `Two-factor authentication reset for ${a().name}.`);
  };
  // The reset button goes once it is off: focus moves to the section's heading.
  createEffect(
    () => a().two_factor,
    (on, prev) => {
      if (prev === true && on === false) twoFactorHeading?.focus();
    },
  );
  const setPassword = async (e: SubmitEvent) => {
    e.preventDefault();
    const formEl = e.currentTarget as HTMLFormElement;
    const password = String(new FormData(formEl).get('password') ?? '');
    const ok = await report(
      manageAccess({ action: 'set_password', username: a().username, password }),
      `Password set for ${a().name}. They have been signed out and must sign in with the new password.`,
    );
    if (ok) formEl.reset();
  };
  const saveGrants = async (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget as HTMLFormElement);
    const changed = props.projects.filter((p) => text(form, `grant-${p.key}`) !== levelOf(p.key));
    if (!changed.length) return void report(Promise.resolve({ ok: true as const }), 'No changes to save.');
    for (const p of changed) {
      const level = text(form, `grant-${p.key}`);
      const ok = await report(
        manageAccess({ action: 'set_grant', username: a().username, project: p.key, level }),
        `${a().name}: ${level === 'none' ? 'no' : level} access to ${p.name}.`,
      );
      if (!ok) return;
    }
  };

  return (
    <>
      <h1 class="mt-2 text-2xl font-semibold">{a().name}</h1>
      <p class="text-sm text-muted">
        @{a().username} · {a().role}
        {a().is_agent ? ' · agent' : ''}
        {a().email ? ` · ${a().email}` : ''}
        {a().active ? '' : ' · deactivated'}
        {props.isSelf ? ' · you' : ''}
      </p>

      <Show
        when={!props.isSelf}
        fallback={
          <p class="mt-3 text-sm text-muted">
            You can't change your own role or deactivate yourself: ask another admin. Change your own name, email and password on the
            Account page.
          </p>
        }
      >
        <form class="mt-3 flex flex-wrap items-end gap-2" onSubmit={saveRole}>
          <div>
            <label class="label" for={`${id()}-role`}>
              Role
            </label>
            <RoleSelect id={`${id()}-role`} value={a().role} />
          </div>
          <button class="btn" type="submit">
            Save role
          </button>
          <button class={['btn', { 'btn-danger': a().active }]} type="button" onClick={() => setActive(!a().active)}>
            {a().active ? 'Deactivate' : 'Reactivate'}
          </button>
        </form>
      </Show>

      {/* Your own are changed on the Account page, where the email asks for your password. */}
      <Show when={!props.isSelf}>
        <h2 class="mt-8 text-lg font-semibold">Name and email</h2>
        <p class="mt-1 text-sm text-muted">
          A person signs in with their email. Changing it signs them out of every browser; their password and tokens stay as they are.
        </p>
        <NameAndEmail account={a()} self={false} />
      </Show>

      <h2 class="mt-8 text-lg font-semibold">Project access</h2>
      <Show
        when={a().role === 'member'}
        fallback={<p class="mt-3 text-sm text-muted">Has full access to every project through the {a().role} role.</p>}
      >
        <Show when={props.projects.length} fallback={<p class="mt-3 text-sm text-muted">There are no projects to grant access to yet.</p>}>
          <form class="mt-3" onSubmit={saveGrants}>
            <ul class="flex flex-col gap-2">
              <For each={props.projects} keyed={(p) => p.key}>
                {(p) => (
                  <li class="flex items-center gap-2">
                    <label class="min-w-0 flex-1 text-sm" for={`${id()}-grant-${p().key}`}>
                      {p().name} ({p().key})
                    </label>
                    <select class="field w-auto" id={`${id()}-grant-${p().key}`} name={`grant-${p().key}`}>
                      <For each={['none', 'read', 'write']}>{(l) => <option selected={l === levelOf(p().key)}>{l}</option>}</For>
                    </select>
                  </li>
                )}
              </For>
            </ul>
            <button class="btn mt-2" type="submit">
              Save access
            </button>
          </form>
        </Show>
      </Show>

      {/* Only people sign in with a password: that takes an email. Your own is changed on the Account page. */}
      <Show when={a().email && !props.isSelf}>
        <h2 class="mt-8 text-lg font-semibold">Password</h2>
        <form class="mt-3 flex flex-wrap items-end gap-2" onSubmit={setPassword}>
          <div>
            <label class="label" for={`${id()}-password`}>
              New password (at least 8 characters)
            </label>
            <input
              class="field"
              id={`${id()}-password`}
              name="password"
              type="password"
              required
              minlength="8"
              maxlength="200"
              autocomplete="new-password"
            />
          </div>
          <button class="btn" type="submit">
            Set password
          </button>
        </form>
        <p class="mt-2 text-sm text-muted">
          This replaces the current password and signs {a().name} out of every browser. Their tokens keep working.
        </p>
      </Show>

      {/* Your own is on the Account page. Accounts that work through tokens alone have none. */}
      <Show when={a().email && !props.isSelf}>
        <h2 class="mt-8 text-lg font-semibold" tabindex="-1" ref={(el) => (twoFactorHeading = el)}>
          Two-factor authentication
        </h2>
        <p class="mt-1">{a().two_factor ? 'Two-factor authentication is on.' : 'Two-factor authentication is off.'}</p>
        <Show when={a().two_factor}>
          <p class="mt-1 text-sm text-muted">
            If {a().name} has lost their authenticator and their recovery codes, reset it so they can sign in with their password.
          </p>
          <button type="button" class="btn mt-2" onClick={resetTwoFactor}>
            Reset two-factor authentication
          </button>
        </Show>
      </Show>

      <h2 class="mt-8 text-lg font-semibold">Tokens</h2>
      <Tokens username={props.isSelf ? undefined : a().username} />
    </>
  );
}

export default function AccountPage() {
  const params = useParams();
  const session = createMemo(() => getSession());
  const result = createMemo(() => getAccount(params.username!));
  const projectsResult = createMemo(() => getProjects());
  const account = () => {
    const r = result();
    return r?.ok ? r.data.account : null;
  };
  const projects = () => {
    const r = projectsResult();
    return r?.ok ? r.data.projects : [];
  };
  return (
    <main id="main" class="mx-auto w-full max-w-3xl p-6">
      <p>
        <a class="text-accent underline" href="/people">
          All accounts
        </a>
      </p>
      <Show
        when={account()}
        fallback={
          <>
            <Title>Account not found - Toralane</Title>
            <h1 class="mt-2 text-2xl font-semibold">Account not found</h1>
            <p class="mt-2 text-muted">
              {session().me?.can.manage_access
                ? `There is no account with the username ${params.username}.`
                : 'Only admins can manage accounts, roles and project access. Ask an admin.'}
            </p>
          </>
        }
      >
        {(a) => (
          <>
            <Title>{`${a().name} - People - Toralane`}</Title>
            <Account account={a()} projects={projects()} isSelf={a().username === session().me?.username} />
          </>
        )}
      </Show>
    </main>
  );
}
