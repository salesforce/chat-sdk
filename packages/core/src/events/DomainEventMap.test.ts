import { describe, expect, expectTypeOf, it } from 'vitest';
import type { DomainEvent, DomainEventMap, DomainEventType } from './DomainEvent';

// Declaration merging, as a package extending the SDK would do via `declare module '<core>'`.
declare module './DomainEvent' {
  interface DomainEventMap {
    'example:ping': { type: 'example:ping'; conversationId: string; n: number };
  }
}

describe('DomainEventMap', () => {
  it('derives DomainEvent from the map, including merged-in events', () => {
    const event: DomainEvent = { type: 'example:ping', conversationId: 'c', n: 1 };
    expectTypeOf<DomainEventMap['example:ping']>().toMatchTypeOf<DomainEvent>();
    expectTypeOf<'example:ping'>().toMatchTypeOf<DomainEventType>();
    expect(event.type).toBe('example:ping');
  });

  it('keeps built-in events narrowable by type', () => {
    const narrow = (event: DomainEvent): string | undefined => {
      switch (event.type) {
        case 'message':
          return event.payload.abstractMessage.id;
        case 'example:ping':
          return String(event.n);
        default:
          return undefined;
      }
    };
    expect(narrow({ type: 'example:ping', conversationId: 'c', n: 2 })).toBe('2');
    expect(narrow({ type: 'auth:sessionDiscarded' })).toBeUndefined();
  });
});
