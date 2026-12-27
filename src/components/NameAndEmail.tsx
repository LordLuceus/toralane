import { Show, createSignal } from 'solid-js';

import { manageAccess, updateProfile } from '../lib/mutations';
import { useAnnounce } from './announcer';

interface Saved {
  account: { name: string; email: string | null };
  signed_out: boolean;
}

/**
 * The display name and email of an account: your own on the Account page (`self`), or anyone's for
 * an admin under People. The Save button stays where it is, so focus does too.
 */
export function NameAndEmail(props: { account: { username: string; name: string; email: string | null }; self: boolean }) {
  const announce = useAnnounce();
  let passwordBox: HTMLInputElement | undefined;
  // What is typed is the user's own text: the page's data is fetched again after every write, even
  // a refused one, and must not put the saved values back over it.
  const [nameDraft, setNameDraft] = createSignal<string | null>(null);
  const [emailDraft, setEmailDraft] = createSignal<string | null>(null);
  const id = (field: string) => `ne-${props.account.username}-${field}`;

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget as HTMLFormElement);
    const name = String(form.get('name') ?? '').trim();
    const email = String(form.get('email') ?? '').trim();
    const before = props.account;
    const newName = name !== before.name;
    const newEmail = email !== (before.email ?? '');
    const settle = () => {
      setNameDraft(null);
      setEmailDraft(null);
    };
    if (!newName && !newEmail) {
      settle();
      return announce('No changes to save.');
    }
    const password = String(form.get('password') ?? '');
    if (props.self && newEmail && !password) {
      announce('Enter your password to change your email. Nothing was changed.', 'error');
      passwordBox?.focus();
      return;
    }
    // Server function arguments are JSON: only what changes is sent.
    const change = { ...(newName ? { name } : {}), ...(newEmail ? { email: email || null } : {}) };
    const res = props.self
      ? await updateProfile({ ...change, ...(newEmail ? { current_password: password } : {}) } as Parameters<typeof updateProfile>[0])
      : await manageAccess({ action: 'update_account', username: before.username, ...change });
    if (!res.ok) return announce(res.error.message, 'error');
    if (passwordBox) passwordBox.value = '';
    settle();
    const { account, signed_out } = res.data as Saved;
    if (!newEmail) return announce(`Name saved: ${account.name}.`);
    const what = newName ? 'Name and email saved' : 'Email saved';
    if (props.self) {
      return announce(
        signed_out
          ? `${what}. You now sign in with ${account.email}. Other browsers signed in to this account have been signed out.`
          : `${what}.`,
      );
    }
    if (signed_out) return announce(`${what}. ${account.name} has been signed out and now signs in with ${account.email}.`);
    if (newName) return announce(`${what}.`);
    announce(account.email ? `Email saved for ${account.name}.` : `Email removed from ${account.name}.`);
  };

  return (
    <form class="mt-3 flex max-w-sm flex-col gap-3" onSubmit={submit}>
      <div>
        <label class="label" for={id('name')}>
          Name
        </label>
        <input
          class="field"
          id={id('name')}
          name="name"
          required
          maxlength="80"
          autocomplete="off"
          value={nameDraft() ?? props.account.name}
          onInput={(e) => setNameDraft(e.currentTarget.value)}
        />
      </div>
      <div>
        <label class="label" for={id('email')}>
          Email
        </label>
        <input
          class="field"
          id={id('email')}
          name="email"
          type="email"
          maxlength="254"
          required={props.self}
          autocomplete="off"
          value={emailDraft() ?? props.account.email ?? ''}
          onInput={(e) => setEmailDraft(e.currentTarget.value)}
        />
      </div>
      <Show when={props.self}>
        <div>
          <label class="label" for={id('password')}>
            Password (only needed to change your email)
          </label>
          <input
            class="field"
            ref={passwordBox}
            id={id('password')}
            name="password"
            type="password"
            maxlength="200"
            autocomplete="current-password"
          />
        </div>
      </Show>
      <div>
        <button class="btn" type="submit">
          Save name and email
        </button>
      </div>
    </form>
  );
}
