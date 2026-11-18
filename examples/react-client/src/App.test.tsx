import { describe, expect, it } from 'vitest';
import { CONVERSATION_ID_STORAGE_KEY } from './conversationStorage';
import { hasPersistedConversation } from './App';

describe('hasPersistedConversation', () => {
  it('is false with no persisted conversation id, so the widget starts minimized on a fresh load', () => {
    localStorage.clear();

    expect(hasPersistedConversation()).toBe(false);
  });

  it('is true once a conversation id is persisted, so a reload mid-conversation reopens the widget', () => {
    localStorage.clear();
    localStorage.setItem(CONVERSATION_ID_STORAGE_KEY, 'conv-1');

    expect(hasPersistedConversation()).toBe(true);
  });
});
