import { Router } from 'express';
import type { RegisterDeviceForPushNotificationsRequest } from '@salesforce/chat-sdk-types';
import type { MockServerStore } from '../store';
import { requireAuth, sendError } from '../middleware/auth';

export function createNotificationsRouter(store: MockServerStore): Router {
  const router = Router();

  router.post('/notification-registration', requireAuth(store), (req, res) => {
    const body = req.body as Partial<RegisterDeviceForPushNotificationsRequest>;
    if (!body.pushServiceProvider || !body.deviceToken) {
      sendError(res, 400, 'pushServiceProvider and deviceToken are required.');
      return;
    }
    res.status(204).end();
  });

  router.delete('/notification-registration', requireAuth(store), (_req, res) => {
    res.status(204).end();
  });

  return router;
}
