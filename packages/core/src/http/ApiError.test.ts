import { describe, expect, it } from 'vitest';
import { ApiError } from './ApiError';

const make = (status: number, body: string | null) =>
  new ApiError({ status, endpoint: '/conversation/c/message', method: 'POST', body });

describe('ApiError conversation-closed detection', () => {
  it('reads errorCode from a JSON body', () => {
    const error = make(412, '{"message":"closed","errorCode":"PRECONDITION_FAILED"}');
    expect(error.errorCode).toBe('PRECONDITION_FAILED');
    expect(error.isConversationClosed).toBe(true);
  });

  it('treats a bare 412 as conversation closed', () => {
    expect(make(412, null).isConversationClosed).toBe(true);
  });

  it('is false for other errors, with or without a usable body', () => {
    expect(make(400, '{"message":"bad"}').isConversationClosed).toBe(false);
    expect(make(500, 'not json').errorCode).toBeUndefined();
    expect(make(500, '["x"]').errorCode).toBeUndefined();
    expect(make(500, '{"errorCode":5}').errorCode).toBeUndefined();
  });
});
