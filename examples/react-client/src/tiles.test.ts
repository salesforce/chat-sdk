import { describe, expect, it } from 'vitest';
import type { ChatStateMessage } from '@salesforce/chat-sdk-core';
import { tileMessages } from './tiles';

describe('tileMessages', () => {
  const message = (id: string, conversationId: string) =>
    ({ id, conversationId }) as unknown as ChatStateMessage;

  it('drops messages from before activation and from other conversations', () => {
    const all = [message('old', 'c1'), message('new', 'c1'), message('other', 'c2')];
    expect(tileMessages(all, 'c1', new Set(['old'])).map((m) => m.id)).toEqual(['new']);
  });

  it('shows nothing without a conversation', () => {
    expect(tileMessages([message('m', 'c1')], null, new Set())).toEqual([]);
  });
});
