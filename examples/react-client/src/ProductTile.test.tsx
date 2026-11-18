import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createInitialChatState } from '@salesforce/chat-sdk-core';
import type { ChatState } from '@salesforce/chat-sdk-core';
import { ProductTile } from './ProductTile';

function fakeClient(initial: ChatState, send = vi.fn().mockResolvedValue({})) {
  let state = initial;
  const listeners = new Set<(s: ChatState) => void>();
  return {
    send,
    set(next: ChatState) {
      state = next;
      listeners.forEach((l) => l(state));
    },
    client: {
      state: {
        getSnapshot: () => state,
        subscribe: (l: (s: ChatState) => void) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
      },
      messages: { send },
    } as never,
  };
}

describe('ProductTile', () => {
  afterEach(cleanup);

  const ready = (messages: ChatState['messages'] = []): ChatState => ({
    ...createInitialChatState(),
    conversationId: 'conv-1',
    messages,
  });
  const msg = (id: string, text: string, role = 'Agent') =>
    ({
      id,
      conversationId: 'conv-1',
      sender: { role },
      payload: {
        abstractMessage: {
          messageType: 'StaticContentMessage',
          staticContent: { formatType: 'Text', text },
        },
      },
    }) as unknown as ChatState['messages'][number];

  const setup = (fake: ReturnType<typeof fakeClient>, active: boolean) => {
    const onActivate = vi.fn();
    const onClose = vi.fn();
    const ui = (isActive: boolean) => (
      <ProductTile
        client={fake.client}
        productName="Rain Shell"
        active={isActive}
        onActivate={onActivate}
        onClose={onClose}
      />
    );
    const view = render(ui(active));
    return { onActivate, onClose, rerender: (a: boolean) => view.rerender(ui(a)) };
  };

  it('offers only to activate, disabled until the main chat has a conversation', () => {
    setup(fakeClient(createInitialChatState()), false);

    expect(
      (screen.getByRole('button', { name: /^chat about rain shell/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByText(/start the main chat/i)).not.toBeNull();
    expect(screen.queryByLabelText('Ask about Rain Shell')).toBeNull();
  });

  it('asks to activate, then shows only messages after activation', async () => {
    const fake = fakeClient(ready([msg('old', 'earlier chatter')]));
    const { onActivate, rerender } = setup(fake, false);

    fireEvent.click(screen.getByRole('button', { name: /^chat about rain shell/i }));
    expect(onActivate).toHaveBeenCalledTimes(1);
    rerender(true);

    await screen.findByLabelText('Ask about Rain Shell');
    expect(screen.queryByText('earlier chatter')).toBeNull();

    fake.set(ready([msg('old', 'earlier chatter'), msg('new', 'hello from the agent')]));
    expect(await screen.findByText('hello from the agent')).not.toBeNull();
  });

  it('sends through the client, tagging the product', async () => {
    const fake = fakeClient(ready());
    setup(fake, true);

    fireEvent.change(screen.getByLabelText('Ask about Rain Shell'), {
      target: { value: 'Is it light?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    const [conversationId, request] = fake.send.mock.calls[0] as [
      string,
      { message: { staticContent: { text: string } } },
    ];
    expect(conversationId).toBe('conv-1');
    expect(request.message.staticContent.text).toBe('[Rain Shell] Is it light?');
  });

  it('shows a send failure', async () => {
    const fake = fakeClient(ready(), vi.fn().mockRejectedValue(new Error('nope')));
    setup(fake, true);

    fireEvent.change(screen.getByLabelText('Ask about Rain Shell'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

    expect(await screen.findByText('nope')).not.toBeNull();
  });

  it('reports a close request', () => {
    const { onClose } = setup(fakeClient(ready()), true);

    fireEvent.click(screen.getByRole('button', { name: /close chat about rain shell/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('drops its mini session when deactivated, and starts clean on reactivation', async () => {
    const fake = fakeClient(ready());
    const { rerender } = setup(fake, true);
    fireEvent.change(screen.getByLabelText('Ask about Rain Shell'), { target: { value: 'draft' } });
    fake.set(ready([msg('m1', 'during')]));
    await screen.findByText('during');

    rerender(false);
    await screen.findByRole('button', { name: /^chat about rain shell/i });

    fireEvent.click(screen.getByRole('button', { name: /^chat about rain shell/i }));
    rerender(true);
    await screen.findByLabelText('Ask about Rain Shell');
    expect(screen.queryByText('during')).toBeNull();
    expect((screen.getByLabelText('Ask about Rain Shell') as HTMLInputElement).value).toBe('');
  });
});
