// Pure helpers for the link preview card (decision 0031): fill scripts/og/card.html from config/jamin.json,
// the default language's meta block, the site's colour tokens and the brand mark. No file or browser access here.
import { escapeHtml, metaText, type SiteConfig } from '../../src/deploy/share-meta.js';

/** One font file, embedded as a data URL so the capture needs no file or network access. */
export interface CardFont {
  family: string;
  woff2: Buffer;
  weight: string;
}

export interface CardInput {
  template: string;
  site: SiteConfig;
  catalogues: Record<string, unknown>;
  tokensCss: string;
  logoSvg: string;
  fonts: readonly CardFont[];
}

export function fontFaces(fonts: readonly CardFont[]): string {
  return fonts
    .map((f) => {
      const src = `url("data:font/woff2;base64,${f.woff2.toString('base64')}") format("woff2")`;
      return `@font-face { font-family: "${f.family}"; src: ${src}; font-weight: ${f.weight}; font-display: block; }`;
    })
    .join('\n');
}

/** The first `:root { ... }` block of the site stylesheet: colours and font stacks, shared with the card. */
export function rootTokens(css: string): string {
  const match = /:root\s*\{[^}]*\}/.exec(css);
  if (!match) throw new Error('preview card: web/styles.css has no :root block');
  return match[0];
}

/** Replaces every `{{slot}}` in `template`; a slot with no value stops the render, named after `what`. */
export function fillSlots(template: string, slots: Record<string, string>, what: string): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = slots[key];
    if (value === undefined) throw new Error(`${what} has an unknown slot {{${key}}}`);
    return value;
  });
}

/** The brand mark for inline use: hidden from screen readers, sized by the template's CSS. */
export function inlineLogo(logoSvg: string): string {
  return logoSvg.replace(/<title>[^<]*<\/title>/, '').replace('<svg ', '<svg aria-hidden="true" ');
}

/** Fills every slot of `scripts/og/card.html`; an unknown slot or a missing meta text stops the render. */
export function cardHtml(input: CardInput): string {
  const share = input.site.share;
  if (!share) throw new Error('preview card: config/jamin.json has no site.share block');
  const lang = input.site.defaultLanguage;
  const text = metaText(input.catalogues[lang], lang);
  const slots: Record<string, string> = {
    lang: escapeHtml(lang),
    fonts: fontFaces(input.fonts),
    tokens: input.tokensCss,
    width: String(share.imageWidth),
    height: String(share.imageHeight),
    logo: inlineLogo(input.logoSvg),
    siteName: escapeHtml(share.siteName),
    host: escapeHtml(new URL(input.site.url).host),
    title: escapeHtml(text.title),
    description: escapeHtml(text.description),
  };
  return fillSlots(input.template, slots, 'preview card: card.html');
}

/** The Apple touch icon: the brand mark without its rounded corners, since iOS rounds the icon itself. */
export function touchIconHtml(logoSvg: string, size: number): string {
  const svg = logoSvg
    .replace(/<title>[^<]*<\/title>/, '')
    .replace(/ rx="[^"]*"/, '')
    .replace('<svg ', `<svg width="${size}" height="${size}" `);
  return `<!doctype html><html><head><style>html,body{margin:0}svg{display:block}</style></head><body>${svg}</body></html>`;
}
