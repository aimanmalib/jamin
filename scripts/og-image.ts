// Draws the link preview image and the Apple touch icon into public/ with headless Chromium (decision 0031).
// Run by hand after changing the preview text, colours or brand mark: `npm run og`.
// The output files are committed, so building the site never needs a browser.
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import en from '../lang/en.json' with { type: 'json' };
import ms from '../lang/ms.json' with { type: 'json' };
import { loadConfig } from '../src/config.js';
import { cardHtml, rootTokens, touchIconHtml, type CardFont } from './og/card.js';

const repo = (path: string) => new URL(`../${path}`, import.meta.url);
const site = loadConfig().site;
const share = site.share;
if (!share) throw new Error('preview card: config/jamin.json has no site.share block');

const font = (pkg: string, file: string, family: string, weight: string): CardFont => ({
  family, weight, woff2: readFileSync(repo(`node_modules/@fontsource/${pkg}/files/${file}`)),
});
// The same families and weights the site loads in web/main.tsx.
const fonts = [
  font('fraunces', 'fraunces-latin-600-normal.woff2', 'Fraunces', '600'),
  font('ibm-plex-sans', 'ibm-plex-sans-latin-400-normal.woff2', 'IBM Plex Sans', '400'),
  font('ibm-plex-mono', 'ibm-plex-mono-latin-400-normal.woff2', 'IBM Plex Mono', '400'),
];
const logo = readFileSync(repo('public/favicon.svg'), 'utf8');
const html = cardHtml({
  template: readFileSync(repo('scripts/og/card.html'), 'utf8'),
  site,
  catalogues: { en, ms },
  tokensCss: rootTokens(readFileSync(repo('web/styles.css'), 'utf8')),
  logoSvg: logo,
  fonts,
});

const browser = await chromium.launch();
try {
  const capture = async (content: string, width: number, height: number, out: string): Promise<number> => {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.setContent(content, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const type = out.endsWith('.png') ? 'png' : 'jpeg';
    const image = await page.screenshot({ type, ...(type === 'jpeg' ? { quality: 85 } : {}) });
    await page.close();
    writeFileSync(repo(`public${out}`), image);
    return statSync(repo(`public${out}`)).size;
  };
  const bytes = await capture(html, share.imageWidth, share.imageHeight, share.image);
  if (bytes > share.imageMaxKb * 1024) {
    throw new Error(`preview image is ${Math.ceil(bytes / 1024)} KB, over site.share.imageMaxKb ${share.imageMaxKb}`);
  }
  const size = share.appleTouchIconSize;
  await capture(touchIconHtml(logo, size), size, size, share.appleTouchIcon);
  console.log(`wrote public${share.image} (${Math.ceil(bytes / 1024)} KB) and public${share.appleTouchIcon}`);
} finally {
  await browser.close();
}
