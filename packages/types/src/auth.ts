import type { EpochMillis, LocaleString, Uuid } from './common';

/** The client platform reported when requesting an access token. */
export type Platform = 'Web' | 'Mobile';

/**
 * Client details sent in the `context` field of an access-token request. The service uses them to
 * identify the calling application and SDK build. Required for web apps.
 */
export interface AccessTokenRequestContext {
  /** The consuming application's name. Distinct from `clientName`, which identifies the SDK. */
  appName?: string;
  /** Identifies the SDK to the service. Set by the SDK. */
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
  /** The client platform. `createDevAuthAdapter` sends `'Web'` in `'unauthenticated'` mode when you
   * leave it unset. */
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
  /** The authorization scheme. Always `'JWT'`. */
  authorizationType: 'JWT';
  /**
   * JWT issued by the customer's own identity provider. Must include `sub`, `alg`, and `kid`
   * claims/headers and a valid `iss`; cannot be null or empty.
   */
  customerIdentityToken: string;
}

/** A participant in a messaging session, as returned in the access-token response. */
export interface MessagingParticipant {
  /** The participant's application type, e.g. `"iamessage"`. Not a closed enum. */
  appType?: string;
  /** The participant's role, e.g. `"EndUser"`. Not a closed enum. */
  role?: string;
  /** Salesforce-generated subject identifier for this participant. */
  subject: string;
  /** The name to show for this participant. */
  displayName?: string;
}

/** One field of a pre-chat form, as configured on the Embedded Service deployment. */
export interface PreChatFormField {
  /** The field's API name. */
  name: string;
  /** Position of the field in the form, in ascending order. */
  order: number;
  /** Field widget type, e.g. `"Text"`; the full enum of values is not documented. */
  type: string;
  /** Whether the user must fill in the field. */
  required: boolean;
  /** Maximum number of characters the field accepts. */
  maxLength?: number;
  /** Whether the field is not shown to the user. */
  isHidden?: boolean;
  /** The {@link ChoiceList.choiceListId} that supplies the field's options, for choice fields. */
  choiceListId?: string;
}

/** A pre-chat form defined on the Embedded Service deployment. */
export interface PreChatFormConfig {
  /** The form kind. Always `'PreChat'`. */
  formType: 'PreChat';
  /** Undocumented. The context in which the form is displayed. No known values. */
  displayContext: string;
  /** The fields of the form. */
  formFields: PreChatFormField[];
}

/** Allowed MIME types for file attachments, grouped by category. */
export interface EmbeddedServiceAttachmentTypesByCategory {
  /** Allowed image types. */
  image: string[];
  /** Allowed audio types. */
  audio: string[];
  /** Allowed video types. */
  video: string[];
  /** Allowed text types. */
  text: string[];
  /** Allowed types that fit no other category. */
  other: string[];
}

/** File attachment settings of the Embedded Service deployment. */
export interface EmbeddedServiceAttachmentsConfig {
  /** Whether the end user may send attachments to the agent. */
  endUserToAgent: boolean;
  /** Maximum file size in bytes (5 MB = `5242880` as of this writing). */
  maxFileSize: number;
  /** The file types the end user may send. */
  allowedFileTypes: EmbeddedServiceAttachmentTypesByCategory;
}

/** One selectable value of a {@link ChoiceList}. */
export interface ChoiceListValue {
  /** Position of the value in the list, in ascending order. */
  order: number;
  /** The label shown to the user. */
  choiceListValueName: string;
  /** The identifier of the value. */
  choiceListValueId: string;
  /** Whether this value is selected by default. */
  isDefaultValue: boolean;
}

/** A list of options that a pre-chat form field can offer. */
export interface ChoiceList {
  /** The identifier that fields reference through {@link PreChatFormField.choiceListId}. */
  choiceListId: string;
  /** The options of the list. */
  choiceListValues: ChoiceListValue[];
}

/** The choice lists defined on the Embedded Service deployment. */
export interface ChoiceListConfig {
  /** All choice lists of the deployment. */
  choiceList: ChoiceList[];
}

/** Messaging channel details of the Embedded Service deployment. */
export interface EmbeddedServiceMessagingChannelConfig {
  /** The Messaging Channel record ID. */
  channelAddressIdentifier: string;
  /** Observed value: `"Auth"`. */
  authMode: string;
}

/** The Embedded Service deployment configuration that the service returns with an access token. */
export interface EmbeddedServiceConfig {
  /** The name of the deployment. */
  name: string;
  /** Must read `"api"` for a correctly configured Custom Client deployment. */
  deploymentType: string;
  /** The messaging channel the deployment uses. */
  embeddedServiceMessagingChannel: EmbeddedServiceMessagingChannelConfig;
  /** The pre-chat forms of the deployment. */
  forms: PreChatFormConfig[];
  /** The attachment settings of the deployment. */
  attachments: EmbeddedServiceAttachmentsConfig;
  /** The choice lists that the forms reference. */
  choiceListConfig: ChoiceListConfig;
  /** Transcript settings. */
  transcript: {
    /** Whether the end user may download the conversation transcript. */
    allowTranscriptDownload: boolean;
  };
  /** Epoch milliseconds timestamp on the configuration. */
  timestamp: EpochMillis;
}

/** Wraps the deployment configuration in an {@link AccessTokenResponseContext}. */
export interface AccessTokenResponseConfiguration {
  /** The Embedded Service deployment configuration. */
  embeddedServiceConfig: EmbeddedServiceConfig;
}

/** Session context returned with an access token. */
export interface AccessTokenResponseContext {
  /** For mobile, echoes the request's `deviceId`; for web, a server-generated unique ID. */
  deviceId: string;
  /** The end user of the session, when the service returns one. */
  endUser?: MessagingParticipant;
  /** The deployment configuration. */
  configuration: AccessTokenResponseConfiguration;
}

/** Response body shared by both access-token generation endpoints. */
export interface AccessTokenResponse {
  /** The bearer token for later API calls. */
  accessToken: string;
  /** Seed value for the SSE `Last-Event-Id` header. */
  lastEventId: string;
  /** The session context and deployment configuration. */
  context: AccessTokenResponseContext;
}

/**
 * Response body for `generateContinuationToken`. Notably has no `context` field, unlike
 * {@link AccessTokenResponse}.
 */
export interface ContinuationAccessTokenResponse {
  /** The new bearer token for later API calls. */
  accessToken: string;
  /** Seed value for the SSE `Last-Event-Id` header. */
  lastEventId: string;
}

/** The push service that delivers notifications: `'APNS'` (Apple) or `'FCM'` (Firebase). */
export type PushServiceProvider = 'APNS' | 'FCM';

/** Request body for `registerDeviceForPushNotifications`. */
export interface RegisterDeviceForPushNotificationsRequest {
  /** The push service that issued `deviceToken`. */
  pushServiceProvider: PushServiceProvider;
  /** The device token from the push service. */
  deviceToken: string;
}

/** Marker type documenting the `conversationId` path/body parameter shape. */
export type ConversationId = Uuid;

/** Marker type documenting locale fields such as request bodies' `language`. */
export type Language = LocaleString;
