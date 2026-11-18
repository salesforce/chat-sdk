import { useState } from 'react';
import type { ReactElement } from 'react';
import type { SecondaryClient } from '@salesforce/chat-sdk-core';
import { ProductTile } from './ProductTile';

export interface Product {
  id: string;
  name: string;
  price: string;
}

export const PRODUCTS: readonly Product[] = [
  { id: 'trail-pack', name: 'Trail Backpack', price: '$89' },
  { id: 'camp-stove', name: 'Camp Stove', price: '$45' },
  { id: 'rain-shell', name: 'Rain Shell', price: '$120' },
];

/**
 * The customer's catalog page, running inside the iframe as the single secondary context. Every
 * tile shares the one `SecondaryClient`; this page decides which tile is active (one at a time).
 */
export function ProductCatalog({
  client,
  products = PRODUCTS,
}: {
  client: Pick<SecondaryClient, 'state' | 'messages'>;
  products?: readonly Product[];
}): ReactElement {
  const [activeId, setActiveId] = useState<string | null>(null);
  return (
    <section className="catalog" aria-label="Product catalog">
      <h1 className="catalog-title">Outfitters</h1>
      <p className="catalog-note">
        This page is a secondary context: one client drives every card. Open the main chat (bottom
        right of the host page) to start a conversation, then activate a card to chat from it. Only
        one card is active at a time, and its mini chat disappears when you switch or close it; the
        main chat keeps everything.
      </p>
      <div className="catalog-grid">
        {products.map((product) => (
          <article key={product.id} className="product-card">
            <h2 className="product-name">{product.name}</h2>
            <p className="product-price">{product.price}</p>
            <div className="product-chat">
              <ProductTile
                client={client}
                productName={product.name}
                active={activeId === product.id}
                onActivate={() => setActiveId(product.id)}
                onClose={() => setActiveId((current) => (current === product.id ? null : current))}
              />
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
