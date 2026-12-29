import { render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { describe, expect, test } from 'vitest';

import { Markdown } from './Markdown';

function html(text: string) {
  const { container } = render(() => <Markdown text={text} />);
  flush();
  return container.querySelector('.prose-toralane')!;
}

describe('<Markdown />', () => {
  test('renders Markdown', () => {
    const el = html('## Goal\n\nShip **it**\n\n- one\n- two');
    expect(el.querySelector('h2')).toHaveTextContent('Goal');
    expect(el.querySelector('strong')).toHaveTextContent('it');
    expect(el.querySelectorAll('li')).toHaveLength(2);
  });

  test('strips scripts, event handlers and javascript: links from user content', () => {
    const el = html('<script>alert(1)</script><b onclick="alert(2)">bold</b> [x](javascript:alert) <a href="javascript:alert(3)">y</a>');
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('[onclick]')).toBeNull();
    for (const a of el.querySelectorAll('a')) expect(a.getAttribute('href') ?? '').not.toMatch(/^\s*javascript:/i);
    expect(el.querySelector('b')).toHaveTextContent('bold');
  });

  test('does not load remote images', () => {
    const el = html('![tracker](https://evil.example/pixel.png) <img src="https://evil.example/2.png">');
    expect(el.querySelector('img')).toBeNull();
  });

  describe('task ids', () => {
    const tasks = [
      { id: 'WEB-1', title: 'Test run' },
      { id: 'OPS-12', title: 'Rotate <keys>' },
    ];
    const linked = (text: string) => {
      const { container } = render(() => <Markdown text={text} tasks={tasks} taskHref={(id) => `/go/${id}`} />);
      flush();
      return container.querySelector('.prose-toralane')!;
    };

    test('become links named by id with the title as a description, which stay in this tab', () => {
      const el = linked('Related to WEB-1, **OPS-12** and WEB-10.');
      const links = [...el.querySelectorAll('a')];
      expect(links.map((a) => a.textContent)).toEqual(['WEB-1', 'OPS-12']);
      expect(links[0]).toHaveAccessibleName('WEB-1');
      expect(links[1]).toHaveAccessibleName('OPS-12');
      expect(links[0]).toHaveAccessibleDescription('Test run');
      expect(links[1]).toHaveAccessibleDescription('Rotate <keys>');
      expect(links.map((a) => a.title)).toEqual(['Test run', 'Rotate <keys>']);
      expect(links.map((a) => a.getAttribute('href'))).toEqual(['/go/WEB-1', '/go/OPS-12']);
      for (const a of links) expect(a).not.toHaveAttribute('target');
      // The text reads as before.
      expect(el.textContent).toContain('Related to WEB-1, OPS-12 and WEB-10.');
    });

    test('are left alone in code, in links that are already there, and when the task is not known', () => {
      const el = linked('`WEB-1` and [WEB-1 upstream](https://example.com) but not WEB-2, XWEB-1 or web-1\n\n```\nWEB-1\n```');
      expect(el.querySelectorAll('a')).toHaveLength(1);
      expect(el.querySelector('a')).toHaveAttribute('href', 'https://example.com');
    });

    test('several in one sentence each get their own link', () => {
      const el = linked('WEB-1 then OPS-12 then WEB-1');
      expect([...el.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['WEB-1', 'OPS-12', 'WEB-1']);
      expect(el.textContent?.trim()).toBe('WEB-1 then OPS-12 then WEB-1');
    });

    test('without tasks nothing is linked', () => {
      expect(html('WEB-1').querySelector('a')).toBeNull();
    });
  });

  test('links open in a new tab without access to the opener', () => {
    const a = html('[docs](https://example.com)').querySelector('a')!;
    expect(a).toHaveAttribute('href', 'https://example.com');
    expect(a).toHaveAttribute('target', '_blank');
    expect(a.getAttribute('rel')).toContain('noopener');
  });
});
