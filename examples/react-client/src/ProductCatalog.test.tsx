import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createInitialChatState } from '@salesforce/chat-sdk-core';
import { PRODUCTS, ProductCatalog } from './ProductCatalog';

afterEach(cleanup);

const snapshot = { ...createInitialChatState(), conversationId: 'conv-1' };
const client = {
  state: {
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
  },
  messages: { send: () => Promise.resolve({}) },
} as never;

describe('ProductCatalog', () => {
  it('renders one tile per product, all driven by the same client', () => {
    render(<ProductCatalog client={client} />);

    for (const product of PRODUCTS) {
      expect(
        screen.getByRole('button', { name: new RegExp(`^chat about ${product.name}`, 'i') }),
      ).not.toBeNull();
    }
  });

  it('keeps one tile active at a time and closes it on request', () => {
    render(<ProductCatalog client={client} />);

    fireEvent.click(screen.getByRole('button', { name: /^chat about trail backpack/i }));
    expect(screen.getByLabelText('Ask about Trail Backpack')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^chat about camp stove/i }));
    expect(screen.getByLabelText('Ask about Camp Stove')).not.toBeNull();
    expect(screen.queryByLabelText('Ask about Trail Backpack')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /close chat about camp stove/i }));
    expect(screen.queryByLabelText('Ask about Camp Stove')).toBeNull();
  });
});
