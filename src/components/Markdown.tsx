// Renders user-written Markdown. The HTML is sanitised and only ever set on
// the client: the server sends the raw text, which also works without JS.
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { createEffect, createMemo } from 'solid-js';

let configured = false;
function sanitise(html: string): string {
  if (!configured) {
    configured = true;
    // Links in user content open in a new tab and never get a handle on this page.
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A') {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer nofollow');
      }
    });
  }
  // No remote images until attachments exist (P3): an <img> would let task
  // text make every reader's browser call an arbitrary server.
  return DOMPurify.sanitize(html, { FORBID_TAGS: ['img', 'picture', 'video', 'audio', 'iframe', 'form', 'input', 'style'] });
}

/** A task id as written: the project key in capitals, a hyphen, the number. Whole words only. */
const TASK_ID = /(?<![A-Za-z0-9_])[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,8}(?![A-Za-z0-9_])/g;

/**
 * Turns the ids of known tasks into links, in the text only: not in code, and not inside a link
 * the author made. The links are built as elements after sanitising, from the task list alone.
 */
function linkTasks(root: HTMLElement, tasks: Map<string, string>, href: (id: string) => string) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!(n.parentElement as HTMLElement).closest('a, code, pre')) texts.push(n as Text);
  }
  for (const text of texts) {
    const value = text.data;
    const parts: (string | HTMLAnchorElement)[] = [];
    let at = 0;
    for (const match of value.matchAll(TASK_ID)) {
      const title = tasks.get(match[0]);
      if (title === undefined) continue;
      parts.push(value.slice(at, match.index));
      const a = document.createElement('a');
      a.href = href(match[0]);
      a.textContent = match[0];
      // The id alone says little when read out: name the link by the task's title too.
      a.setAttribute('aria-label', `${match[0]}: ${title}`);
      // The router then opens the task without scrolling the board back to the top.
      a.setAttribute('noscroll', '');
      parts.push(a);
      at = match.index + match[0].length;
    }
    if (!parts.length) continue;
    parts.push(value.slice(at));
    text.replaceWith(...parts);
  }
}

export function Markdown(props: {
  text: string;
  class?: string;
  /** Tasks whose ids in the text become links to them. */
  tasks?: { id: string; title: string }[];
  taskHref?: (id: string) => string;
}) {
  let el!: HTMLDivElement;
  // The task list is fetched again with every refresh. Compare what is in it, so the text is only
  // rebuilt (and focus on a link inside it only lost) when something really changed.
  const known = createMemo(() => JSON.stringify((props.tasks ?? []).map((t) => [t.id, t.title])));
  createEffect(
    // The address of a link can depend on where the reader is (the board's filters): asking for
    // one here makes the text follow that too.
    () => [props.text, known(), props.taskHref?.('A-1')] as const,
    ([text, tasks]) => {
      el.innerHTML = sanitise(marked.parse(text, { async: false, breaks: true }));
      el.classList.remove('whitespace-pre-wrap');
      const href = props.taskHref;
      if (href && tasks !== '[]') linkTasks(el, new Map(JSON.parse(tasks) as [string, string][]), href);
    },
  );
  return (
    <div ref={el} class={['prose-toralane text-sm break-words whitespace-pre-wrap', props.class]}>
      {props.text}
    </div>
  );
}
