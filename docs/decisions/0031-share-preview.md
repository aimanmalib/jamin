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

The preview image and the touch icon are the next step and are recorded here when they land.

## Rollback

Revert the commit; the fixed title and description return to `index.html`.

Tests: `tests/share-meta.test.ts`.
