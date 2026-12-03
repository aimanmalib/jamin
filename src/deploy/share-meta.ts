import type { Plugin } from 'vite';
import type { JaminConfig, ShareConfig } from '../config.js';

/** `config/jamin.json` `site`: every value of the link preview lives there or in the lang files, none in this file. */
export type SiteConfig = JaminConfig['site'];

export interface HeadTag {
  tag: 'title' | 'meta' | 'link';
  attrs: Record<string, string>;
  text?: string;
}

const META_KEYS = ['title', 'description', 'imageAlt'] as const;
type MetaText = Record<(typeof META_KEYS)[number], string>;

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Reads `meta.title`, `meta.description` and `meta.imageAlt` from one lang file; a missing one stops the build. */
export function metaText(messages: unknown, lang: string): MetaText {
  const meta = (messages as { meta?: Record<string, unknown> } | undefined)?.meta ?? {};
  const out = {} as MetaText;
  for (const key of META_KEYS) {
    const value = meta[key];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`share preview: lang/${lang}.json has no meta.${key}`);
    }
    out[key] = value;
  }
  return out;
}

function shareConfig(site: SiteConfig): ShareConfig {
  const share = site.share;
  if (!share) throw new Error('share preview: config/jamin.json has no site.share block');
  if (!/^https:\/\/[^/]+/.test(site.url) || site.url.endsWith('/')) {
    throw new Error('share preview: site.url must be an https address without a trailing slash');
  }
  for (const key of ['image', 'appleTouchIcon'] as const) {
    if (!share[key].startsWith('/')) throw new Error(`share preview: site.share.${key} must start with /`);
  }
  return share;
}

/** Every head tag of the link preview, in the default language. Pure: config and lang files in, tags out. */
export function shareTags(site: SiteConfig, catalogues: Record<string, unknown>): HeadTag[] {
  const share = shareConfig(site);
  const lang = site.defaultLanguage;
  // Every language must carry the meta block, so a missing translation stops the build rather than the preview.
  for (const other of Object.keys(catalogues)) metaText(catalogues[other], other);
  const text = metaText(catalogues[lang], lang);
  const pageUrl = `${site.url}/`;
  const imageUrl = `${site.url}${share.image}`;
  const ext = share.image.split('.').pop()?.toLowerCase() ?? '';
  const imageType = IMAGE_TYPES[ext];
  if (!imageType) throw new Error(`share preview: site.share.image must be a PNG or JPEG, not .${ext}`);
  const ogLocale = (code: string): string => {
    const tag = share.ogLocales[code];
    if (!tag) throw new Error(`share preview: site.share.ogLocales has no entry for ${code}`);
    return tag;
  };
  const prop = (property: string, content: string): HeadTag => ({ tag: 'meta', attrs: { property, content } });
  const name = (n: string, content: string): HeadTag => ({ tag: 'meta', attrs: { name: n, content } });
  const icon = `${share.appleTouchIconSize}x${share.appleTouchIconSize}`;
  return [
    { tag: 'title', attrs: {}, text: text.title },
    name('description', text.description),
    { tag: 'link', attrs: { rel: 'canonical', href: pageUrl } },
    prop('og:type', 'website'),
    prop('og:site_name', share.siteName),
    prop('og:url', pageUrl),
    prop('og:title', text.title),
    prop('og:description', text.description),
    prop('og:image', imageUrl),
    prop('og:image:type', imageType),
    prop('og:image:width', String(share.imageWidth)),
    prop('og:image:height', String(share.imageHeight)),
    prop('og:image:alt', text.imageAlt),
    prop('og:locale', ogLocale(lang)),
    ...site.languages.filter((l) => l !== lang).map((l) => prop('og:locale:alternate', ogLocale(l))),
    name('twitter:card', share.twitterCard),
    name('twitter:title', text.title),
    name('twitter:description', text.description),
    name('twitter:image', imageUrl),
    name('twitter:image:alt', text.imageAlt),
    { tag: 'link', attrs: { rel: 'apple-touch-icon', sizes: icon, href: share.appleTouchIcon } },
  ];
}

export function renderTag({ tag, attrs, text }: HeadTag): string {
  const attrText = Object.entries(attrs).map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join('');
  return tag === 'title' ? `<title>${escapeHtml(text ?? '')}</title>` : `<${tag}${attrText} />`;
}

/** Puts the tags before `</head>`. The page source must not carry its own title or description. */
export function applyShareTags(html: string, tags: readonly HeadTag[]): string {
  if (/<title[\s>]|<meta\s+name="description"/i.test(html)) {
    throw new Error('share preview: index.html sets its own title or description; they come from the lang files');
  }
  const at = html.search(/<\/head>/i);
  if (at < 0) throw new Error('share preview: index.html has no </head>');
  const block = tags.map((t) => `    ${renderTag(t)}\n`).join('');
  return `${html.slice(0, at).trimEnd()}\n${block}  ${html.slice(at)}`;
}

/** Vite plugin: the same tags in `vite dev`, `vite build` and the end-to-end build. */
export function shareMetaPlugin(site: SiteConfig, catalogues: Record<string, unknown>): Plugin {
  const tags = shareTags(site, catalogues);
  return {
    name: 'jamin-share-meta',
    transformIndexHtml: { order: 'pre', handler: (html) => applyShareTags(html, tags) },
  };
}
