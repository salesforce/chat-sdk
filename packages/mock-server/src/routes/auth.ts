import { Router } from 'express';
import type {
  AccessTokenResponse,
  AuthenticatedAccessTokenRequest,
  ContinuationAccessTokenResponse,
  EmbeddedServiceConfig,
  UnauthenticatedAccessTokenRequest,
} from '@salesforce/chat-sdk-types';
import type { MockServerStore } from '../store';
import { requireAuth, sendError } from '../middleware/auth';
import { createFakeJwt, newId } from '../utils/tokens';
import { MOCK_CHANNEL_ADDRESS_IDENTIFIER } from '../store';
import { isSupportedCapabilitiesVersion, SUPPORTED_CAPABILITIES_VERSIONS } from '../capabilities';

function unsupportedCapabilitiesMessage(value: unknown): string {
  return `Unsupported capabilitiesVersion ${JSON.stringify(value)}. Supported: ${SUPPORTED_CAPABILITIES_VERSIONS.join(', ')}.`;
}

/** Builds a plausible `embeddedServiceConfig` for a correctly configured Custom Client deployment. */
function buildEmbeddedServiceConfig(esDeveloperName: string): EmbeddedServiceConfig {
  return {
    name: esDeveloperName,
    // Must read "api" to mirror a correctly configured Custom Client deployment.
    deploymentType: 'api',
    embeddedServiceMessagingChannel: {
      channelAddressIdentifier: MOCK_CHANNEL_ADDRESS_IDENTIFIER,
      authMode: 'Auth',
    },
    forms: [],
    attachments: {
      endUserToAgent: true,
      maxFileSize: 5 * 1024 * 1024,
      allowedFileTypes: {
        image: ['image/png', 'image/jpeg', 'image/gif'],
        audio: [],
        video: [],
        text: ['application/pdf'],
        other: [],
      },
    },
    choiceListConfig: {
      choiceList: [],
    },
    transcript: {
      allowTranscriptDownload: true,
    },
    timestamp: Date.now(),
  };
}

export function createAuthRouter(store: MockServerStore): Router {
  const router = Router();

  router.post('/authorization/unauthenticated/access-token', (req, res) => {
    const body = req.body as Partial<UnauthenticatedAccessTokenRequest>;
    if (!body.orgId || !body.esDeveloperName) {
      sendError(res, 400, 'orgId and esDeveloperName are required.');
      return;
    }

    if (!isSupportedCapabilitiesVersion(body.capabilitiesVersion)) {
      sendError(res, 400, unsupportedCapabilitiesMessage(body.capabilitiesVersion));
      return;
    }

    const token = createFakeJwt();
    const subject = `v1/iamessage/UNAUTH/${body.orgId}/uid:${newId()}`;
    store.issueToken(token, {
      subject,
      orgId: body.orgId,
      esDeveloperName: body.esDeveloperName,
      capabilitiesVersion: String(body.capabilitiesVersion),
    });

    const response: AccessTokenResponse = {
      accessToken: token,
      lastEventId: store.currentCursor(),
      context: {
        deviceId: body.deviceId ?? newId(),
        configuration: {
          embeddedServiceConfig: buildEmbeddedServiceConfig(body.esDeveloperName),
        },
      },
    };
    res.status(200).json(response);
  });

  router.post('/authorization/authenticated/access-token', (req, res) => {
    const body = req.body as Partial<AuthenticatedAccessTokenRequest>;
    if (!body.orgId || !body.esDeveloperName || !body.customerIdentityToken) {
      sendError(res, 400, 'orgId, esDeveloperName, and customerIdentityToken are required.');
      return;
    }

    if (!isSupportedCapabilitiesVersion(body.capabilitiesVersion)) {
      sendError(res, 400, unsupportedCapabilitiesMessage(body.capabilitiesVersion));
      return;
    }

    const token = createFakeJwt();
    const subject = `v1/iamessage/AUTH/${body.orgId}/uid:${newId()}`;
    store.issueToken(token, {
      subject,
      orgId: body.orgId,
      esDeveloperName: body.esDeveloperName,
      capabilitiesVersion: String(body.capabilitiesVersion),
    });

    const response: AccessTokenResponse = {
      accessToken: token,
      lastEventId: store.currentCursor(),
      context: {
        deviceId: body.deviceId ?? newId(),
        endUser: { subject },
        configuration: {
          embeddedServiceConfig: buildEmbeddedServiceConfig(body.esDeveloperName),
        },
      },
    };
    res.status(200).json(response);
  });

  router.delete('/authorization/authenticated/access-token', requireAuth(store), (req, res) => {
    store.revokeToken(req.auth!.token);
    res.status(204).end();
  });

  /**
   * Test-only hook to make token expiry demonstrable/exercisable end-to-end: revokes the
   * *current* bearer's token so the client's very next authenticated request 401s exactly as it
   * would against a real token that expired server-side (`requireAuth` already returns 401
   * "Invalid or expired access token." for an unknown token, so no changes needed there). Not part
   * of the real Enhanced Chat v2.0 API surface — scoped under `/__test__` to make that obvious.
   */
  router.post('/__test__/expire-token', requireAuth(store), (req, res) => {
    store.revokeToken(req.auth!.token);
    res.status(204).end();
  });

  router.get('/authorization/continuation-access-token', requireAuth(store), (req, res) => {
    const { subject, orgId, esDeveloperName, capabilitiesVersion } = req.auth!;
    const newToken = createFakeJwt();
    store.issueToken(newToken, { subject, orgId, esDeveloperName, capabilitiesVersion });

    const response: ContinuationAccessTokenResponse = {
      accessToken: newToken,
      lastEventId: store.currentCursor(),
    };
    res.status(200).json(response);
  });

  return router;
}
