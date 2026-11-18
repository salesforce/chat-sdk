import type { ReactElement } from 'react';
import { CATALOG_FRAME_ATTRIBUTE } from './primaryDemo';

/** URL of the catalog page, served by this app so it is same-origin with the host. */
export const CATALOG_URL = '/catalog.html';

/** The host page's view of the customer site: a single iframe that attaches as the secondary. */
export function CatalogFrame(): ReactElement {
  return (
    <iframe
      {...{ [CATALOG_FRAME_ATTRIBUTE]: '' }}
      className="catalog-frame"
      title="Product catalog"
      src={CATALOG_URL}
    />
  );
}
