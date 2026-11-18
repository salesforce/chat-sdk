import type { NextFunction, Request, Response } from 'express';
import { IDLE_SESSION_TTL_MS, type MockServerStore } from '../store';

/** Shared shape for every error body this mock returns (`errors.ts` documents no fixed schema). */
export interface ErrorBody {
  message: string;
  errorCode?: string;
}

function sendError(res: Response, status: number, message: string, errorCode?: string): void {
  res.status(status).json({ message, ...(errorCode ? { errorCode } : {}) } satisfies ErrorBody);
}

/**
 * Express middleware requiring a valid `Authorization: Bearer <token>` header, matching the
 * real API's requirement on every endpoint except the two access-token-generation endpoints.
 * Populates `req.auth` on success.
 */
export function requireAuth(store: MockServerStore) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const header = req.header('authorization');
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
    if (!token) {
      sendError(res, 401, 'Missing Authorization: Bearer header.');
      return;
    }
    const record = store.tokens.get(token);
    if (!record || Date.now() - record.lastActivity > IDLE_SESSION_TTL_MS) {
      // A record that exists but is past its idle TTL reads identically to a token the store
      // never issued at all — same error, same lazy revoke — since a real server wouldn't
      // distinguish "unknown" from "expired" for a client with no other way to tell.
      if (record) {
        store.revokeToken(token);
      }
      sendError(res, 401, 'Invalid or expired access token.');
      return;
    }
    store.touchToken(token);
    req.auth = { token, ...record, capabilitiesVersion: record.capabilitiesVersion ?? '1' };
    next();
  };
}

export { sendError };
