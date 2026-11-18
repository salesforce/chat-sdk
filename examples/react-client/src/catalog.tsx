import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connectToPrimary } from '@salesforce/chat-sdk-adapter-primary-link';
import { SecondaryClient } from '@salesforce/chat-sdk-core';
import { ProductCatalog } from './ProductCatalog';
import './styles.css';

// Entry for `catalog.html`: the "customer site", embedded in the page that hosts the chat. It plays
// the secondary: one `SecondaryClient` drives every product tile, with no auth, connection or
// conversation setup of its own. It attaches to the page that embeds it and never sees the token.
const client = new SecondaryClient(connectToPrimary({ targetOrigin: window.location.origin }));
client.connect().catch((error: unknown) => {
  console.error('Could not reach the primary chat:', error);
});

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root element in catalog.html');
}
createRoot(rootElement).render(
  <StrictMode>
    <ProductCatalog client={client} />
  </StrictMode>,
);
