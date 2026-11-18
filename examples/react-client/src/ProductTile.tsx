import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, ReactElement } from 'react';
import type { SecondaryClient } from '@salesforce/chat-sdk-core';
import { messageText } from './MessageBubble';
import { useAutoScroll } from './useAutoScroll';
import { tileMessages } from './tiles';

export interface ProductTileProps {
  /** The one secondary client the whole catalog shares. */
  client: Pick<SecondaryClient, 'state' | 'messages'>;
  /** Product this chat belongs to; included with each question so the agent has context. */
  productName: string;
  /** Whether this tile is the catalog's single active chat surface (the catalog decides). */
  active: boolean;
  onActivate(): void;
  onClose(): void;
}

/** A catalog tile. Inactive it only offers to activate; active it is a small chat that shows just
 * what happens after activation (the main chat keeps the full transcript), and it resets when
 * another tile takes over or it is closed. Sends go through the shared secondary client, so they
 * run on the primary. */
export function ProductTile({
  client,
  productName,
  active,
  onActivate,
  onClose,
}: ProductTileProps): ReactElement {
  const state = useSyncExternalStore(client.state.subscribe, client.state.getSnapshot);
  const conversationId = state.conversationId;

  const [baseline, setBaseline] = useState<ReadonlySet<string>>(() => new Set());
  const logRef = useAutoScroll();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Leaving the active state (another tile took over, or this one closed) discards the mini session.
  const wasActive = useRef(false);
  useEffect(() => {
    if (wasActive.current && !active) {
      setBaseline(new Set());
      setDraft('');
      setError(null);
    }
    wasActive.current = active;
  }, [active]);

  function activate(): void {
    setBaseline(new Set(state.messages.map((message) => message.id)));
    setError(null);
    onActivate();
  }

  function reportError(caught: unknown): void {
    setError(caught instanceof Error ? caught.message : 'Something went wrong.');
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !conversationId) {
      return;
    }
    setDraft('');
    setError(null);
    client.messages
      .send(conversationId, {
        message: {
          messageType: 'StaticContentMessage',
          id: crypto.randomUUID(),
          staticContent: { formatType: 'Text', text: `[${productName}] ${text}` },
        },
      })
      .catch(reportError);
  }

  if (!active) {
    return (
      <div className="secondary-chat secondary-chat--idle">
        <button type="button" onClick={activate} disabled={!conversationId}>
          Chat about {productName}
        </button>
        {!conversationId && (
          <p className="secondary-hint">Start the main chat to ask about this product.</p>
        )}
        {error && <div className="secondary-error">{error}</div>}
      </div>
    );
  }

  return (
    <div className="secondary-chat">
      <div className="secondary-header">
        <span>{productName}</span>
        <button type="button" onClick={onClose} aria-label={`Close chat about ${productName}`}>
          Close
        </button>
      </div>
      <ul ref={logRef} className="secondary-log" aria-label={`Chat about ${productName}`}>
        {tileMessages(state.messages, conversationId, baseline).map((message) => (
          <li
            key={message.id}
            className={`secondary-line ${
              message.sender?.role === 'EndUser' ? 'secondary-line--me' : 'secondary-line--them'
            }`}
          >
            {messageText(message)}
          </li>
        ))}
      </ul>
      {error && <div className="secondary-error">{error}</div>}
      <form className="secondary-form" onSubmit={handleSubmit}>
        <input
          className="secondary-input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={`Ask about ${productName}`}
          aria-label={`Ask about ${productName}`}
        />
        <button type="submit" disabled={!draft.trim()}>
          Ask
        </button>
      </form>
    </div>
  );
}
