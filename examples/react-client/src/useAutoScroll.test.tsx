import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useAutoScroll } from './useAutoScroll';

function List({ items }: { items: string[] }) {
  const ref = useAutoScroll(1000);
  return (
    <ul ref={ref} aria-label="log">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

/** happy-dom does no layout, so give the list a fixed geometry and a recordable scrollTop. */
function geometry(list: HTMLElement, scrollHeight = 1000, clientHeight = 100) {
  let top = 0;
  const writes: number[] = [];
  Object.defineProperties(list, {
    scrollHeight: { get: () => scrollHeight, configurable: true },
    clientHeight: { get: () => clientHeight, configurable: true },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = value;
        writes.push(value);
      },
      configurable: true,
    },
  });
  return { writes, setTop: (value: number) => (top = value) };
}

const flushMutations = () => act(async () => vi.advanceTimersByTimeAsync(0));

describe('useAutoScroll', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('scrolls on the first change, throttles a burst, and ends with a trailing scroll', async () => {
    const { getByLabelText, rerender } = render(<List items={['a']} />);
    const list = getByLabelText('log');
    const { writes } = geometry(list);

    // Attaching scrolled once; let that interval pass so the next change is not deferred.
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    rerender(<List items={['a', 'b']} />);
    await flushMutations();
    expect(writes).toHaveLength(1);

    // A burst inside the interval produces no extra scrolls yet...
    for (const items of [
      ['a', 'b', 'c'],
      ['a', 'b', 'c', 'd'],
    ]) {
      rerender(<List items={items} />);
      await flushMutations();
    }
    expect(writes).toHaveLength(1);

    // ...and exactly one trailing scroll when the interval elapses.
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(writes).toEqual([1000, 1000]);

    // Nothing further without new content.
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(writes).toHaveLength(2);
  });

  it('leaves a reader who scrolled up alone, and resumes once they return to the bottom', async () => {
    const { getByLabelText, rerender } = render(<List items={['a']} />);
    const list = getByLabelText('log');
    const { writes, setTop } = geometry(list);

    setTop(0);
    list.dispatchEvent(new Event('scroll'));
    rerender(<List items={['a', 'b']} />);
    await flushMutations();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(writes).toHaveLength(0);

    setTop(900);
    list.dispatchEvent(new Event('scroll'));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    rerender(<List items={['a', 'b', 'c']} />);
    await flushMutations();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(writes.length).toBeGreaterThan(0);
  });

  it('stops observing after unmount', async () => {
    const { getByLabelText, rerender, unmount } = render(<List items={['a']} />);
    const list = getByLabelText('log');
    const { writes } = geometry(list);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    rerender(<List items={['a', 'b']} />);
    await flushMutations();
    const before = writes.length;
    unmount();
    list.append(document.createElement('li'));
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(writes).toHaveLength(before);
  });
});
