import { cleanup, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it } from 'vitest';
import { configureChatStore } from '@salesforce/chat-sdk-adapter-redux';
import { ChatProvider } from '@salesforce/chat-sdk-react';
import { ChatWidget } from './ChatWidget';
import { createTestClient } from './testUtils';

// This suite's `vitest.config.ts` doesn't set `test.globals: true`, so `@testing-library/react`'s
// usual auto-cleanup-after-each (which piggybacks on a global `afterEach`) never registers —
// without this, a later test's `screen` queries see DOM left behind by an earlier render.
afterEach(cleanup);

/** Renders `<ChatWidget>` against a real `configureChatStore()` store (rather than a fake
 * selector) so the pill's className/text genuinely reflects `selectConnectionStatus` the same way
 * production wiring (`chatSetup.ts`) does. */
function renderChatWidget(status: 'idle' | 'connecting' | 'ready' | 'ended' | 'error') {
  const client = createTestClient();
  const { store, adapter } = configureChatStore();
  adapter.setConnectionStatus('connected');

  return render(
    <Provider store={store}>
      <ChatProvider client={client} autoConnect={false}>
        <ChatWidget
          status={status}
          error={null}
          conversationId="conv-1"
          onStartConversation={() => {}}
        />
      </ChatProvider>
    </Provider>,
  );
}

describe('ChatWidget', () => {
  it('shows the transport connection status while the conversation is ready', () => {
    renderChatWidget('ready');

    const pill = screen.getByText('connected');
    expect(pill).toHaveClass('chat-status--connected');
  });

  it('shows "ended" instead of the still-connected transport status once the conversation has ended', () => {
    renderChatWidget('ended');

    const pill = screen.getByText('ended');
    expect(pill).toHaveClass('chat-status--ended');
    expect(screen.queryByText('connected')).not.toBeInTheDocument();
  });
});
