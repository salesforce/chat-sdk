import type { ConversationListItem, ListConversationsResponse } from '@salesforce/chat-sdk-types';
import { describe, expect, it } from 'vitest';
import { ConversationResumeError, selectResumableConversation } from './conversationResume';

function item(
  conversationId: string,
  startTimestamp: number,
  closed = false,
): ConversationListItem {
  return {
    conversationId,
    startTimestamp,
    endTimestamp: closed ? startTimestamp + 1 : 0,
    channelAddressIdentifier: '',
    isConversationClosed: closed,
  };
}

function list(
  conversations: ConversationListItem[],
  openConversationsFound = conversations.filter((c) => !c.isConversationClosed).length,
): ListConversationsResponse {
  return { conversations, openConversationsFound, closedConversationsFound: 0 };
}

describe('selectResumableConversation', () => {
  it('picks the open conversation with the latest startTimestamp', () => {
    const response = list([item('a', 2), item('b', 5), item('c', 3)]);
    expect(selectResumableConversation(response, null)).toEqual({
      conversationId: 'b',
      rejectedConversationId: null,
    });
  });

  it('prefers the stored id while it is open', () => {
    const response = list([item('stored', 1), item('newer', 9)]);
    expect(selectResumableConversation(response, 'stored').conversationId).toBe('stored');
  });

  it('rejects a stored id that is closed or missing, and ignores closed items', () => {
    const response = list([item('stored', 9, true), item('open', 1)]);
    expect(selectResumableConversation(response, 'stored')).toEqual({
      conversationId: 'open',
      rejectedConversationId: 'stored',
    });
    expect(selectResumableConversation(list([]), 'gone')).toEqual({
      conversationId: null,
      rejectedConversationId: 'gone',
    });
  });

  it('treats nothing as open when the response reports no open conversations', () => {
    const response = list([item('stored', 1)], 0);
    expect(selectResumableConversation(response, 'stored')).toEqual({
      conversationId: null,
      rejectedConversationId: 'stored',
    });
  });
});

describe('ConversationResumeError', () => {
  it('keeps the list failure as its cause', () => {
    const cause = new Error('boom');
    const error = new ConversationResumeError(cause);
    expect(error.name).toBe('ConversationResumeError');
    expect(error.cause).toBe(cause);
  });
});
