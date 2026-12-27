# Toralane: agent-first Kanban board (spec)

**Status:** Draft v0.5 · **Owner:** luceus · **Date:** 3 Dec 2026
"Toralane" is a placeholder name.

## 1. Summary

Toralane is a Kanban project management tool in which AI agents are first-class users. Humans use a web UI and agents use an MCP server. Both go through the same service layer, use the same accounts, and are subject to the same permissions.

## 2. Goals and non-goals

**Goals**

- Provide standard Kanban features: projects, customisable columns, tasks, assignment, review, labels, subtasks, dependencies, milestones, comments, attachments, and activity history.
- Give agents full feature parity through MCP. Nothing is UI-only.
- Use one identity and permission model for humans and agents.
- Be fast, keyboard-driven, and WCAG 2.2 AA conformant.
- Make agent work safe: retries don't duplicate, mistakes are reversible, and every change is attributed.

**Non-goals (v1)**

- Running or hosting agents. Toralane is the board, not the agent runtime.
- A separate agent permission system or per-task ACLs.
- Sprints, time tracking, Gantt charts, or custom fields. Milestones have no capacity, velocity, or automatic rollover.
- Approval chains. A task has one reviewer and one review step.
- File versioning, or in-browser previews of anything other than images and text.
- Multi-tenant SaaS. v1 is one organisation per instance.

## 3. What "agent-first" means

1. **One service layer.** The web UI's server functions, the REST API, and the MCP server all call the same service layer, which is the only place authorisation and validation happen.
2. **Semantic structure.** Column names are free text, but each column maps to a fixed category, so an agent can tell "in progress" from "awaiting review" from "done" in any project.
3. **Safe to retry.** Creates accept idempotency keys, updates accept an expected version, and nothing is hard-deleted by a normal write. (A deleted comment, for example, is hidden but kept in the database.)
4. **Compact responses.** Tools return short structured results with human-readable IDs (`WEB-142`), not full object dumps.
5. **Coordination built in.** Atomic claiming stops two agents picking up the same task, and a cursor-based update feed lets an agent catch up without re-reading the board.

## 4. Data model

| Entity         | Notes                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account        | A human or agent identity with a role of `admin`, `manager`, or `member`.                                                                            |
| Project        | Has a short key (`WEB`), a name, a description, and settings.                                                                                        |
| Column         | Belongs to a project. Has a name, position, category, and optional WIP limit.                                                                        |
| Task           | Belongs to a project and sits in exactly one column.                                                                                                 |
| Label          | Belongs to a project. Has a name and a colour.                                                                                                       |
| Milestone      | Belongs to a project. Groups tasks towards a target.                                                                                                 |
| Dependency     | A directed link: task A blocks task B.                                                                                                               |
| Comment        | Markdown, attached to a task, with `@mentions`. Its author can edit it (it is then marked as edited, and the earlier text is not kept) or delete it. |
| Attachment     | A file attached to a task or a project.                                                                                                              |
| Grant          | Gives one member account `read` or `write` on one project.                                                                                           |
| Activity event | An immutable record of one change.                                                                                                                   |

### 4.1 Columns and categories

Managers and admins can add, rename, reorder, and remove columns per project. Each column has one category:

| Category    | Meaning                        | Default column   |
| ----------- | ------------------------------ | ---------------- |
| `backlog`   | Not yet planned                | Backlog          |
| `ready`     | Planned and available to start | Todo             |
| `active`    | Being worked on                | In Progress      |
| `blocked`   | Stalled for a stated reason    | Blocked          |
| `review`    | Work finished, awaiting review | Ready for Review |
| `done`      | Completed                      | Done             |
| `cancelled` | Will not be done               | (none)           |

- The default board order is Backlog, Todo, In Progress, Blocked, Ready for Review, Done.
- A project must have at least one `ready`, one `active`, and one `done` column. A `review` column is optional and can be removed.
- Moving a task into a `blocked` column requires a `blocked_reason`.
- WIP limits are soft: exceeding one succeeds with a warning.
- A column can only be removed once its tasks have been moved elsewhere.

### 4.2 Tasks

| Field         | Type      | Notes                                                                                                  |
| ------------- | --------- | ------------------------------------------------------------------------------------------------------ |
| `id`          | string    | Project key plus sequence number, e.g. `WEB-142`. Never reused.                                        |
| `title`       | string    | Required, up to 200 characters.                                                                        |
| `description` | Markdown  | Optional.                                                                                              |
| `column`      | reference | Required. Defaults to the first `backlog` column, or the first `ready` column if the project has none. |
| `position`    | rank      | Fractional ordering within the column. New arrivals go to the bottom; in a `done` column, to the top.  |
| `assignee`    | account   | Zero or one. Must have write access to the project, by grant or by role.                               |
| `reviewer`    | account   | Zero or one. Must have write access to the project and can't be the assignee. See 4.7.                 |
| `labels`      | list      | Zero or more from the project's labels.                                                                |
| `milestone`   | reference | Zero or one from the project's milestones.                                                             |
| `priority`    | enum      | `none`, `low`, `medium`, `high`, `urgent`.                                                             |
| `due_date`    | date      | Optional.                                                                                              |
| `parent`      | task      | Set on subtasks only.                                                                                  |
| `version`     | integer   | Incremented on every change.                                                                           |

### 4.3 Subtasks

- A subtask is a full task with a `parent`. It has its own column, assignee, reviewer, and comments.
- Nesting is one level deep in v1.
- A subtask always follows its parent's milestone and can't be set separately.
- The parent shows a progress count (for example, 3 of 5 done). A subtask in review counts as open.
- Closing a parent with open subtasks succeeds with a warning.

### 4.4 Dependencies

- The only relation is "A blocks B". The graph must be acyclic, and a write that would create a cycle is rejected.
- A task has a derived `is_blocked` flag while any of its blockers is outside `done` or `cancelled`. This is separate from sitting in a `blocked` column.
- A blocker in review still blocks its dependents, because unreviewed work may change.
- Dependencies are advisory by default: starting a blocked task succeeds with a warning. A per-project setting, `enforce_dependencies`, turns the warning into an error.
- Cross-project dependencies are allowed. Creating one needs write on the blocked task's project and read on the blocker's.
- A user without access to the blocker's project sees only "blocked by 1 task you can't access".

**Task references.** Separate from dependencies, and with no effect on them: a task id written in a description or comment (`WEB-142`: the project key in capitals, a hyphen, the number, as a whole word) connects the two tasks.

- Where the text is shown, the id is a link to the task, named by the id and the task's title. Ids inside code are left as text.
- The task that is named lists the tasks that name it under "Mentioned in", so the connection can be followed from both ends.
- References are read from the text itself, so they follow every edit, need no separate upkeep, and cover text written before the feature existed. A task named before it exists is linked once it does.
- A task in a project the reader can't see, or in an archived project, stays plain text and is not listed (5.3).
- `get_task` returns both ends: `references` and `mentioned_in`, each entry the task's id, title, column and whether it is archived.

### 4.5 Milestones

- A milestone belongs to one project and has a name, an optional description, an optional target date, and a status of `open` or `closed`.
- Progress is derived: top-level tasks in `done` out of all top-level tasks, excluding `cancelled`. Tasks in review don't count as done.
- Closing a milestone with open tasks succeeds with a warning.
- Deleting a milestone clears the field on its tasks and records that in activity.
- Managers and admins create, edit, close, and delete milestones. Members with write can set a task's milestone.

### 4.6 Attachments

- Files can be attached to a task or to a project. Project-level attachments are for reference documents such as a spec.
- Each attachment records a filename, media type, size, checksum, uploader, and upload time.
- The default size limit is 25 MB per file, and an admin sets the instance storage quota.
- Re-uploading a file with the same name creates a second attachment.
- Images attached to a task can be embedded in its description and comments.
- Removal is a soft delete, like archiving: restorable for 30 days by a manager or admin, then permanently deleted with the stored file.

### 4.7 Review

**The review step**

- A task is in review while it sits in a `review` column. Approving it is a move to a `done` column, and sending it back is a move to an `active` column.
- Moving a task into review doesn't change its assignee. The person or agent who did the work stays the owner until it is done.
- Sending a task back needs no reason. Feedback goes in a comment.

**The reviewer**

- `reviewer` names the account asked to review the task. It can be set at any time by anyone with write access, including in the same call that moves the task into review.
- The reviewer and the assignee must be different accounts. A write that would make them the same is rejected with `validation_failed`.
- Moving a task into review with no reviewer succeeds with a warning.
- The reviewer is notified when a task they are named on enters a `review` column, and when they are set or changed as reviewer on a task already there.
- The assignee is notified when the task leaves review, and told whether it was approved or sent back.
- Any account with write access can approve or send back a task, not only the named reviewer. Activity records who did.
- The reviewer stays on the task after it is done, as a record of who was asked.

**The self-approval rule**

Each project has a `prevent_self_approval` setting, off by default. Managers and admins can change it. When it is on:

- A task needs an assignee before it can enter a `done` column.
- The move into `done` is rejected with `permission_denied` if the caller is the assignee, or has been the assignee at any point since the task last entered an `active` column.
- The rule applies whichever column the task comes from, so skipping the review column doesn't avoid it.
- The rule applies to every role, including managers and admins.
- Moving a task to `cancelled` and archiving it are not approval and are not restricted.
- Turning the setting on warns if fewer than two accounts have write access to the project.
- Changes to the setting are recorded in project activity and the audit log.

Two limits follow from the account model:

- **The rule compares accounts, not clients.** A person and an agent on that person's account are the same account, so that person can't approve the agent's work. For a human check on agent output, run the agent on a dedicated account.
- **The rule sees the assignee of record, not who did the work.** An account that works on a task assigned to someone else can still approve it. Activity shows this, but the rule doesn't stop it.

## 5. Accounts and permissions

### 5.1 Accounts

- Humans and agents use the same kind of account. An agent logs in to an account and has exactly that account's permissions.
- Two patterns are supported:
  - **Delegated:** a person connects their agent to their own account.
  - **Dedicated:** an admin creates an account for an agent, such as `triage-bot`.
- An account can carry an `is_agent` flag. It only adds a badge in the UI and has no effect on authorisation. The rule that admins must have two-factor authentication (§5.4) does not look at the flag either: it applies to signing in with a password, in a browser, and an account that works through tokens alone has no sign-in to protect.

### 5.2 Roles and grants

Every account has one role, set by an admin:

- **Admin:** full access to everything.
- **Manager:** full access to every project and its configuration, but no access to accounts, roles, grants, or other accounts' tokens.
- **Member:** no access by default. An admin grants `read` or `write` per project.

| Action                                                                        | Member, no grant | Member, read | Member, write | Manager | Admin |
| ----------------------------------------------------------------------------- | ---------------- | ------------ | ------------- | ------- | ----- |
| See the project: tasks, comments, activity, milestones, and who holds grants  | no               | yes          | yes           | yes     | yes   |
| List and download attachments                                                 | no               | yes          | yes           | yes     | yes   |
| Create, edit, move, and archive tasks and subtasks                            | no               | no           | yes           | yes     | yes   |
| Comment, assign, set reviewer, apply labels, set milestone, edit dependencies | no               | no           | yes           | yes     | yes   |
| Edit or delete a comment they wrote                                           | no               | no           | yes           | yes     | yes   |
| Edit a comment someone else wrote                                             | no               | no           | no            | no      | no    |
| Delete a comment someone else wrote                                           | no               | no           | no            | yes     | yes   |
| Add or remove task attachments                                                | no               | no           | yes           | yes     | yes   |
| Configure columns, labels, milestones, and project settings                   | no               | no           | no            | yes     | yes   |
| Add or remove project-level attachments                                       | no               | no           | no            | yes     | yes   |
| Create and archive projects                                                   | no               | no           | no            | yes     | yes   |
| Restore archived tasks and projects, and removed attachments                  | no               | no           | no            | yes     | yes   |
| Permanently delete archived items and attachments                             | no               | no           | no            | no      | yes   |
| Manage accounts, roles, and grants                                            | no               | no           | no            | no      | yes   |
| Create or revoke tokens for other accounts                                    | no               | no           | no            | no      | yes   |
| View the instance audit log                                                   | no               | no           | no            | no      | yes   |

- **Managers don't need grants.** Their role gives access to all projects. A manager demoted to member keeps only the explicit grants an admin has given them.
- **Permanent deletion is admin-only.** It is the one irreversible action.
- **The instance audit log is admin-only.** It includes account and grant changes. Managers still see per-project activity.
- **Workflow rules bind every role.** Cycle rejection, required columns, and the self-approval rule in 4.7 are validation, not access, so they apply to managers and admins too.

### 5.3 Enforcement rules

- Every request is checked in the service layer against the calling account.
- A project the account has no access to behaves as if it doesn't exist (`not_found`). This applies to search, mentions, and dependency links too.
- An account attempting something above its access gets `permission_denied`, with a message naming the grant or role it would need.
- Grant and role changes take effect on the next request. Removing an account's access doesn't delete its past work.
- Only admins can change an account's role, and no account can change its own.
- An instance must always have at least one admin. There is no minimum number of managers.
- A project created by a manager is invisible to members until an admin adds grants. The project settings page shows a "no members have access yet" notice with a link to request grants from an admin.

### 5.4 Authentication

| Method                | Used by                       | Details                                                                                                |
| --------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| Browser session       | Humans in the web UI          | Email and password, then a code if two-factor authentication is on. OIDC single sign-on is not built.  |
| OAuth 2.1             | Agents on a delegated account | The user approves the MCP client in a browser.                                                         |
| Personal access token | Headless agents               | Created by the account owner or an admin, shown once, stored hashed, revocable, 90-day default expiry. |

Tokens carry the account's full permissions. They can't be narrowed in v1 (see open questions).

**Passwords.** A person changes their own password with the current one (Account page, `POST /account/password`). An admin can set a new password for any account that has an email (People page, the `set_password` action of `manage_access`); this is how a forgotten password is recovered until email exists. Either way the account's other browser sessions are signed out and its tokens keep working. Changing your own password is not an MCP tool, so that passwords stay out of model context. A "forgot password" link that emails a reset link needs outgoing email and comes with it.

**Name and email.** An account's display name and email can be changed; its username cannot. An admin changes them for any account (People page, the `update_account` action of `manage_access`). Each person changes their own on the Account page (`PATCH /account`): the name freely, the email with their current password, which is why that is not an MCP tool. The email is the address a person signs in with, so a change is applied to the sign-in as well, is refused if another account has the address (capitals are ignored), and signs the person out of their browser sessions, except the one they made the change in. The password and tokens stay as they are. The email of an account that signs in cannot be removed; an account that only uses tokens may have none.

**Two-factor authentication.** A person can add a second step to their sign-in: a six-digit code from an authenticator app (TOTP, RFC 6238: SHA-1, six digits, 30 seconds, one step either side accepted).

- **Setting up** is on the Two-factor authentication page, reached from the Account page (`manage_two_factor`; REST `GET` and `POST /account/two-factor`, `POST /account/two-factor/confirm`). Starting gives a setup key, shown as a QR code and as text to type or copy. It is on only once a code from the app has been entered, so a mistyped key locks nobody out.
- **Recovery codes.** Turning it on gives ten single-use codes, shown once, with a button to copy them. One can be typed in place of the app's code at sign-in and is then spent. The page says how many are left and can make a new set, which stops the old ones working (`POST /account/two-factor/recovery-codes`).
- **Signing in.** The page asks for the code after the password, before any session exists: the password alone never opens a session, and a wrong password gets the same answer whether or not the account has two-factor authentication. A code works once. After five wrong codes in a row the account takes no codes for 15 minutes.
- **Turning it off, or setting it up on a new device,** asks for the current password (`POST /account/two-factor/disable`; `current_password` on `POST /account/two-factor`). A new device gets a new key and new recovery codes; the old device works until the new one is confirmed.
- **Admins must have it.** An admin who signs in without it is shown the setup in place of every page, and the service layer refuses their browser session every other operation until it is on. This applies to sessions that are already open when someone is made an admin or the rule arrives with an update. Making someone an admin does not need them to have it first. An admin cannot turn theirs off, only set it up again. The rule is about password sign-ins: personal access tokens and OAuth clients work without a second factor, for admins too, so agents are not affected.
- **Losing the device.** An admin can reset another account's two-factor authentication (People page, the `reset_two_factor` action of `manage_access`, `POST /accounts/:username/two-factor/reset`), which turns it off; nobody can reset their own. A sole admin who loses both the device and the recovery codes has to remove their row from the `two_factor` table in the database.
- **Storage.** The key is encrypted with a key derived from `BETTER_AUTH_SECRET` (after a change of that secret the keys cannot be read: codes from the app stop working, recovery codes still work, and setting up again repairs it). Recovery codes are stored hashed, like tokens.
- `manage_two_factor` is not an MCP tool, so keys, codes and passwords stay out of model context. Whether an account has it on is not secret: `whoami` and the account actions of `manage_access` report it as `two_factor`.

### 5.5 Attribution

Every activity event records the account, the client (web UI, OAuth client name, or token name), and the time. The UI shows this as "luceus via Claude Code", so delegated agent actions are distinguishable from the person's own.

## 6. MCP server

### 6.1 Transport and auth

- The server targets MCP revision 2026-07-28 over Streamable HTTP at a single `/mcp` endpoint.
- It is stateless. That revision removed protocol-level sessions and requires tool lists not to vary per connection ([changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)).
- It acts as an OAuth 2.1 resource server: it publishes Protected Resource Metadata, validates token audience, and supports Client ID Metadata Documents ([authorization spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)).
- Personal access tokens are accepted as bearer tokens on the same endpoint.
- A thin stdio wrapper is provided for local clients. It reads a token from the environment and proxies to the HTTP endpoint.

### 6.2 Tool design rules

- The tool list is the same for every account. Permissions are enforced at call time, and `whoami` tells the agent what it can do.
- Tools accept task IDs, project keys, usernames, and names for columns, labels, and milestones. Agents never need internal UUIDs.
- List results default to 25 items with a cursor. `search_tasks` also returns `total` and `pages`, and takes a `page` number instead of a cursor to jump. Fields are summary-level unless `detail: "full"` is passed.
- Every tool sets the MCP `readOnlyHint`, `destructiveHint`, and `idempotentHint` annotations accurately.
- Write tools return the updated task summary plus any `warnings`, such as a WIP limit exceeded, a task still blocked, or a task entering review with no reviewer.
- User-written text (titles, descriptions, comments, filenames, file contents) appears only in clearly named content fields, never in tool descriptions or error messages.

### 6.3 Tool catalogue

The access column shows the minimum needed. `read` and `write` mean a grant at that level or a higher role, and `manager` means manager or admin.

| Tool                | Access  | Purpose                                                                                                                                                                                                                                                                                                |
| ------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `whoami`            | any     | Return the account, its role, and its access to each project.                                                                                                                                                                                                                                          |
| `list_projects`     | read    | List accessible projects. `text` narrows the list to projects whose name or key holds every word.                                                                                                                                                                                                      |
| `get_project`       | read    | Return columns with categories, labels, milestones with progress, members, settings, and project-level attachment metadata.                                                                                                                                                                            |
| `search_tasks`      | read    | Filter by project, column, category, assignee, reviewer, label, milestone, priority, blocked state, text, or updated-since.                                                                                                                                                                            |
| `get_task`          | read    | Return the full task: description, reviewer, subtasks, dependencies, recent comments, attachment metadata, the tasks its text names (`references`) and the tasks that name it (`mentioned_in`).                                                                                                        |
| `next_tasks`        | read    | Return unblocked tasks in `ready` columns, assigned to the caller or unassigned, ordered by priority then position. Accepts a `milestone` filter.                                                                                                                                                      |
| `get_updates`       | read    | Return activity since a cursor, optionally limited to events that involve the caller: assigned, mentioned, review requested, review outcome, or a blocker cleared.                                                                                                                                     |
| `get_attachment`    | read    | Return an attachment's content or a download link.                                                                                                                                                                                                                                                     |
| `create_task`       | write   | Create a task, optionally with `reviewer`, `milestone`, `blocked_by`, and a `subtasks` array. Accepts `idempotency_key`.                                                                                                                                                                               |
| `update_task`       | write   | Patch title, description, assignee, reviewer, labels, milestone, priority, or due date. Accepts `expected_version`. Labels are replaced as a set with `labels`, or changed one at a time with `add_labels` and `remove_labels`. Takes `tasks` in place of `task` to give several tasks the same patch. |
| `move_task`         | write   | Move to a column (by name or category) and position. Takes `blocked_reason` for `blocked` columns and an optional `reviewer` for `review` columns. Takes `tasks` in place of `task`: the tasks land together at the place asked for, in the order given.                                               |
| `claim_task`        | write   | Atomically assign the task to the caller and move it to the first `active` column. Fails with `conflict` if someone else holds it.                                                                                                                                                                     |
| `add_comment`       | write   | Add a Markdown comment. Accepts `idempotency_key`.                                                                                                                                                                                                                                                     |
| `edit_comment`      | write   | Replace the text of a comment the caller wrote, by comment id. The comment is marked with `edited_at`.                                                                                                                                                                                                 |
| `delete_comment`    | write   | Delete a comment, by comment id (it is hidden, not removed from the database): the caller's own, or anyone's for a manager or admin.                                                                                                                                                                   |
| `set_dependencies`  | write   | Add or remove blockers on an existing task.                                                                                                                                                                                                                                                            |
| `add_attachment`    | write   | Attach a file to a task. Attaching to a project needs manager.                                                                                                                                                                                                                                         |
| `remove_attachment` | write   | Soft-delete a task attachment. Project-level attachments need manager.                                                                                                                                                                                                                                 |
| `archive_task`      | write   | Archive a task. A manager or admin can restore it. Takes `tasks` in place of `task`.                                                                                                                                                                                                                   |
| `restore_task`      | manager | Restore an archived task to the bottom of the column it was archived from (top of a done column).                                                                                                                                                                                                      |
| `manage_project`    | manager | Create, update, archive, or restore projects, columns, labels, and milestones, and change project settings.                                                                                                                                                                                            |
| `manage_access`     | admin   | Create or deactivate accounts, set roles, set grants, set a person's password, and change an account's name or email.                                                                                                                                                                                  |
| `get_release_notes` | any     | Return the running version and what changed in each version, newest first; `since` limits it to newer versions.                                                                                                                                                                                        |

**Several tasks in one call**

- `update_task`, `move_task` and `archive_task` take `tasks`, a list of task IDs, in place of `task`. There is no limit on its length.
- Each task is checked and changed by the same rules as on its own. A task that is refused is left as it was, and the others are still changed.
- The answer is `results`, one entry per task in the order given (`id`, `ok`, then `task` or `error` and `message`), with `changed`, `failed` and `warnings`.
- `expected_version` is for one task only.
- Over REST: `PATCH /tasks`, `POST /tasks/move` and `POST /tasks/archive`, with `tasks` in the body.

**`blocked_by` rules**

- Entries are task IDs, or `$`-prefixed references to subtasks in the same call that declare a `ref`.
- Permissions match `set_dependencies`: write on this project and read on the blocker's.
- The call is atomic. If a blocker isn't found or a cycle would form, nothing is created.
- Creating a blocked task directly in an `active` column follows the same warn-or-reject rule as moving it there.

```json
{
  "project": "TORALANE",
  "title": "REST API for tasks",
  "milestone": "Core",
  "blocked_by": ["TORALANE-3"],
  "subtasks": [
    { "ref": "crud", "title": "Task CRUD endpoints" },
    { "title": "Cursor pagination on list endpoints", "blocked_by": ["$crud"] }
  ],
  "idempotency_key": "toralane-setup-rest"
}
```

**Review over MCP**

- **Submitting:** one `move_task` call moves the task into review and names the reviewer.
- **Finding review work:** a reviewing agent calls `search_tasks` with `category: "review"` and its own username as `reviewer`, or polls `get_updates` for review requests.
- **Approving or sending back:** both are `move_task` calls, to a `done` or an `active` column. There are no separate review tools.

```json
{ "task": "TORALANE-12", "column": "Ready for Review", "reviewer": "maya" }
```

**Attachment transfer**

- **Upload, inline:** text files up to 256 KB go in a `content` argument. This covers most of what agents produce, such as Markdown, logs, and patches.
- **Upload, by link:** for anything larger or binary, the tool returns a short-lived, single-use upload link. The attachment appears once the upload completes and its checksum matches.
- **Download:** text comes back inline with paging, images under 5 MB as MCP image content, and everything else as a short-lived download link.

### 6.4 Errors

Errors use a small fixed set of codes: `not_found`, `permission_denied`, `conflict`, `validation_failed`, `rate_limited`, and `limit_exceeded`. Each carries a message saying what to do next.

- A `conflict` from a version mismatch includes the current task state, so the agent can re-apply its change without another read.
- A `permission_denied` from the self-approval rule names the reviewer, if there is one, and says who else can approve.
- `limit_exceeded` covers the file size limit and the storage quota. The message states the limit and the current usage.

```json
{
  "error": "conflict",
  "message": "WEB-142 is already assigned to maya. Pick another task with next_tasks, or comment to ask for a handover.",
  "current": { "id": "WEB-142", "assignee": "maya", "column": "In Progress", "version": 7 }
}
```

```json
{
  "error": "permission_denied",
  "message": "TORALANE-12 can't be moved to Done by its assignee in this project. The reviewer is maya, and any other account with write access can also approve it.",
  "current": { "id": "TORALANE-12", "assignee": "build-bot", "reviewer": "maya", "column": "Ready for Review", "version": 4 }
}
```

## 7. REST API, events, and notifications

- The web UI talks to the server through server functions (typed server calls provided by Solid 2.0, see section 14), not through the REST API.
- Server functions are HTTP endpoints like any other. Each one authenticates the browser session and passes the account to the service layer, and contains no permission logic of its own.
- The JSON REST API mirrors the MCP capabilities and is for external callers: scripts, integrations, and anything that isn't an MCP client.
- The web UI receives live changes per project through a live server function, which streams over server-sent events.
- Agents poll `get_updates` in v1. Outbound webhooks follow in v1.1 so agents can be woken instead of polling.

### 7.1 Notifications

| Event                                                                                                    | Who is notified                                                                     |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A task is assigned                                                                                       | The new assignee                                                                    |
| An account is mentioned in a comment                                                                     | The mentioned account                                                               |
| A task enters a `review` column with a reviewer set, or its reviewer is set or changed while it is there | The reviewer                                                                        |
| A task leaves a `review` column                                                                          | The assignee, with the outcome: approved if it moved to `done`, sent back otherwise |

- No account is notified of its own action.
- Each notification goes to the account's in-app inbox, and by email if the account has opted in.
- The same events are returned by `get_updates` when it is limited to events involving the caller, along with "a blocker cleared".
- The v1.1 webhooks cover the same events.

## 8. Web UI

- **Project list:** every project the reader can open, and for managers and admins the archived ones. A "Search projects" field above the list narrows both lists to the projects whose name or key holds every word typed. It works like the board's search box: no submit, the result announced once typing pauses ("Showing 2 of 14 projects.", "No projects match."), focus stays in the box, Escape empties it, and the search is saved in the URL.
- **Board view:** columns with drag-and-drop cards. Cards show ID, title, assignee, labels, milestone, priority, subtask progress, and a blocked indicator. Cards in a review column also show the reviewer.
- **List view:** the same data as a sortable, filterable table. It is a complete alternative to the board.
- **Task panel:** opens beside the board with the description, assignee, reviewer, subtasks, dependencies, the tasks that mention this one, attachments, comments, and activity.
- **Search box:** a "Search tasks" field above the board and the list, always shown. Typing narrows the tasks to those whose title holds every word, with no submit; a task key or number ("WEB-12", "12") finds that task, and several find any of them. The result is announced once typing pauses, focus stays in the box, and Escape empties it. When nothing matches, the page says "No tasks match."
- **Changing several tasks at once:** on the board and the list, each task has a "Select" checkbox, each board column a "Select all" button, and the list one checkbox for all rows. Only tasks that show can be selected; a task the filters hide leaves the selection. Once a task is selected, a section headed "13 tasks selected" offers one form: assign to, set priority, add label, remove label, set or clear the due date, move to column (with the blocked reason when the column is blocked), plus "Archive" (which asks first) and "Clear selection". The count is announced once ticking pauses. One announcement says what the whole change did ("11 tasks changed. 2 could not be changed: TL-12, TL-30."); the refused tasks are listed on the page with the reason and stay selected, and the changed ones leave the selection. Focus stays on the action while tasks remain selected, and otherwise goes to the first task that was selected, or to the filters if it no longer shows.
- **Filter bar:** filters by assignee, reviewer, label, milestone, priority and blocked state, in a disclosure below the search box. The search text and the filters combine and are saved in the URL.
- **Inbox:** assignments, mentions, review requests, and review outcomes, each linking to its task.
- **Milestones page:** one per project, listing milestones with progress and target dates.
- **Attachments:** files can be added by drag-and-drop, paste, or a file picker button.
- **Command palette and shortcuts:** every action is reachable from the keyboard, including create, move, assign, request review, and label.
- **Projects area:** settings (including `enforce_dependencies` and `prevent_self_approval`), columns, labels, milestones, project-level attachments, and the archive. Visible to managers and admins.
- **Access area:** accounts, roles, grants, tokens, and the audit log. Visible to admins only.
- **What's new:** the first page an account loads after an update opens a dialog with that version's changes, once per account and never in the middle of work. A page lists every version.
- **Agent visibility:** agent accounts have a badge, activity shows the client used, and the board can be filtered to "changed by agents".

## 9. Accessibility

The target is WCAG 2.2 AA, verified by automated checks in CI and manual testing with NVDA and VoiceOver before each release.

- Every drag action has a non-drag equivalent: a "Move to…" menu and keyboard shortcuts for cards, and a file picker button for uploads.
- The board is navigable with arrow keys, with a visible focus indicator and logical focus order.
- Moves, assignments, upload progress, and errors are announced through a live region.
- Live updates never move focus or reorder what the user is interacting with. Bursts of agent changes are batched into one polite announcement ("6 tasks updated").
- Labels, priority, and blocked state are always conveyed with text or an icon as well as colour, and the label palette is contrast-checked.
- Milestone progress is always given as text ("7 of 12 done") as well as a bar.
- When the self-approval rule prevents a move, Done stays listed in the "Move to…" menu, marked unavailable with the reason in text. A refused drag returns the card and announces the same reason.
- Uploading an image prompts for alt text, which is used wherever the image is embedded.
- The layout reflows at 320 px width and 200% zoom, and interactive targets are at least 24 × 24 px.
- The UI honours reduced-motion and colour-scheme preferences.

## 10. Performance

| Measure                                          | Target                                                   |
| ------------------------------------------------ | -------------------------------------------------------- |
| Server function and REST reads, server-side p95  | under 100 ms                                             |
| Server function and REST writes, server-side p95 | under 200 ms                                             |
| MCP tool call, p95                               | under 300 ms                                             |
| Board with 1,000 cards, time to interactive      | under 1.5 s on a mid-range laptop                        |
| UI response to a drag or edit                    | under 100 ms (optimistic update, rolled back on failure) |
| Change visible to other clients                  | under 1 s                                                |
| Initial JavaScript, compressed                   | under 200 KB                                             |

- The sizing assumption for v1 is 200 accounts, 100 projects, and 100,000 tasks per instance.
- Long columns are virtualised.
- File transfers are outside these targets. They go directly to file storage by link, so they don't hold up task saves.

## 11. Security and safety

- **Rate limits** apply per account and per token, defaulting to 600 requests and 120 writes per minute. Uploads count as writes.
- **Reversibility:** archiving and soft removal are the only removals available below admin. Archived items are kept for 30 days by default.
- **Audit log:** append-only, with before and after values, searchable by admins.
- **Privileged agents:** an agent on an admin or manager account has that role's full powers, as the account model requires. The UI warns when a token is created for either role and recommends a dedicated member account where one would do.
- **Independent review:** with `prevent_self_approval` on, no account can complete a task it was assigned, whatever its role. An agent on a manager or admin account can turn the setting off, but that change is recorded in the audit log. The limits of the rule are set out in 4.7.
- **Prompt injection:** task text, comments, filenames, and file contents are untrusted input to any agent that reads them. The field separation in 6.2 and the server's own instructions make that boundary explicit, but agent operators still need to treat board content as data.
- **Transfer links:** authorisation is checked when a download or upload link is issued. Links expire within minutes and there are no public links.
- **File serving:** files are served from a separate origin and forced to download, except for safe image types. This prevents an uploaded HTML or SVG file from running in the app's origin.
- **File checks:** the media type is detected server-side, not taken from the client. An optional antivirus hook can scan uploads before they become visible.
- **Storage quota:** stops an agent filling the disk.
- **Transport:** HTTPS only, with `Origin` validation on the MCP endpoint as the MCP spec requires.

## 12. Delivery plan

| Phase            | Scope                                                                                                                                                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1: Core         | Data model including the `review` category, the three roles and grants, server functions and REST API, MCP read and write tools, basic board and task panel.                                                     |
| P2: Coordination | Dependencies with `blocked_by`, subtasks, milestones, the reviewer field, the self-approval setting, notifications and inbox, `claim_task`, `next_tasks`, `get_updates`, live updates, activity and attribution. |
| P3: Hardening    | Attachments, accessibility audit, performance targets met, Projects and Access areas, OAuth flow, rate limits, audit log.                                                                                        |
| v1.1             | Webhooks, import from Trello, Jira, and Linear, SSO polish.                                                                                                                                                      |

## 13. Open questions

1. **Token scoping.** Tokens carry the account's full permissions. Should a user be able to issue a read-only token on a write account? The v1 workaround is a dedicated account with narrower grants.
2. **Grant bottleneck.** Managers can't grant access, so every new project needs an admin before members can use it. The narrowest fix is letting the creating manager copy the grant list from an existing project, which would loosen the "no grants" rule.
3. **Groups.** Grants are per account. Team-level grants would reduce admin work at scale.
4. **Single assignee.** One assignee per task keeps ownership and claiming unambiguous. Multiple assignees would complicate `claim_task`.
5. **Subtask limits.** Subtasks nest one level and always follow their parent's milestone. Agents that decompose work recursively, or work that slips across milestones, may need more.
6. **Dependency enforcement.** Advisory by default. Agent-heavy teams may prefer enforcement on by default.
7. **Review blocks dependents.** A blocker in review still blocks. This is the safe default, but a slow review holds up everything downstream.
8. **Reviewer-only approval.** Any account with write access can approve, not only the named reviewer. A stricter setting would restrict approval to the reviewer, at the cost of tasks stalling when that reviewer is unavailable.
9. **Self-approval default.** `prevent_self_approval` is off for new projects so that single-person projects work without setup. Agent-heavy instances may want it on by default.
10. **Project-level attachments.** Only managers and admins can add them. Members with write can attach to tasks only.
11. **Whole-plan creation.** `blocked_by` avoids a second pass only if tasks are created in dependency order. A batch `create_tasks` call with references across top-level tasks would remove that constraint.
12. **Hosting.** The spec assumes a single-organisation instance. A hosted multi-tenant product changes the auth and data isolation sections.

**Owner comment**: A lot of these features - multiple assignees, multi-level subtask nesting, team grants etc. - would be great to add in a later version. Build the app in such a way that makes adding new features as easy as possible without having to rewrite large portions of the codebase.

## 14. Technology stack

Toralane is one TypeScript application on Node. A single deployable serves the web UI, server functions, REST API, auth endpoints, and `/mcp`.

| Layer            | Choice                                                      | Notes                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime          | Node, current LTS                                           | Solid's build can emit a ready-made Node server, and Better Auth ships its client-metadata fetcher for Node only.                                                 |
| App framework    | Solid 2.0 with `@solidjs/vite-plugin` start mode            | Provides SSR, server functions, middleware, and API routes. Start from the `solid-v2/fullstack` template. SolidStart is retired and doesn't support Solid 2.      |
| Routing and data | `@solidjs/router` 2.0                                       | Cached queries, live queries, and form actions.                                                                                                                   |
| UI primitives    | Kobalte 2.0                                                 | Unstyled dialogs, menus, popovers, and comboboxes that follow WAI-ARIA patterns.                                                                                  |
| Styling          | Tailwind CSS 4                                              | A matter of taste. Plain CSS with custom properties works equally well with Kobalte.                                                                              |
| Drag and drop    | `@dnd-kit/solid`                                            | Has a keyboard sensor and an accessibility plugin. Solid 2 support is unconfirmed (see risks).                                                                    |
| Long lists       | `@tanstack/solid-virtual`                                   | Virtualises long columns. Solid 2 support is unconfirmed (see risks).                                                                                             |
| Validation       | Zod 4                                                       | Each operation's input is defined once and reused by its MCP tool, REST route, and server function.                                                               |
| Database         | PostgreSQL                                                  | Transactions for `claim_task`, recursive queries for the dependency cycle check, and full-text search for `search_tasks`.                                         |
| Query layer      | Kysely with the `pg` driver                                 | A typed SQL builder. Migrations are hand-written and run by Kysely's built-in migrator. Table types are generated from the database with `kysely-codegen`.        |
| Auth             | Better Auth with `@better-auth/mcp` and `@better-auth/cimd` | Acts as the OAuth 2.1 authorization server for MCP clients, using the `mcp-2026-07-28` profile. It also handles browser sessions and OIDC sign-in.                |
| MCP server       | `@modelcontextprotocol/server` v2                           | `createMcpHandler` is a stateless, web-standard request handler that receives the caller's auth info per request. It is mounted in start mode's middleware chain. |
| File storage     | Any S3-compatible object store                              | Presigned URLs provide the short-lived transfer links and the separate origin required in section 11.                                                             |
| Tests            | Vitest, and Playwright with axe-core                        | Vitest covers the permission matrix in the service layer. Playwright with axe-core runs the automated accessibility checks in CI.                                 |

### 14.1 Integration notes

- **Shared database access:** Better Auth uses Kysely internally and accepts an existing Kysely instance, so auth and the service layer share one connection pool.
- **Two sets of migrations:** Better Auth's tables live in their own `auth` schema and are migrated by its CLI. Toralane's tables are migrated by Kysely's migrator.
- **Personal access tokens:** these are Toralane's own hashed-token table, checked on the same endpoints as OAuth tokens.
- **Optimistic updates:** Solid's `action` with `createOptimisticStore` reverts a failed write automatically, which meets the 100 ms response target in section 10 without hand-written rollback code.
- **Live updates:** Solid's `live()` server functions stream over server-sent events and the router's `liveQuery` consumes them. This is the per-project stream in section 7.

### 14.2 Risks

- **New releases:** Solid 2.0 reached stable on 17 Nov 2026 and Kobalte 2.0 on 28 Nov 2026. Expect rough edges and few community answers.
- **Drag and drop:** if `@dnd-kit/solid` doesn't support Solid 2, use dnd-kit's framework-agnostic `@dnd-kit/dom` directly.
- **Long lists:** if `@tanstack/solid-virtual` doesn't support Solid 2, use `@tanstack/virtual-core` with Solid's built-in `Repeat` component.
- **Kysely versioning:** Kysely is still on 0.x releases, and minor releases can include breaking changes. Pin the version.

## 15. Revision history

| Version | Changes                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| v0.1    | First draft.                                                                                                                   |
| v0.2    | Added the manager role, milestones, `blocked_by` on task creation, and attachments.                                            |
| v0.3    | Added the `review` column category, the reviewer field, review notifications, and the `prevent_self_approval` project setting. |
| v0.4    | The web UI now calls server functions instead of the REST API, which becomes the external API only.                            |
| v0.5    | Added the technology stack section.                                                                                            |
