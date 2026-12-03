# 0031: Link preview tags

Date: 2026-12-03. Status: accepted.

## Context

A link to the site shared in a chat app or on social media showed no picture and no title card: the page head had a
fixed English `<title>` and description, and no Open Graph or Twitter card tags. The page body must not change.

## Decision

1. **Values in config and lang files.** `config/jamin.json` `site.share` holds the site name, the preview image path
   and size, its byte ceiling (`imageMaxKb`), the card type, the touch icon path and size, and the Open Graph locale of
   each language. The page address is the existing `site.url`. The text is a new `meta` block (`title`, `description`,
   `imageAlt`) in `lang/en.json` and `lang/ms.json`. The English title and description are the ones the page already
   published.
2. **Injected at build time.** `src/deploy/share-meta.ts` turns config and lang files into head tags (a pure function)
   and a Vite `transformIndexHtml` plugin puts them into `index.html` in `vite dev` and `vite build`. `index.html` no
   longer carries a title or description of its own; the plugin refuses a page that does. Tags use the default
   language (`site.defaultLanguage`); the other languages are named as `og:locale:alternate`. The site is one URL with
   the language chosen in the browser, so there is no per-language page.
3. **Fails loudly.** A missing `site.share`, a non-https or slash-ended `site.url`, an image that is not PNG or JPEG, or
   a `meta` text missing in any language stops the build instead of producing an empty tag. Every value is HTML
   escaped.
4. **No new package.** Vite's own hook is enough for one static set of tags.

Tags: `og:type`, `og:site_name`, `og:url`, `og:title`, `og:description`, `og:image` (absolute, from `site.url`),
`og:image:type`, `og:image:width`, `og:image:height`, `og:image:alt`, `og:locale`, `og:locale:alternate`,
`twitter:card`, `twitter:title`, `twitter:description`, `twitter:image`, `twitter:image:alt`, `link rel=canonical`,
`link rel=apple-touch-icon`.

5. **Preview image drawn from the site, committed.** `scripts/og/card.html` is a template filled by
   `scripts/og/card.ts` from `site.share`, the default language's `meta` text, the `:root` colour tokens of
   `web/styles.css` and the padlock mark of `public/favicon.svg`; `npm run og` (`scripts/og-image.ts`) captures it
   with the Playwright Chromium already in the dev dependencies, using the site's own fonts (Fraunces 600, IBM Plex Sans
   400, IBM Plex Mono 400) embedded from `@fontsource`. It writes `public/og.png` at `imageWidth` x `imageHeight` and
   `public/apple-touch-icon.png` at `appleTouchIconSize` (the mark without rounded corners; iOS rounds it). The script
   refuses an image over `imageMaxKb`. The files are committed, so the site build needs no browser. Run it again after
   changing the preview text, colours or mark. The card is the dark tile of the favicon at full size: title and
   description in paper on ink, the host in lamp, the padlock large on the right. No new package (`satori` and similar
   would add one for a single static image).

## Rollback

Revert the commits; the fixed title and description return to `index.html` and the two images go away.

Tests: `tests/share-meta.test.ts`, `tests/og-image.test.ts` (image sizes and byte ceiling read from the files'
headers, template slots).
