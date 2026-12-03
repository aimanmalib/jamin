// Link preview tags (decision 0031): every value comes from config/jamin.json site.share and the lang files' meta block.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import en from '../lang/en.json' with { type: 'json' };
import ms from '../lang/ms.json' with { type: 'json' };
import { loadConfig, type ShareConfig } from '../src/config.js';
import { applyShareTags, renderTag, shareTags, type SiteConfig } from '../src/deploy/share-meta.js';

const site = loadConfig().site;
const catalogues = { en, ms };
// A frozen fixture, so the escaping and error tests do not depend on the project's own text or address.
const share: ShareConfig = {
  siteName: 'Example', image: '/card.png', imageWidth: 1200, imageHeight: 630, imageMaxKb: 300,
  twitterCard: 'summary_large_image', appleTouchIcon: '/touch.png', appleTouchIconSize: 180,
  ogLocales: { en: 'en_US', ms: 'ms_MY' },
};
const fixture: SiteConfig = { url: 'https://example.test', defaultLanguage: 'en', languages: ['en', 'ms'], share };
const text = { meta: { title: 'A & B <c> "d"', description: 'Desc', imageAlt: 'Alt' } };

const attr = (tags: ReturnType<typeof shareTags>, key: string, value: string) =>
  tags.find((t) => t.attrs[key] === value)?.attrs.content ?? tags.find((t) => t.attrs[key] === value)?.attrs.href;

describe('share preview tags', () => {
  it('builds every tag from the project config and the default language', () => {
    const tags = shareTags(site, catalogues);
    const lang = catalogues[site.defaultLanguage as 'en'];
    for (const p of ['og:type', 'og:site_name', 'og:url', 'og:title', 'og:description', 'og:image', 'og:image:type',
      'og:image:width', 'og:image:height', 'og:image:alt', 'og:locale', 'og:locale:alternate']) {
      expect(attr(tags, 'property', p), p).toBeTruthy();
    }
    for (const n of ['description', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image', 'twitter:image:alt']) {
      expect(attr(tags, 'name', n), n).toBeTruthy();
    }
    expect(attr(tags, 'property', 'og:image')).toBe(`${site.url}${site.share?.image ?? ''}`);
    expect(attr(tags, 'property', 'og:image')).toMatch(/^https:\/\/[^/]+\/.+\.(png|jpe?g)$/);
    expect(attr(tags, 'property', 'og:url')).toBe(`${site.url}/`);
    expect(attr(tags, 'rel', 'canonical')).toBe(`${site.url}/`);
    expect(attr(tags, 'name', 'twitter:card')).toBe(site.share?.twitterCard);
    expect(attr(tags, 'property', 'og:title')).toBe(lang.meta.title);
    expect(attr(tags, 'rel', 'apple-touch-icon')).toBe(site.share?.appleTouchIcon);
    expect(tags.find((t) => t.tag === 'title')?.text).toBe(lang.meta.title);
  });

  it('names the other languages as alternate locales', () => {
    const tags = shareTags(fixture, { en: text, ms: text });
    expect(attr(tags, 'property', 'og:locale')).toBe('en_US');
    expect(attr(tags, 'property', 'og:locale:alternate')).toBe('ms_MY');
  });

  it('escapes & < > and " in every value', () => {
    const html = shareTags(fixture, { en: text }).map(renderTag).join('\n');
    expect(html).toContain('<title>A &amp; B &lt;c&gt; &quot;d&quot;</title>');
    expect(html).toContain('content="A &amp; B &lt;c&gt; &quot;d&quot;"');
    expect(html).not.toContain('<c>');
  });

  it('stops when a meta text is missing in any language', () => {
    expect(() => shareTags(fixture, { en: text, ms: { meta: { title: 'x', description: 'y' } } })).toThrow(/ms\.json.*meta\.imageAlt/);
    expect(() => shareTags(fixture, { en: { meta: { title: '', description: 'y', imageAlt: 'z' } } })).toThrow(/meta\.title/);
  });

  it('stops when site.share is missing or the address is not absolute https', () => {
    const noShare: SiteConfig = { url: fixture.url, defaultLanguage: 'en', languages: ['en'] };
    expect(() => shareTags(noShare, { en: text })).toThrow(/site\.share/);
    expect(() => shareTags({ ...fixture, url: 'http://example.test' }, { en: text })).toThrow(/https/);
    expect(() => shareTags({ ...fixture, url: 'https://example.test/' }, { en: text })).toThrow(/https/);
    expect(() => shareTags({ ...fixture, share: { ...share, image: '/card.gif' } }, { en: text })).toThrow(/PNG or JPEG/);
  });

  it('puts the tags in the head and refuses a page that sets its own title', () => {
    const tags = shareTags(fixture, { en: text });
    const out = applyShareTags('<html><head><meta charset="utf-8" /></head><body></body></html>', tags);
    expect(out.indexOf('og:image')).toBeLessThan(out.indexOf('</head>'));
    expect(() => applyShareTags('<head><title>x</title></head>', tags)).toThrow(/own title/);
  });

  it('keeps the page source free of a fixed title, description and preview tags', () => {
    const page = readFileSync('index.html', 'utf8');
    expect(page).not.toMatch(/<title|name="description"|property="og:|name="twitter:/);
  });

  it('gives the built page the default language title when a build exists', () => {
    // An older build without preview tags (before decision 0031) is not this build; the gate builds first.
    const built = existsSync('dist/index.html') ? readFileSync('dist/index.html', 'utf8') : '';
    if (!built.includes('property="og:title"')) return;
    const title = catalogues[site.defaultLanguage as 'en'].meta.title.replace(/&/g, '&amp;');
    expect(built).toContain(`<title>${title}</title>`);
  });
});
