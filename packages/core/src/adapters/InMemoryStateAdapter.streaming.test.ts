import { describe, expect, it } from 'vitest';
import type { MessageDomainEvent, StreamingTokenDomainEvent } from '../events/DomainEvent';
import type { ChatStateMessage } from './StateAdapter';
import { InMemoryStateAdapter } from './InMemoryStateAdapter';

function tokenEvent(
  conversationId: string,
  targetMessageIdentifier: string,
  text: string,
  sequenceNumber: number,
): StreamingTokenDomainEvent {
  return {
    type: 'streaming:token',
    conversationId,
    payload: {
      entryType: 'StreamingToken',
      id: `tok-${targetMessageIdentifier}-${sequenceNumber}`,
      streamingToken: {
        tokenType: 'MessageStreamingToken',
        sequenceNumber,
        timestamp: 0,
        targetMessageIdentifier,
        token: { formatType: 'Text', text },
      },
    },
  };
}

function finalMessageEvent(conversationId: string, id: string, text: string): MessageDomainEvent {
  return {
    type: 'message',
    conversationId,
    payload: {
      entryType: 'Message',
      id: `entry-${id}`,
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id,
        staticContent: { formatType: 'Text', text },
      },
    },
  };
}

function textOf(message: ChatStateMessage | undefined): string | false {
  const abstractMessage = message?.payload.abstractMessage;
  return (
    abstractMessage?.messageType === 'StaticContentMessage' &&
    abstractMessage.staticContent.formatType === 'Text' &&
    abstractMessage.staticContent.text
  );
}

describe('InMemoryStateAdapter streamed token concatenation', () => {
  it('uses the first token verbatim as the placeholder text', () => {
    const adapter = new InMemoryStateAdapter();

    adapter.handleDomainEvent(tokenEvent('conv-1', 'msg-1', ' leading', 0));

    expect(textOf(adapter.getSnapshot().messages[0])).toBe(' leading');
  });

  it('concatenates tokens as-is, without inserting or dropping any whitespace', () => {
    const adapter = new InMemoryStateAdapter();
    const tokens = ['Hello', ',', ' world', '! ', '\n', 'Line two.', '  ', ' ok'];

    tokens.forEach((text, i) => adapter.handleDomainEvent(tokenEvent('conv-1', 'msg-1', text, i)));

    expect(textOf(adapter.getSnapshot().messages[0])).toBe('Hello, world! \nLine two.   ok');
  });

  it('concatenates multi-byte and emoji tokens, including a split surrogate pair', () => {
    const adapter = new InMemoryStateAdapter();
    const [high, low] = ['\u{1F44B}'.charAt(0), '\u{1F44B}'.charAt(1)];
    const tokens = ['Héllo ', '日本', '語 ', high!, low!, ' done'];

    tokens.forEach((text, i) => adapter.handleDomainEvent(tokenEvent('conv-1', 'msg-1', text, i)));

    expect(textOf(adapter.getSnapshot().messages[0])).toBe('Héllo 日本語 \u{1F44B} done');
  });

  it('yields exactly the final message text, which then replaces the placeholder', () => {
    const adapter = new InMemoryStateAdapter();
    const finalText = 'Sure! Here is a list:\n- one\n- two \u{1F600}';
    const tokens = ['Sure!', ' Here', ' is a', ' list:', '\n-', ' one', '\n- two', ' \u{1F600}'];

    tokens.forEach((text, i) => adapter.handleDomainEvent(tokenEvent('conv-1', 'msg-1', text, i)));
    expect(textOf(adapter.getSnapshot().messages[0])).toBe(finalText);

    adapter.handleDomainEvent(finalMessageEvent('conv-1', 'msg-1', finalText));

    const { messages } = adapter.getSnapshot();
    expect(messages).toHaveLength(1);
    expect(textOf(messages[0])).toBe(finalText);
    expect(messages[0]!.payload.id).toBe('entry-msg-1');
  });

  it('keeps tokens for different message ids and conversations separate', () => {
    const adapter = new InMemoryStateAdapter();

    adapter.handleDomainEvent(tokenEvent('conv-1', 'msg-1', 'alpha ', 0));
    adapter.handleDomainEvent(tokenEvent('conv-2', 'msg-2', 'beta ', 0));
    adapter.handleDomainEvent(tokenEvent('conv-1', 'msg-1', 'one', 1));
    adapter.handleDomainEvent(tokenEvent('conv-2', 'msg-2', 'two', 1));

    const { messages } = adapter.getSnapshot();
    expect(messages).toHaveLength(2);
    expect(textOf(messages.find((m) => m.id === 'msg-1'))).toBe('alpha one');
    expect(textOf(messages.find((m) => m.id === 'msg-2'))).toBe('beta two');
  });
});
