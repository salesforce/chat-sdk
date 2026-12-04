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
  // happy-dom 21 does not load iframe pages by default, so `contentWindow` is null there. Give each
  // iframe its own distinct window so the test does not depend on the DOM library's iframe loading.
  function withWindow(frame: HTMLIFrameElement): Window {
    const frameWindow = {} as Window;
    Object.defineProperty(frame, 'contentWindow', { value: frameWindow, configurable: true });
    return frameWindow;
  }

  it('accepts only the window of the marked iframe', () => {
    const { container } = render(<CatalogFrame />);
    const marked = container.querySelector('iframe')!;
    const stranger = document.createElement('iframe');
    document.body.appendChild(stranger);
    const markedWindow = withWindow(marked);
    const strangerWindow = withWindow(stranger);

    expect(isCatalogFrame(markedWindow)).toBe(true);
    expect(isCatalogFrame(strangerWindow)).toBe(false);
    expect(isCatalogFrame(window)).toBe(false);
    expect(isCatalogFrame(null)).toBe(false);
  });

  it('rejects a null source even when the marked iframe has no window', () => {
    const { container } = render(<CatalogFrame />);
    const marked = container.querySelector('iframe')!;
    Object.defineProperty(marked, 'contentWindow', { value: null, configurable: true });

    expect(isCatalogFrame(null)).toBe(false);
  });
});
