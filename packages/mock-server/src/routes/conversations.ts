import { Router } from 'express';
import multer from 'multer';
import type {
  AcknowledgeEntriesRequest,
  AddTypingIndicatorRequest,
  CloseConversationEntryPayload,
  ConversationEntryAck,
  ConversationRoutingStatusResponse,
  CreateConversationRequest,
  EntryType,
  ListConversationEntriesQuery,
  ListConversationEntriesResponse,
  ListConversationsQuery,
  ListConversationsResponse,
  MessagingConversationEntry,
  MessageEntryPayload,
  ParticipantChangedEntryPayload,
  RoutingResultEntryPayload,
  SendFileRequest,
  SendMessageRequest,
  SendMessageResponse,
  StaticContentMessage,
  StreamingTokenEntryPayload,
  TypingIndicatorEntryPayload,
} from '@salesforce/chat-sdk-types';
import type { MockServerStore } from '../store';
import { MOCK_CHANNEL_ADDRESS_IDENTIFIER } from '../store';
import type { ConversationRecord } from '../types';
import { requireAuth, sendError } from '../middleware/auth';
import { appendEntry, BOT_PARTICIPANT, buildEntry, toSseEnvelope } from '../utils/entries';
import { newId } from '../utils/tokens';
import { splitWords } from '../utils/words';
import { randomInt } from '../utils/random';
import { loremReply } from '../loremIpsum';
import type { ConversationConfig } from '../conversationOptions';
import { shouldStream, type StreamingConfig } from '../streaming';

const upload = multer({ storage: multer.memoryStorage() });

/** Artificial delay (ms) before the routing/reply/typing responses fire, to feel async. */
const ASYNC_RESPONSE_DELAY_MS = 50;

const WELCOME_MESSAGE = "Hello! I'm your friendly agent, here to help you with whatever you need.";
const GOODBYE_MESSAGE = 'Goodbye! Thanks for chatting with us today.';

/** A message beginning with one of these phrases (case-insensitive) ends the conversation. */
const END_CHAT_PREFIXES = ['stop', 'goodbye', 'end chat', 'end conversation'];

function findConversation(
  store: MockServerStore,
  conversationId: string,
): ConversationRecord | undefined {
  return store.conversations.get(conversationId);
}

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Fake 15-char Salesforce record ID in the style of a ContentVersion (`068...`). */
function fakeRecordId(): string {
  let suffix = '';
  for (let i = 0; i < 12; i += 1) {
    suffix += ID_CHARS[randomInt(0, ID_CHARS.length - 1)];
  }
  return `068${suffix}`;
}

/** Express route params can type as `string | string[]`; conversationId is always a single segment. */
function requireStringParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string') {
    throw new TypeError('Expected a single string route parameter.');
  }
  return value;
}

/** Publishes a conversation entry over SSE and stores it, in one step. */
function emit(
  store: MockServerStore,
  conversation: ConversationRecord,
  entryType: EntryType,
  payload: Parameters<typeof appendEntry>[2],
  sender: Parameters<typeof appendEntry>[3],
  senderDisplayName: string,
): void {
  const entry = appendEntry(conversation, entryType, payload, sender, senderDisplayName);
  store.publish(conversation.subject, toSseEnvelope(conversation.conversationId, entry));
}

/** Publishes a conversation entry over SSE without storing it — used for `StreamingToken`
 * events, which are never retrievable via `listConversationEntries`/transcripts. */
function emitEphemeral(
  store: MockServerStore,
  conversation: ConversationRecord,
  entryType: EntryType,
  payload: Parameters<typeof buildEntry>[1],
  sender: Parameters<typeof buildEntry>[2],
  senderDisplayName: string,
): void {
  const entry = buildEntry(entryType, payload, sender, senderDisplayName);
  store.publish(conversation.subject, toSseEnvelope(conversation.conversationId, entry));
}

/** Appends and emits a bot `Message` entry with the given text, reusing `messageId` (defaults to
 * a fresh one) as the `StaticContentMessage.id` so it lines up with any `StreamingToken` events
 * that preceded it. */
function appendBotMessage(
  store: MockServerStore,
  conversation: ConversationRecord,
  text: string,
  senderDisplayName: string,
  messageId: string = newId(),
): void {
  const reply: StaticContentMessage = {
    messageType: 'StaticContentMessage',
    id: messageId,
    staticContent: { formatType: 'Text', text },
  };
  const payload: MessageEntryPayload = {
    entryType: 'Message',
    id: newId(),
    abstractMessage: reply,
  };
  emit(store, conversation, 'Message', payload, BOT_PARTICIPANT, senderDisplayName);
}

/**
 * Delivers a bot reply, either as a single `Message` entry (streaming disabled) or as a sequence
 * of `StreamingToken` SSE events — one per word, each carrying a shared `targetMessageIdentifier`
 * — followed by the final persisted `Message` entry (streaming enabled). Calls `onComplete` once
 * the final `Message` entry has been emitted, or not at all if the conversation is closed first.
 */
function sendBotReply(
  store: MockServerStore,
  conversation: ConversationRecord,
  text: string,
  streaming: StreamingConfig,
  senderDisplayName: string,
  onComplete?: () => void,
): void {
  if (!shouldStream(streaming, conversation.capabilitiesVersion)) {
    setTimeout(() => {
      const current = store.conversations.get(conversation.conversationId);
      if (!current || current.isClosed) {
        return;
      }
      appendBotMessage(store, current, text, senderDisplayName);
      onComplete?.();
    }, ASYNC_RESPONSE_DELAY_MS);
    return;
  }

  const messageId = newId();
  const words = splitWords(text);

  const streamWord = (index: number): void => {
    const current = store.conversations.get(conversation.conversationId);
    if (!current || current.isClosed) {
      return;
    }
    if (index >= words.length) {
      appendBotMessage(store, current, text, senderDisplayName, messageId);
      onComplete?.();
      return;
    }
    const payload: StreamingTokenEntryPayload = {
      entryType: 'StreamingToken',
      id: newId(),
      streamingToken: {
        tokenType: 'MessageStreamingToken',
        sequenceNumber: index,
        timestamp: Date.now(),
        targetMessageIdentifier: messageId,
        token: { formatType: 'Text', text: words[index]! },
      },
    };
    emitEphemeral(store, current, 'StreamingToken', payload, BOT_PARTICIPANT, senderDisplayName);
    setTimeout(
      () => streamWord(index + 1),
      randomInt(streaming.wordDelayMs.min, streaming.wordDelayMs.max),
    );
  };

  setTimeout(() => streamWord(0), ASYNC_RESPONSE_DELAY_MS);
}

/** `true` if `text` opens with one of the phrases that ends the conversation (e.g. "stop",
 * "goodbye", "end chat", "end conversation"), matched case-insensitively. */
function isEndChatTrigger(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  return END_CHAT_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** Marks `conversation` closed and emits the corresponding `CloseConversation` SSE event, as if
 * the bot itself ended the session in response to an end-chat trigger phrase. */
function closeConversationFromBot(store: MockServerStore, conversation: ConversationRecord): void {
  const current = store.conversations.get(conversation.conversationId);
  if (!current || current.isClosed) {
    return;
  }
  current.isClosed = true;
  current.endTimestamp = Date.now();
  const payload: CloseConversationEntryPayload = {
    entryType: 'CloseConversation',
    id: newId(),
    conversationIdentifier: current.conversationId,
  };
  emit(store, current, 'CloseConversation', payload, BOT_PARTICIPANT, 'Automated Process');
}

/** Publishes the end user's own (already stored) entry over SSE, as the live service does. */
function echoEndUserEntry(
  store: MockServerStore,
  conversation: ConversationRecord,
  entry: MessagingConversationEntry,
): void {
  store.publish(conversation.subject, toSseEnvelope(conversation.conversationId, entry));
}

/** Sends the appropriate bot reply for an inbound end-user message: a goodbye followed by
 * closing the conversation if `text` is an end-chat trigger, otherwise a lorem ipsum-style
 * reply. */
function respondToMessage(
  store: MockServerStore,
  conversation: ConversationRecord,
  text: string,
  streaming: StreamingConfig,
): void {
  if (!conversation.botJoined) {
    // Live-service behavior: a message sent before the chatbot joins is accepted (202) but never
    // answered.
    return;
  }
  if (isEndChatTrigger(text)) {
    sendBotReply(store, conversation, GOODBYE_MESSAGE, streaming, 'Chatbot', () => {
      closeConversationFromBot(store, conversation);
    });
    return;
  }
  sendBotReply(store, conversation, loremReply(), streaming, 'Chatbot');
}

export function createConversationsRouter(
  store: MockServerStore,
  streaming: StreamingConfig,
  conversationConfig: ConversationConfig,
): Router {
  const router = Router();

  router.post('/conversation', requireAuth(store), (req, res) => {
    const body = req.body as Partial<CreateConversationRequest>;
    if (!body.conversationId || !body.esDeveloperName) {
      sendError(res, 400, 'conversationId and esDeveloperName are required.');
      return;
    }
    if (store.conversations.has(body.conversationId)) {
      sendError(res, 409, `Conversation ${body.conversationId} already exists.`);
      return;
    }

    const conversation: ConversationRecord = {
      conversationId: body.conversationId,
      esDeveloperName: body.esDeveloperName,
      orgId: req.auth!.orgId,
      subject: req.auth!.subject,
      channelAddressIdentifier: MOCK_CHANNEL_ADDRESS_IDENTIFIER,
      routingStatus: 'INITIAL',
      startTimestamp: Date.now(),
      endTimestamp: 0,
      isClosed: false,
      sessionEnded: false,
      capabilitiesVersion: req.auth!.capabilitiesVersion,
      botJoined: conversationConfig.participantJoinDelayMs === undefined,
      entries: [],
    };
    store.conversations.set(conversation.conversationId, conversation);

    res.status(201).end();

    // Shortly after creation, push a RoutingResult event so consumers see a realistic flow.
    setTimeout(() => {
      const current = store.conversations.get(conversation.conversationId);
      if (!current || current.isClosed) {
        return;
      }
      current.routingStatus = 'ROUTED';
      const payload: RoutingResultEntryPayload = {
        entryType: 'RoutingResult',
        id: newId(),
        recordId: newId(),
        errorMessages: [],
        pendingServiceRoutingId: newId(),
        routingType: 'Initial',
        estimatedWaitTime: { estimatedWaitTimeInSeconds: 0, isEWTRequested: false },
        failureReason: '',
        failureType: 'None',
        routingConfigurationDetails: { routingConfigurationType: 'QueueRoutingType' },
      };
      emit(store, current, 'RoutingResult', payload, BOT_PARTICIPANT, 'Automated Process');

      // The join is always announced (0 ms by default) so clients gating sends on a non-end-user
      // participant being present are not stalled.
      setTimeout(() => {
        const joining = store.conversations.get(conversation.conversationId);
        if (!joining || joining.isClosed) {
          return;
        }
        joining.botJoined = true;
        const joinPayload: ParticipantChangedEntryPayload = {
          entryType: 'ParticipantChanged',
          id: newId(),
          entries: [{ operation: 'add', participant: BOT_PARTICIPANT, displayName: 'Chatbot' }],
        };
        emit(store, joining, 'ParticipantChanged', joinPayload, BOT_PARTICIPANT, 'Chatbot');
        sendBotReply(store, joining, WELCOME_MESSAGE, streaming, 'Chatbot');
      }, conversationConfig.participantJoinDelayMs ?? 0);
    }, ASYNC_RESPONSE_DELAY_MS);
  });

  router.post('/conversation/:conversationId/entry', requireAuth(store), (req, res) => {
    const conversationId = requireStringParam(req.params.conversationId);
    const conversation = findConversation(store, conversationId);
    if (!conversation) {
      sendError(res, 404, `Conversation ${conversationId} not found.`);
      return;
    }

    const body = req.body as Partial<AddTypingIndicatorRequest>;
    if (
      body.entryType !== 'TypingStartedIndicator' &&
      body.entryType !== 'TypingStoppedIndicator'
    ) {
      sendError(res, 400, 'entryType must be TypingStartedIndicator or TypingStoppedIndicator.');
      return;
    }

    res.status(200).end();

    // Echo a typing indicator back from a fake "Agent" participant after a short delay.
    setTimeout(() => {
      const current = store.conversations.get(conversationId);
      if (!current || current.isClosed) {
        return;
      }
      const payload: TypingIndicatorEntryPayload = {
        entryType: body.entryType as TypingIndicatorEntryPayload['entryType'],
        id: newId(),
        timestamp: Date.now(),
      };
      emit(
        store,
        current,
        payload.entryType,
        payload,
        { role: 'Agent', appType: 'agent', subject: BOT_PARTICIPANT.subject },
        'Agent',
      );
    }, ASYNC_RESPONSE_DELAY_MS);
  });

  router.post('/conversation/:conversationId/message', requireAuth(store), (req, res) => {
    const conversationId = requireStringParam(req.params.conversationId);
    const conversation = findConversation(store, conversationId);
    if (!conversation) {
      sendError(res, 404, `Conversation ${conversationId} not found.`);
      return;
    }

    const body = req.body as Partial<SendMessageRequest>;
    if (!body.message || !body.esDeveloperName) {
      sendError(res, 400, 'message and esDeveloperName are required.');
      return;
    }

    if (conversation.isClosed) {
      if (!body.isNewMessagingSession) {
        // Live behaviour: 412, not the documented 417.
        sendError(res, 412, 'Conversation is closed.', 'PRECONDITION_FAILED');
        return;
      }
      conversation.isClosed = false;
      conversation.sessionEnded = false;
      conversation.routingStatus = 'NEEDS_ROUTING';
    }

    const now = Date.now();
    const messagePayload: MessageEntryPayload = {
      entryType: 'Message',
      id: newId(),
      abstractMessage: body.message,
    };
    const entry = appendEntry(
      conversation,
      'Message',
      messagePayload,
      { role: 'EndUser', appType: 'iamessage', subject: conversation.subject },
      'Guest',
      now,
    );

    const ack: ConversationEntryAck = { id: entry.identifier, clientTimestamp: now };
    const response: SendMessageResponse = { conversationEntries: [ack] };
    res.status(202).json(response);

    echoEndUserEntry(store, conversation, entry);
    respondToMessage(store, conversation, extractMessageText(body.message), streaming);
  });

  router.post(
    '/conversation/:conversationId/file',
    requireAuth(store),
    upload.single('fileData'),
    (req, res) => {
      const conversationId = requireStringParam(req.params.conversationId);
      const conversation = findConversation(store, conversationId);
      if (!conversation) {
        sendError(res, 404, `Conversation ${conversationId} not found.`);
        return;
      }

      const messageEntryRaw = req.body as { messageEntry?: string };
      if (!messageEntryRaw.messageEntry || !req.file) {
        sendError(res, 400, 'messageEntry and fileData are required.');
        return;
      }

      let messageEntry: SendFileRequest;
      try {
        messageEntry = JSON.parse(messageEntryRaw.messageEntry) as SendFileRequest;
      } catch {
        sendError(res, 400, 'messageEntry must be valid JSON.');
        return;
      }

      const fileId = newId();
      const mimeType = req.file.mimetype;
      store.files.set(fileId, {
        buffer: req.file.buffer,
        contentType: mimeType,
        filename: req.file.originalname,
      });

      // Mirrors the live service's echo. Live `url`s are relative `/sfc/servlet.shepherd/...`
      // paths (opaque to the SDK); the mock inlines the uploaded bytes as a `data:` URL so the
      // original is retrievable without extra routes.
      const messageId = messageEntry.message.id;
      const referenceId = newId();
      const now = Date.now();
      const staticContent: StaticContentMessage = {
        messageType: 'StaticContentMessage',
        inReplyToMessageId: messageId,
        customHandlingType: null,
        id: messageId,
        references: [{ recordId: fakeRecordId(), id: referenceId }],
        contentCategory: null,
        staticContent: {
          formatType: 'Attachments',
          text: messageEntry.message.text ?? null,
          attachments: [
            {
              name: req.file.originalname,
              attachmentUploadResult: { resultType: 'CompletedAttachmentUploadResult' },
              id: fileId,
              mimeType,
              url: `data:${mimeType};base64,${req.file.buffer.toString('base64')}`,
              referenceId,
            },
          ],
        },
      };
      const messagePayload: MessageEntryPayload = {
        entryType: 'Message',
        id: messageId,
        abstractMessage: staticContent,
      };
      const entry = appendEntry(
        conversation,
        'Message',
        messagePayload,
        { role: 'EndUser', appType: 'iamessage', subject: conversation.subject },
        'Guest',
        now,
      );

      const ack: ConversationEntryAck = { id: entry.identifier, clientTimestamp: now };
      const response: SendMessageResponse = { conversationEntries: [ack] };
      res.status(202).json(response);

      echoEndUserEntry(store, conversation, entry);
      if (conversation.botJoined) {
        sendBotReply(store, conversation, loremReply(), streaming, 'Chatbot');
      }
    },
  );

  router.post(
    '/conversation/:conversationId/acknowledge-entries',
    requireAuth(store),
    (req, res) => {
      const conversationId = requireStringParam(req.params.conversationId);
      const conversation = findConversation(store, conversationId);
      if (!conversation) {
        sendError(res, 404, `Conversation ${conversationId} not found.`);
        return;
      }

      const body = req.body as Partial<AcknowledgeEntriesRequest>;
      if (!body.acks) {
        sendError(res, 400, 'acks is required.');
        return;
      }
      if (body.acks.length > 25) {
        sendError(res, 400, 'acks may contain at most 25 items.');
        return;
      }

      res.status(200).end();
    },
  );

  router.delete('/conversation/:conversationId', requireAuth(store), (req, res) => {
    const conversationId = requireStringParam(req.params.conversationId);
    const conversation = findConversation(store, conversationId);
    if (!conversation) {
      sendError(res, 404, `Conversation ${conversationId} not found.`);
      return;
    }
    conversation.isClosed = true;
    conversation.endTimestamp = Date.now();
    res.status(204).end();
  });

  router.delete('/conversation/:conversationId/session', requireAuth(store), (req, res) => {
    const conversationId = requireStringParam(req.params.conversationId);
    const conversation = findConversation(store, conversationId);
    if (!conversation) {
      sendError(res, 404, `Conversation ${conversationId} not found.`);
      return;
    }
    // Ends the messaging session without closing the conversation; tracked as separate state.
    conversation.sessionEnded = true;
    res.status(204).end();
  });

  // Must be registered before the "/conversation/:conversationId" GET route below, otherwise
  // Express would match "list" as a conversationId path segment.
  router.get('/conversation/list', requireAuth(store), (req, res) => {
    const query = req.query as unknown as Partial<Record<keyof ListConversationsQuery, string>>;
    const inclClosedConvs = query.inclClosedConvs === 'true';
    const limitRaw = query.limit ? Number.parseInt(query.limit, 10) : 20;
    const limit = Math.min(50, Math.max(1, Number.isNaN(limitRaw) ? 20 : limitRaw));
    const startTimestamp = query.startTimestamp
      ? Number.parseInt(query.startTimestamp, 10)
      : undefined;
    const endTimestamp = query.endTimestamp ? Number.parseInt(query.endTimestamp, 10) : undefined;

    let scoped = store.conversationsForSubject(req.auth!.subject);
    if (query.conversationId) {
      scoped = scoped.filter((c) => c.conversationId === query.conversationId);
    }
    if (!inclClosedConvs) {
      scoped = scoped.filter((c) => !c.isClosed);
    }
    if (startTimestamp !== undefined) {
      scoped = scoped.filter((c) => c.startTimestamp >= startTimestamp);
    }
    if (endTimestamp !== undefined) {
      scoped = scoped.filter((c) => c.startTimestamp <= endTimestamp);
    }

    scoped.sort((a, b) => a.startTimestamp - b.startTimestamp);
    const openConversationsFound = scoped.filter((c) => !c.isClosed).length;
    const closedConversationsFound = scoped.filter((c) => c.isClosed).length;
    const page = scoped.slice(0, limit);

    const response: ListConversationsResponse = {
      conversations: page.map((c) => ({
        conversationId: c.conversationId,
        startTimestamp: c.startTimestamp,
        endTimestamp: c.endTimestamp,
        channelAddressIdentifier: c.channelAddressIdentifier,
        esDeveloperName: c.isClosed ? undefined : c.esDeveloperName,
        isConversationClosed: c.isClosed,
      })),
      openConversationsFound,
      closedConversationsFound,
    };
    res.status(200).json(response);
  });

  router.get('/conversation/:conversationId', requireAuth(store), (req, res) => {
    const conversationId = requireStringParam(req.params.conversationId);
    const conversation = findConversation(store, conversationId);
    if (!conversation) {
      sendError(res, 404, `Conversation ${conversationId} not found.`);
      return;
    }
    const response: ConversationRoutingStatusResponse = {
      conversationId: conversation.conversationId,
      routingStatus: conversation.routingStatus,
    };
    res.status(200).json(response);
  });

  router.get('/conversation/:conversationId/entries', requireAuth(store), (req, res) => {
    const conversationId = requireStringParam(req.params.conversationId);
    const conversation = findConversation(store, conversationId);
    if (!conversation) {
      sendError(res, 404, `Conversation ${conversationId} not found.`);
      return;
    }
    if (!store.conversationsForSubject(req.auth!.subject).includes(conversation)) {
      sendError(res, 404, `Conversation ${conversationId} not found.`);
      return;
    }

    const query = req.query as unknown as Partial<
      Record<keyof ListConversationEntriesQuery, string>
    >;
    const limitRaw = query.limit ? Number.parseInt(query.limit, 10) : 20;
    const limit = Number.isNaN(limitRaw) ? 20 : limitRaw;
    const startTimestamp = query.startTimestamp ? Number.parseInt(query.startTimestamp, 10) : 0;
    const endTimestamp = query.endTimestamp ? Number.parseInt(query.endTimestamp, 10) : Date.now();
    const direction = query.direction === 'FromStart' ? 'FromStart' : 'FromEnd';
    const entryTypeFilter = query.entryTypeFilter?.split(',');

    let filtered = conversation.entries.filter(
      (e) => e.clientTimestamp >= startTimestamp && e.clientTimestamp <= endTimestamp,
    );
    if (entryTypeFilter?.length) {
      filtered = filtered.filter((e) => entryTypeFilter.includes(e.entryType));
    }

    filtered =
      direction === 'FromEnd'
        ? [...filtered].sort((a, b) => b.clientTimestamp - a.clientTimestamp)
        : [...filtered].sort((a, b) => a.clientTimestamp - b.clientTimestamp);

    const response: ListConversationEntriesResponse = {
      // Live REST returns `entryPayload` as a parsed object (SSE keeps it a JSON string).
      conversationEntries: filtered.slice(0, limit).map((e) => ({
        ...e,
        entryPayload:
          typeof e.entryPayload === 'string' ? JSON.parse(e.entryPayload) : e.entryPayload,
      })),
    };
    res.status(200).json(response);
  });

  router.get('/conversation/:conversationId/transcript', requireAuth(store), (req, res) => {
    const conversationId = requireStringParam(req.params.conversationId);
    const conversation = findConversation(store, conversationId);
    if (!conversation) {
      sendError(res, 404, `Conversation ${conversationId} not found.`);
      return;
    }
    // Not a real PDF — a small placeholder buffer is sufficient for a mock.
    const placeholder = Buffer.from(`Mock transcript for conversation ${conversationId}`, 'utf8');
    res.status(200).set('Content-Type', 'application/octet-stream').send(placeholder);
  });

  return router;
}

/** Extracts a readable preview of the outbound message text, used to detect end-chat trigger
 * phrases (e.g. "stop", "goodbye") in the scripted responder. */
function extractMessageText(message: SendMessageRequest['message']): string {
  if (
    message.messageType === 'StaticContentMessage' &&
    message.staticContent.formatType === 'Text'
  ) {
    return message.staticContent.text;
  }
  return `[${message.messageType}]`;
}
