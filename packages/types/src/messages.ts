import type { Uuid } from './common';

/**
 * Message types and format types, from the "Message Types and Message Format Types" guide.
 * These are two orthogonal concepts: `messageType` selects the outer envelope, `formatType`
 * (nested inside the type-specific payload key) selects its shape.
 */
export type MessageType =
  | 'StaticContentMessage'
  | 'ChoicesMessage'
  | 'ChoicesResponseMessage'
  | 'FormMessage'
  | 'FormResponseMessage';

// ---------------------------------------------------------------------------
// StaticContentMessage
// ---------------------------------------------------------------------------

export interface StaticContentText {
  formatType: 'Text';
  text: string;
}

export interface StaticContentRichLink {
  formatType: 'RichLink';
  title?: string;
  url: string;
  description?: string;
  imageUrl?: string;
}

export interface StaticContentAttachmentUploadResult {
  resultType: string;
}

export interface StaticContentAttachment {
  /** MIME type as sent by the live service. */
  mimeType?: string;
  /** @deprecated Older/mock shape; the live service sends `mimeType`. Prefer `mimeType`. */
  contentType?: string;
  name: string;
  /** CRM ContentDocument/ContentVersion identifier for the stored attachment. */
  id: string;
  /** Opaque string. Live values are relative `/sfc/servlet.shepherd/...` paths the SDK never
   * fetches; the mock server sends a `data:` URL. */
  url?: string;
  /** Matches `id` of the corresponding entry in the message's `references`. */
  referenceId?: string;
  attachmentUploadResult?: StaticContentAttachmentUploadResult;
}

/** Reference to a CRM record backing an attachment. */
export interface MessageReference {
  recordId: string;
  id: string;
}

/** CRM-stored attachments delivered to the client. Receive-only. */
export interface StaticContentAttachments {
  formatType: 'Attachments';
  /** `null` from the live service when the upload carried no text. */
  text?: string | null;
  attachments: StaticContentAttachment[];
}

export interface StaticContentExternalAttachment {
  contentType: string;
  name: string;
  url: string;
}

/** Non-CRM-stored attachments sent by the client. Send-only. */
export interface StaticContentExternalAttachments {
  formatType: 'ExternalAttachments';
  text?: string;
  attachments: StaticContentExternalAttachment[];
}

export interface StaticContentWebView {
  formatType: 'WebView';
  url: string;
  title?: string;
}

export type StaticContentPayload =
  | StaticContentText
  | StaticContentRichLink
  | StaticContentAttachments
  | StaticContentExternalAttachments
  | StaticContentWebView;

export interface StaticContentMessage {
  messageType: 'StaticContentMessage';
  id: Uuid;
  inReplyToMessageId?: Uuid | null;
  references?: MessageReference[];
  customHandlingType?: string | null;
  contentCategory?: string | null;
  staticContent: StaticContentPayload;
}

// ---------------------------------------------------------------------------
// ChoicesMessage (receive-only)
// ---------------------------------------------------------------------------

export interface ChoiceOption {
  optionIdentifier: string;
  text: string;
  imageUrl?: string;
}

export interface ChoicesButtons {
  formatType: 'Buttons';
  text?: string;
  options: ChoiceOption[];
}

export interface ChoicesQuickReplies {
  formatType: 'QuickReplies';
  text?: string;
  options: ChoiceOption[];
}

export interface CarouselItem {
  title: string;
  text?: string;
  imageUrl?: string;
  options?: ChoiceOption[];
}

export interface ChoicesCarousel {
  formatType: 'Carousel';
  items: CarouselItem[];
}

export type ChoicesPayload = ChoicesButtons | ChoicesQuickReplies | ChoicesCarousel;

export interface ChoicesMessage {
  messageType: 'ChoicesMessage';
  id: Uuid;
  inReplyToMessageId?: Uuid | null;
  choices: ChoicesPayload;
}

// ---------------------------------------------------------------------------
// ChoicesResponseMessage (send-only)
// ---------------------------------------------------------------------------

export interface SelectedOption {
  optionIdentifier: string;
}

export interface ChoicesResponseSelections {
  formatType: 'Selections';
  selectedOptions: SelectedOption[];
}

export interface ChoicesResponseMessage {
  messageType: 'ChoicesResponseMessage';
  id: Uuid;
  inReplyToMessageId: Uuid;
  choicesResponse: ChoicesResponseSelections;
}

// ---------------------------------------------------------------------------
// FormMessage (receive-only)
// ---------------------------------------------------------------------------

export interface FormTitleItem {
  itemType: 'TitleItem';
  title: string;
}

export type FormInputLabel = FormTitleItem;

export interface FormInputDefinition {
  inputId: string;
  inputLabel?: FormInputLabel;
  /** Widget type for this input, e.g. `"SingleInputValue"`, `"SelectedOptionsInputValue"`. */
  inputValueType: string;
  required?: boolean;
  choiceListId?: string;
}

export interface FormInputs {
  formatType: 'Inputs';
  inputs: FormInputDefinition[];
}

export interface FormMessage {
  messageType: 'FormMessage';
  id: Uuid;
  inReplyToMessageId?: Uuid | null;
  form: FormInputs;
}

// ---------------------------------------------------------------------------
// FormResponseMessage (send-only) — results in a CRM record create/update.
// ---------------------------------------------------------------------------

export interface TextValue {
  valueType: 'TextValue';
  textValue: string;
}

export interface DateTimeValue {
  valueType: 'DateTimeValue';
  dateTimeValue: string;
}

/**
 * Sibling value-type wrappers referenced by the Types index but not individually captured in
 * the API reference sample payloads. Their shapes are inferred by analogy with
 * {@link TextValue}/{@link DateTimeValue} and may need adjustment once exercised against a real
 * org.
 */
export interface DateValue {
  valueType: 'DateValue';
  dateValue: string;
}

export interface IntegerValue {
  valueType: 'IntegerValue';
  integerValue: number;
}

export interface DoubleValue {
  valueType: 'DoubleValue';
  doubleValue: number;
}

export interface UrlValue {
  valueType: 'UrlValue';
  urlValue: string;
}

export interface SelectedFormOption {
  optionIdentifier: string;
  text?: string;
}

export type FormInputValueValue =
  TextValue | DateTimeValue | DateValue | IntegerValue | DoubleValue | UrlValue;

export interface SingleInputValue {
  inputValueType: 'SingleInputValue';
  inputId: string;
  inputLabel?: FormInputLabel;
  value: FormInputValueValue;
}

export interface SelectedOptionsInputValue {
  inputValueType: 'SelectedOptionsInputValue';
  inputId: string;
  inputLabel?: FormInputLabel;
  selectedOptions: SelectedFormOption[];
}

export type FormInputValue = SingleInputValue | SelectedOptionsInputValue;

export interface FormResponseResult {
  formatType: 'Result';
  inputValues: FormInputValue[];
}

export interface FormResponseMessage {
  messageType: 'FormResponseMessage';
  id: Uuid;
  inReplyToMessageId: Uuid;
  formResponse: FormResponseResult;
}

// ---------------------------------------------------------------------------
// Discriminated union of every message type, keyed on `messageType`.
// ---------------------------------------------------------------------------

/** Any message receivable from the server via SSE or `listConversationEntries`. */
export type InboundMessage = StaticContentMessage | ChoicesMessage | FormMessage;

/** Any message sendable via `sendMessage`/`sendFile`. */
export type OutboundMessage = StaticContentMessage | ChoicesResponseMessage | FormResponseMessage;

/** The full discriminated union of all documented message shapes. */
export type AbstractMessage =
  | StaticContentMessage
  | ChoicesMessage
  | ChoicesResponseMessage
  | FormMessage
  | FormResponseMessage;
