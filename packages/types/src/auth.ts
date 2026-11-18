import type { EpochMillis, LocaleString, Uuid } from './common';

/** The client platform reported when requesting an access token. Defaults to `'Web'`. */
export type Platform = 'Web' | 'Mobile';

export interface AccessTokenRequestContext {
  /** The consuming application's name. Distinct from `clientName`, which identifies the SDK. */
  appName?: string;
  /** Identifies the SDK to the service (SCRT2 IA-Message). Set by the SDK. */
  clientName?: string;
  /** Service client version: 1-3 numeric parts, each 1-5 digits, at most 25 characters. Set by the SDK. */
  clientVersion?: string;
}

/**
 * Fields shared by both the authenticated- and unauthenticated-user access-token requests.
 * See `generateAccessTokenForAuthenticatedUser` / `generateAccessTokenForUnauthenticatedUser`.
 */
export interface BaseAuthorizationRequest {
  /** 15-character Salesforce org ID. */
  orgId: string;
  /** Embedded Service deployment API name; its `deploymentType` must be `"Custom Client"`. */
  esDeveloperName: string;
  /**
   * A capabilities version identifier for this client. The API reference shows string literal
   * examples (e.g. `"1"`) but also references growing numeric capability gates elsewhere (e.g.
   * file-type support "as of capabilitiesVersion 63"), so this is typed as an open string rather
   * than a closed literal union.
   */
  capabilitiesVersion: string;
  platform?: Platform;
  /** Client-generated device identifier; for mobile this is echoed back, for web one may be
   * server-generated if omitted. */
  deviceId?: string;
  /** Required for web apps. */
  context?: AccessTokenRequestContext;
  /** Client-generated CAPTCHA verification token, if CAPTCHA is enabled for the deployment. */
  captchaToken?: string;
}

/** Request body for `generateAccessTokenForUnauthenticatedUser`. */
export type UnauthenticatedAccessTokenRequest = BaseAuthorizationRequest;

/** Request body for `generateAccessTokenForAuthenticatedUser`. */
export interface AuthenticatedAccessTokenRequest extends BaseAuthorizationRequest {
  authorizationType: 'JWT';
  /**
   * JWT issued by the customer's own identity provider. Must include `sub`, `alg`, and `kid`
   * claims/headers and a valid `iss`; cannot be null or empty.
   */
  customerIdentityToken: string;
}

export interface MessagingParticipant {
  appType?: string;
  role?: string;
  /** Salesforce-generated subject identifier for this participant. */
  subject: string;
  displayName?: string;
}

export interface PreChatFormField {
  name: string;
  order: number;
  /** Field widget type, e.g. `"Text"`; the full enum of values is not documented. */
  type: string;
  required: boolean;
  maxLength?: number;
  isHidden?: boolean;
  choiceListId?: string;
}

export interface PreChatFormConfig {
  formType: 'PreChat';
  displayContext: string;
  formFields: PreChatFormField[];
}

export interface EmbeddedServiceAttachmentTypesByCategory {
  image: string[];
  audio: string[];
  video: string[];
  text: string[];
  other: string[];
}

export interface EmbeddedServiceAttachmentsConfig {
  endUserToAgent: boolean;
  /** Maximum file size in bytes (5 MB = `5242880` as of this writing). */
  maxFileSize: number;
  allowedFileTypes: EmbeddedServiceAttachmentTypesByCategory;
}

export interface ChoiceListValue {
  order: number;
  choiceListValueName: string;
  choiceListValueId: string;
  isDefaultValue: boolean;
}

export interface ChoiceList {
  choiceListId: string;
  choiceListValues: ChoiceListValue[];
}

export interface ChoiceListConfig {
  choiceList: ChoiceList[];
}

export interface EmbeddedServiceMessagingChannelConfig {
  channelAddressIdentifier: string;
  /** Observed value: `"Auth"`. */
  authMode: string;
}

export interface EmbeddedServiceConfig {
  name: string;
  /** Must read `"api"` for a correctly configured Custom Client deployment. */
  deploymentType: string;
  embeddedServiceMessagingChannel: EmbeddedServiceMessagingChannelConfig;
  forms: PreChatFormConfig[];
  attachments: EmbeddedServiceAttachmentsConfig;
  choiceListConfig: ChoiceListConfig;
  transcript: {
    allowTranscriptDownload: boolean;
  };
  timestamp: EpochMillis;
}

export interface AccessTokenResponseConfiguration {
  embeddedServiceConfig: EmbeddedServiceConfig;
}

export interface AccessTokenResponseContext {
  /** For mobile, echoes the request's `deviceId`; for web, a server-generated unique ID. */
  deviceId: string;
  endUser?: MessagingParticipant;
  configuration: AccessTokenResponseConfiguration;
}

/** Response body shared by both access-token generation endpoints. */
export interface AccessTokenResponse {
  accessToken: string;
  /** Seed value for the SSE `Last-Event-Id` header. */
  lastEventId: string;
  context: AccessTokenResponseContext;
}

/**
 * Response body for `generateContinuationToken`. Notably has no `context` field, unlike
 * {@link AccessTokenResponse}.
 */
export interface ContinuationAccessTokenResponse {
  accessToken: string;
  lastEventId: string;
}

export type PushServiceProvider = 'APNS' | 'FCM';

export interface RegisterDeviceForPushNotificationsRequest {
  pushServiceProvider: PushServiceProvider;
  deviceToken: string;
}

/** Marker type documenting the `conversationId` path/body parameter shape. */
export type ConversationId = Uuid;

/** Marker type documenting locale fields such as request bodies' `language`. */
export type Language = LocaleString;
