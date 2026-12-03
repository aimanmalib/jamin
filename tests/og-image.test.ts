// Link preview image and Apple touch icon (decision 0031): the committed files match config/jamin.json site.share,
// and the card template fills from config, lang files and the site's own colour tokens.
import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig, type ShareConfig } from '../src/config.js';
import { cardHtml, fillSlots, rootTokens, touchIconHtml } from '../scripts/og/card.js';

const share = loadConfig().site.share as ShareConfig;
const pub = (path: string) => new URL(`../public${path}`, import.meta.url);

/** Width and height from a PNG's IHDR chunk, or a JPEG's first SOF marker. */
function imageSize(bytes: Buffer): { width: number; height: number } {
  if (bytes.subarray(1, 4).toString('latin1') === 'PNG') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  for (let i = 2; i < bytes.length - 9;) {
    const marker = bytes[i + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xc3) return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  throw new Error('not a PNG or JPEG');
}

describe('committed preview images', () => {
  it('the preview image has the configured size and stays under the byte limit', () => {
    const bytes = readFileSync(pub(share.image));
    expect(imageSize(bytes)).toEqual({ width: share.imageWidth, height: share.imageHeight });
    expect(statSync(pub(share.image)).size).toBeLessThanOrEqual(share.imageMaxKb * 1024);
  });

  it('the Apple touch icon is a square PNG of the configured size', () => {
    const bytes = readFileSync(pub(share.appleTouchIcon));
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(imageSize(bytes)).toEqual({ width: share.appleTouchIconSize, height: share.appleTouchIconSize });
  });
});

describe('preview card template', () => {
  const site = { url: 'https://example.test', defaultLanguage: 'en', languages: ['en'], share };
  const input = {
    template: '<html lang="{{lang}}"><style>{{tokens}}{{fonts}}</style>{{logo}}{{siteName}} {{host}} <h1>{{title}}</h1><p>{{description}}</p>',
    site,
    catalogues: { en: { meta: { title: 'A & <b>', description: 'Desc', imageAlt: 'Alt' } } },
    tokensCss: ':root { --ink: #000; }',
    logoSvg: '<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="6"/></svg>',
    fonts: [],
  };

  it('fills every slot from config and the default language, escaped', () => {
    const html = cardHtml(input);
    expect(html).toContain('<h1>A &amp; &lt;b&gt;</h1>');
    expect(html).toContain('example.test');
    expect(html).toContain('lang="en"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('{{');
  });

  it('an unknown slot stops the render', () => {
    expect(() => fillSlots('{{nope}}', {}, 'card')).toThrow(/unknown slot \{\{nope\}\}/);
  });

  it('a missing meta text stops the render', () => {
    expect(() => cardHtml({ ...input, catalogues: { en: {} } })).toThrow(/meta\.title/);
  });

  it('reads the colour tokens from the site stylesheet, so the card follows the site', () => {
    const tokens = rootTokens(readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8'));
    expect(tokens).toMatch(/^:root \{/);
    expect(tokens).toContain('--ink:');
    expect(tokens).toContain('--lamp:');
  });

  it('the touch icon drops the rounded corners, since iOS rounds the icon itself', () => {
    const html = touchIconHtml(input.logoSvg, 180);
    expect(html).not.toContain('rx="6"');
    expect(html).toContain('width="180" height="180"');
  });
});
