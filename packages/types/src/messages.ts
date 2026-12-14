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

/** Plain text content of a {@link StaticContentMessage}. */
export interface StaticContentText {
  /** The format discriminator. Always `'Text'`. */
  formatType: 'Text';
  /** The message text. */
  text: string;
}

/** A link preview: a URL with an optional title, description and image. */
export interface StaticContentRichLink {
  /** The format discriminator. Always `'RichLink'`. */
  formatType: 'RichLink';
  /** The title of the link. */
  title?: string;
  /** The target URL. */
  url: string;
  /** A short description of the link target. */
  description?: string;
  /** URL of a preview image. */
  imageUrl?: string;
}

/** The outcome of an attachment upload, as reported on a {@link StaticContentAttachment}. */
export interface StaticContentAttachmentUploadResult {
  /** The upload result code. The set of values is not documented. */
  resultType: string;
}

/** One CRM-stored attachment of a {@link StaticContentAttachments} payload. */
export interface StaticContentAttachment {
  /** MIME type as sent by the live service. */
  mimeType?: string;
  /** @deprecated Older/mock shape; the live service sends `mimeType`. Prefer `mimeType`. */
  contentType?: string;
  /** The file name. */
  name: string;
  /** CRM ContentDocument/ContentVersion identifier for the stored attachment. */
  id: string;
  /** Opaque string. Live values are relative `/sfc/servlet.shepherd/...` paths the SDK never
   * fetches; the mock server sends a `data:` URL. */
  url?: string;
  /** Matches `id` of the corresponding entry in the message's `references`. */
  referenceId?: string;
  /** The result of the upload, when the service reports one. */
  attachmentUploadResult?: StaticContentAttachmentUploadResult;
}

/** Reference to a CRM record backing an attachment. */
export interface MessageReference {
  /** The ID of the CRM record. */
  recordId: string;
  /** The reference ID. A {@link StaticContentAttachment.referenceId} points to it. */
  id: string;
}

/** CRM-stored attachments delivered to the client. Receive-only. */
export interface StaticContentAttachments {
  /** The format discriminator. Always `'Attachments'`. */
  formatType: 'Attachments';
  /** `null` from the live service when the upload carried no text. */
  text?: string | null;
  /** The attachments of the message. */
  attachments: StaticContentAttachment[];
}

/** One attachment that the client sends by URL in a {@link StaticContentExternalAttachments}. */
export interface StaticContentExternalAttachment {
  /** The MIME type of the file. */
  contentType: string;
  /** The file name. */
  name: string;
  /** The URL of the file. */
  url: string;
}

/** Non-CRM-stored attachments sent by the client. Send-only. */
export interface StaticContentExternalAttachments {
  /** The format discriminator. Always `'ExternalAttachments'`. */
  formatType: 'ExternalAttachments';
  /** Text that accompanies the attachments. */
  text?: string;
  /** The attachments of the message. */
  attachments: StaticContentExternalAttachment[];
}

/** A web page that the client shows inside the conversation. */
export interface StaticContentWebView {
  /** The format discriminator. Always `'WebView'`. */
  formatType: 'WebView';
  /** The URL of the page. */
  url: string;
  /** The title of the page. */
  title?: string;
}

/** The payload of a {@link StaticContentMessage}. Narrow on `formatType`. */
export type StaticContentPayload =
  | StaticContentText
  | StaticContentRichLink
  | StaticContentAttachments
  | StaticContentExternalAttachments
  | StaticContentWebView;

/** A message with fixed content: text, a link, attachments or a web view. Sent and received. */
export interface StaticContentMessage {
  /** The message type discriminator. Always `'StaticContentMessage'`. */
  messageType: 'StaticContentMessage';
  /** The unique ID of the message. */
  id: Uuid;
  /** The ID of the message that this message answers. */
  inReplyToMessageId?: Uuid | null;
  /** CRM records that back the attachments of the message. */
  references?: MessageReference[];
  /** Handling hint for the message. The set of values is not documented. */
  customHandlingType?: string | null;
  /** Content category of the message. The set of values is not documented. */
  contentCategory?: string | null;
  /** The content. Narrow on `formatType`. */
  staticContent: StaticContentPayload;
}

// ---------------------------------------------------------------------------
// ChoicesMessage (receive-only)
// ---------------------------------------------------------------------------

/** One option of a button, quick-reply or carousel choice. */
export interface ChoiceOption {
  /** The ID to send back in a {@link SelectedOption} when the user picks this option. */
  optionIdentifier: string;
  /** The label shown to the user. */
  text: string;
  /** URL of an image for the option. */
  imageUrl?: string;
}

/** Choices that show as buttons. */
export interface ChoicesButtons {
  /** The format discriminator. Always `'Buttons'`. */
  formatType: 'Buttons';
  /** Text that introduces the buttons. */
  text?: string;
  /** The buttons. */
  options: ChoiceOption[];
}

/** Choices that show as quick replies. */
export interface ChoicesQuickReplies {
  /** The format discriminator. Always `'QuickReplies'`. */
  formatType: 'QuickReplies';
  /** Text that introduces the quick replies. */
  text?: string;
  /** The quick replies. */
  options: ChoiceOption[];
}

/** One card of a {@link ChoicesCarousel}. */
export interface CarouselItem {
  /** The title of the card. */
  title: string;
  /** The body text of the card. */
  text?: string;
  /** URL of an image for the card. */
  imageUrl?: string;
  /** Options the user can pick on the card. */
  options?: ChoiceOption[];
}

/** Choices that show as a carousel of cards. */
export interface ChoicesCarousel {
  /** The format discriminator. Always `'Carousel'`. */
  formatType: 'Carousel';
  /** The cards. */
  items: CarouselItem[];
}

/** The payload of a {@link ChoicesMessage}. Narrow on `formatType`. */
export type ChoicesPayload = ChoicesButtons | ChoicesQuickReplies | ChoicesCarousel;

/** A message that offers choices. Receive-only. Answer with a {@link ChoicesResponseMessage}. */
export interface ChoicesMessage {
  /** The message type discriminator. Always `'ChoicesMessage'`. */
  messageType: 'ChoicesMessage';
  /** The unique ID of the message. */
  id: Uuid;
  /** The ID of the message that this message answers. */
  inReplyToMessageId?: Uuid | null;
  /** The choices on offer. Narrow on `formatType`. */
  choices: ChoicesPayload;
}

// ---------------------------------------------------------------------------
// ChoicesResponseMessage (send-only)
// ---------------------------------------------------------------------------

/** An option that the user picked. */
export interface SelectedOption {
  /** The {@link ChoiceOption.optionIdentifier} of the picked option. */
  optionIdentifier: string;
}

/** The user's selections in a {@link ChoicesResponseMessage}. */
export interface ChoicesResponseSelections {
  /** The format discriminator. Always `'Selections'`. */
  formatType: 'Selections';
  /** The options that the user picked. */
  selectedOptions: SelectedOption[];
}

/** The user's answer to a {@link ChoicesMessage}. Send-only. */
export interface ChoicesResponseMessage {
  /** The message type discriminator. Always `'ChoicesResponseMessage'`. */
  messageType: 'ChoicesResponseMessage';
  /** The unique ID of the message. Generated by the client. */
  id: Uuid;
  /** The ID of the {@link ChoicesMessage} that this message answers. */
  inReplyToMessageId: Uuid;
  /** The options that the user picked. */
  choicesResponse: ChoicesResponseSelections;
}

// ---------------------------------------------------------------------------
// FormMessage (receive-only)
// ---------------------------------------------------------------------------

/** A label that consists of a title. */
export interface FormTitleItem {
  /** The item type discriminator. Always `'TitleItem'`. */
  itemType: 'TitleItem';
  /** The label text. */
  title: string;
}

/** The label of a form input. */
export type FormInputLabel = FormTitleItem;

/** One input that a {@link FormMessage} asks the user to fill in. */
export interface FormInputDefinition {
  /** The ID of the input. The matching {@link FormInputValue} repeats it. */
  inputId: string;
  /** The label of the input. */
  inputLabel?: FormInputLabel;
  /** Widget type for this input, e.g. `"SingleInputValue"`, `"SelectedOptionsInputValue"`. */
  inputValueType: string;
  /** Whether the user must fill in the input. */
  required?: boolean;
  /** The ID of the choice list that supplies the options, for choice inputs. */
  choiceListId?: string;
}

/** The inputs of a {@link FormMessage}. */
export interface FormInputs {
  /** The format discriminator. Always `'Inputs'`. */
  formatType: 'Inputs';
  /** The inputs to fill in. */
  inputs: FormInputDefinition[];
}

/** A message that asks for form input. Receive-only. Answer with a {@link FormResponseMessage}. */
export interface FormMessage {
  /** The message type discriminator. Always `'FormMessage'`. */
  messageType: 'FormMessage';
  /** The unique ID of the message. */
  id: Uuid;
  /** The ID of the message that this message answers. */
  inReplyToMessageId?: Uuid | null;
  /** The form. */
  form: FormInputs;
}

// ---------------------------------------------------------------------------
// FormResponseMessage (send-only) — results in a CRM record create/update.
// ---------------------------------------------------------------------------

/** A text value of a form input. */
export interface TextValue {
  /** The value type discriminator. Always `'TextValue'`. */
  valueType: 'TextValue';
  /** The text. */
  textValue: string;
}

/** A date-and-time value of a form input. */
export interface DateTimeValue {
  /** The value type discriminator. Always `'DateTimeValue'`. */
  valueType: 'DateTimeValue';
  /** The date and time, as a string. */
  dateTimeValue: string;
}

/**
 * Sibling value-type wrappers referenced by the Types index but not individually captured in
 * the API reference sample payloads. Their shapes are inferred by analogy with
 * {@link TextValue}/{@link DateTimeValue} and may need adjustment once exercised against a real
 * org.
 */
export interface DateValue {
  /** The value type discriminator. Always `'DateValue'`. */
  valueType: 'DateValue';
  /** The date, as a string. */
  dateValue: string;
}

/** An integer value of a form input. See {@link DateValue} for the caveat on this shape. */
export interface IntegerValue {
  /** The value type discriminator. Always `'IntegerValue'`. */
  valueType: 'IntegerValue';
  /** The integer. */
  integerValue: number;
}

/** A floating-point value of a form input. See {@link DateValue} for the caveat on this shape. */
export interface DoubleValue {
  /** The value type discriminator. Always `'DoubleValue'`. */
  valueType: 'DoubleValue';
  /** The number. */
  doubleValue: number;
}

/** A URL value of a form input. See {@link DateValue} for the caveat on this shape. */
export interface UrlValue {
  /** The value type discriminator. Always `'UrlValue'`. */
  valueType: 'UrlValue';
  /** The URL. */
  urlValue: string;
}

/** An option that the user picked in a form choice input. */
export interface SelectedFormOption {
  /** The identifier of the picked option. */
  optionIdentifier: string;
  /** The label of the picked option. */
  text?: string;
}

/** The typed value of a {@link SingleInputValue}. Narrow on `valueType`. */
export type FormInputValueValue =
  TextValue | DateTimeValue | DateValue | IntegerValue | DoubleValue | UrlValue;

/** The user's answer to an input that takes one value. */
export interface SingleInputValue {
  /** The input type discriminator. Always `'SingleInputValue'`. */
  inputValueType: 'SingleInputValue';
  /** The {@link FormInputDefinition.inputId} of the input that this value answers. */
  inputId: string;
  /** The label of the input. */
  inputLabel?: FormInputLabel;
  /** The value that the user entered. */
  value: FormInputValueValue;
}

/** The user's answer to an input that offers options. */
export interface SelectedOptionsInputValue {
  /** The input type discriminator. Always `'SelectedOptionsInputValue'`. */
  inputValueType: 'SelectedOptionsInputValue';
  /** The {@link FormInputDefinition.inputId} of the input that this value answers. */
  inputId: string;
  /** The label of the input. */
  inputLabel?: FormInputLabel;
  /** The options that the user picked. */
  selectedOptions: SelectedFormOption[];
}

/** The user's answer to one form input. Narrow on `inputValueType`. */
export type FormInputValue = SingleInputValue | SelectedOptionsInputValue;

/** The filled-in values of a {@link FormResponseMessage}. */
export interface FormResponseResult {
  /** The format discriminator. Always `'Result'`. */
  formatType: 'Result';
  /** The answers, one per input. */
  inputValues: FormInputValue[];
}

/** The user's answer to a {@link FormMessage}. Send-only. */
export interface FormResponseMessage {
  /** The message type discriminator. Always `'FormResponseMessage'`. */
  messageType: 'FormResponseMessage';
  /** The unique ID of the message. Generated by the client. */
  id: Uuid;
  /** The ID of the {@link FormMessage} that this message answers. */
  inReplyToMessageId: Uuid;
  /** The filled-in values. */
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
