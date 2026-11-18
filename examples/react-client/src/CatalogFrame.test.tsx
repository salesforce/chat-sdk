import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { CATALOG_URL, CatalogFrame } from './CatalogFrame';
import { CATALOG_FRAME_ATTRIBUTE, isCatalogFrame } from './primaryDemo';

afterEach(cleanup);

describe('CatalogFrame', () => {
  it('embeds a single marked catalog iframe', () => {
    const { container } = render(<CatalogFrame />);

    const frames = container.querySelectorAll(`iframe[${CATALOG_FRAME_ATTRIBUTE}]`);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toHaveAttribute('src', CATALOG_URL);
  });
});

describe('isCatalogFrame', () => {
  it('accepts only the window of the marked iframe', () => {
    const { container } = render(<CatalogFrame />);
    const marked = container.querySelector('iframe')!;
    const stranger = document.createElement('iframe');
    document.body.appendChild(stranger);

    expect(isCatalogFrame(marked.contentWindow)).toBe(true);
    expect(isCatalogFrame(stranger.contentWindow)).toBe(false);
    expect(isCatalogFrame(null)).toBe(false);
  });
});
