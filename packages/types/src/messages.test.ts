import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  AbstractMessage,
  ChoicesResponseMessage,
  FormResponseMessage,
  StaticContentMessage,
} from './messages';

/**
 * These are primarily compile-time checks: if the discriminated unions in `messages.ts` stop
 * narrowing correctly (e.g. a field becomes optional on the wrong branch), this file fails to
 * typecheck. The runtime assertions exist so `vitest run` still exercises the file instead of
 * relying solely on `tsc --noEmit`.
 */
describe('AbstractMessage discriminated union', () => {
  it('narrows to StaticContentMessage via messageType', () => {
    const message: AbstractMessage = {
      messageType: 'StaticContentMessage',
      id: '11111111-1111-4111-8111-111111111111',
      staticContent: { formatType: 'Text', text: 'hello' },
    };

    if (message.messageType === 'StaticContentMessage') {
      expectTypeOf(message).toEqualTypeOf<StaticContentMessage>();
      expect(message.staticContent.formatType).toBe('Text');
    } else {
      throw new Error('expected StaticContentMessage branch');
    }
  });

  it('narrows to ChoicesResponseMessage and requires inReplyToMessageId', () => {
    const message: AbstractMessage = {
      messageType: 'ChoicesResponseMessage',
      id: '22222222-2222-4222-8222-222222222222',
      inReplyToMessageId: '11111111-1111-4111-8111-111111111111',
      choicesResponse: {
        formatType: 'Selections',
        selectedOptions: [{ optionIdentifier: 'opt-1' }],
      },
    };

    if (message.messageType === 'ChoicesResponseMessage') {
      expectTypeOf(message).toEqualTypeOf<ChoicesResponseMessage>();
      expect(message.choicesResponse.selectedOptions).toHaveLength(1);
    } else {
      throw new Error('expected ChoicesResponseMessage branch');
    }
  });

  it('narrows to FormResponseMessage with a TextValue input', () => {
    const message: AbstractMessage = {
      messageType: 'FormResponseMessage',
      id: '33333333-3333-4333-8333-333333333333',
      inReplyToMessageId: '11111111-1111-4111-8111-111111111111',
      formResponse: {
        formatType: 'Result',
        inputValues: [
          {
            inputValueType: 'SingleInputValue',
            inputId: 'input-1',
            value: { valueType: 'TextValue', textValue: 'Jane Doe' },
          },
        ],
      },
    };

    if (message.messageType === 'FormResponseMessage') {
      expectTypeOf(message).toEqualTypeOf<FormResponseMessage>();
      const [inputValue] = message.formResponse.inputValues;
      expect(inputValue?.inputValueType).toBe('SingleInputValue');
    } else {
      throw new Error('expected FormResponseMessage branch');
    }
  });
});
