import { v4 as uuidv4 } from 'uuid';

/**
 * Builds a JWT-shaped (but not cryptographically valid) fake bearer token: three
 * base64url-ish segments separated by dots, so consumers that merely check the shape
 * (e.g. `token.split('.').length === 3`) behave the same as against the real API.
 */
export function createFakeJwt(): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'none', typ: 'JWT' }));
  const payload = base64UrlEncode(JSON.stringify({ sub: uuidv4(), iat: Date.now() }));
  const signature = base64UrlEncode(uuidv4());
  return `${header}.${payload}.${signature}`;
}

function base64UrlEncode(value: string): string {
  return Buffer.from(value, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Generates a fresh UUID for entry/message/file identifiers. */
export function newId(): string {
  return uuidv4();
}
