import { describe, expect, it } from 'vitest';
import type { SseEnvelope } from '@salesforce/chat-sdk-types';
import { MAX_REPLAY_FRAMES_PER_SUBJECT, MockServerStore } from './store';
import { parseFrameId } from './utils/frameId';

function envelope(identifier: string): SseEnvelope {
  return { conversationEntry: { identifier } } as unknown as SseEnvelope;
}

describe('MockServerStore SSE frames', () => {
  it('assigns strictly increasing, parseable frame ids across subjects', () => {
    const store = new MockServerStore();
    const ids = [
      store.publish('a', envelope('1')).id,
      store.publish('b', envelope('2')).id,
      store.publish('a', envelope('3')).id,
    ].map((id) => parseFrameId(id));
    expect(ids.every((id) => id !== undefined)).toBe(true);
    expect(ids).toEqual([...ids].sort((x, y) => x! - y!));
    expect(new Set(ids).size).toBe(3);
  });

  it('delivers the published frame to live subscribers of that subject only', () => {
    const store = new MockServerStore();
    const seenA: string[] = [];
    const seenB: string[] = [];
    store.subscribe('a', (f) => seenA.push(f.id));
    store.subscribe('b', (f) => seenB.push(f.id));
    const frame = store.publish('a', envelope('1'));
    expect(seenA).toEqual([frame.id]);
    expect(seenB).toEqual([]);
  });

  it('framesAfter returns only the subject frames strictly after the cursor', () => {
    const store = new MockServerStore();
    const first = store.publish('a', envelope('1'));
    store.publish('b', envelope('other'));
    const third = store.publish('a', envelope('3'));
    const fourth = store.publish('a', envelope('4'));

    expect(store.framesAfter('a', first.id).map((f) => f.id)).toEqual([third.id, fourth.id]);
    expect(store.framesAfter('a', '0').map((f) => f.envelope.conversationEntry.identifier)).toEqual(
      ['1', '3', '4'],
    );
    expect(store.framesAfter('a', fourth.id)).toEqual([]);
  });

  it('framesAfter returns nothing for an unparseable cursor', () => {
    const store = new MockServerStore();
    store.publish('a', envelope('1'));
    expect(store.framesAfter('a', 'not-a-cursor')).toEqual([]);
  });

  it('currentCursor is 0.0 initially and tracks the latest published frame', () => {
    const store = new MockServerStore();
    expect(store.currentCursor()).toBe('0.0');
    const frame = store.publish('a', envelope('1'));
    expect(store.currentCursor()).toBe(frame.id);
  });

  it('caps the per-subject replay backlog, dropping the oldest frames', () => {
    const store = new MockServerStore();
    for (let i = 0; i < MAX_REPLAY_FRAMES_PER_SUBJECT + 5; i += 1) {
      store.publish('a', envelope(String(i)));
    }
    const replay = store.framesAfter('a', '0');
    expect(replay).toHaveLength(MAX_REPLAY_FRAMES_PER_SUBJECT);
    expect(replay[0]!.envelope.conversationEntry.identifier).toBe('5');
  });
});
