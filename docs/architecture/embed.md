# Embed mode (host pages, ReqManTool)

The editor as the diagram editor of another web page, in place of draw.io: ALM ReqManTool frames it the way it framed
draw.io (`view/src/components/drawio.ts`, `DrawioEditorModal.tsx`). Same app, same file format; `?embed=1` switches the
shell, and a lazy chunk speaks draw.io's embed JSON protocol with the host.

## Opening

`index.html?embed=1&proto=json[&lang=pl][&saveAndExit=1][&noSaveBtn=1][&noExitBtn=1]…`, relative to wherever the
package is served (relative base, any path). Other draw.io parameters (`spin`, `libraries`, `ui`, `stealth`,
`lockdown`, `pwa`, `plugins`, `modified`, …) are accepted and ignored.

- `src/config/embed-mode.ts` `EMBED_MODE` (`?embed=1`). `main.ts` adds the class `rd-embed` to `<html>`; boot
  differences are in [boot.md](boot.md): no start card, no sharing / `#R` links, no AI panel, a `TabManager` without
  autosave and without cache restore (nothing in browser storage: the frame has none).
- `src/styles/embed.css` (under `.rd-embed`) hides the tabs, the save status, Share, the AI panel, the network and
  multi-document menu items (New, Open, Save As, Save As Template, imports, Compare, Share, Print, scenario from
  description), template open / save, palette "from URL" and the scenario editor's server buttons. The editor itself
  (palettes, data, checks, scenarios, Railway Script) stays.
- `lang` (`pl*` -> Polish, else English) translates the embed bar and its dialogs only (`embedTexts`); the rest of
  the app is English.

## Protocol (`src/ui/embed`)

`embed-protocol.ts` is pure (parsing, options, events, texts; unit tested); `embed-session.ts` binds it to the active
tab. Messages are JSON strings; the editor only accepts messages whose `source` is its host (`window.parent`, or
`window.opener` in a window of its own, below), and posts to it with target origin `'*'` (its own origin is opaque).

| Editor -> host | When |
|---|---|
| `{event:'init'}` | session ready (after boot) |
| `{event:'load', xml, title}` | after a `load` action, with the file as loaded |
| `{event:'save', xml, exit}` | Save (`exit:false`, also Ctrl+S / File > Save), Save and close (`exit:true`) |
| `{event:'export', format, data, xml, message}` | after an `export` action; `data` is a PNG data URL, `message` the action |
| `{event:'exit', modified}` | Close (with unsaved changes only after "Close without saving") |

| Host -> editor | Effect |
|---|---|
| `{action:'load', xml \| xmlpng, title?, saveAndExit?, noSaveBtn?, noExitBtn?}` | replaces the document. `xml`: `<mxfile>` or a bare `<mxGraphModel>`; `''` = new empty diagram. `xmlpng`: PNG data URL carrying the file (`src/services/png-mxfile.ts`: tEXt / zTXt / iTXt `mxfile`). Resets "modified". |
| `{action:'export', format:'xmlpng' \| 'png', xml?, scale?, border?, background?}` | renders the page (`renderXmlToPng`, defaults scale 1, border 0, white) and, for xmlpng, writes the file into a tEXt `mxfile` chunk before the first IDAT (`encodeURIComponent`, as draw.io; ReqManTool's reader stops at IDAT). |
| `{action:'status', message?, modified?}` | shows `message` for 4 s; `modified:false` marks the last sent file as saved |

Everything else (`configure`, `merge`, `dialog`, `prompt`, `template`, `draft`, other export formats, `autosave`) is
ignored. The bar (`.rd-embed-bar` in the top bar: status, Save / Save and close / Close as commands `embedSave`,
`embedSaveAndExit`, `embedExit`) shows "unsaved changes" by comparing the project XML with the last loaded / confirmed
one; Close with changes asks (`askConfirm`, `embed-discard`). Limits: a save above 4 MiB of XML is refused with a
notification; exports are checked against ReqManTool's 2,800,000-character data URL limit in the e2e spec.

Saved files are the app's normal project XML (`<mxfile>` with the draw.io pages and the app's sections): plain draw.io
files round-trip losslessly (unknown shapes, `image=data:image/png,…` styles), guarded by
`src/services/__tests__/drawio-compat.test.ts` like any file.

## Security model

The host frames the editor with `sandbox="allow-scripts allow-downloads"` (no `allow-same-origin`): opaque origin, no
cookies or storage (the app's `safe-storage` falls back silently), no access to the host. Hence:

- every file must be sent with `Access-Control-Allow-Origin: *` (module scripts and `import()` are CORS requests from
  origin `null`); ALM OS does this for `drawio/*`.
- The embed build makes no fetch() / XHR at all (`src/core/public-text.ts`): a sandboxed page's fetch carries no
  cookies, so a host behind a login proxy (Cloudflare Access on almos) answers it with a redirect to its login page
  and the palettes failed ("Could not load this palette") while scripts and images loaded. The stencil sets, the
  railway libraries (`public/libraries/*.xml`) and the SUBSET-026 templates are lazy `?raw` chunks of the embed build,
  the PDF fonts `?inline` chunks; PNG data URLs are decoded in place (`src/core/data-url.ts`), never fetched (a CSP
  `connect-src 'self'` blocks data:). Pictures (`<img>`, `public/img`) stay files. The standalone build keeps fetching
  (no MB of text in its chunks).
- No request leaves the package directory: AI, sharing / remote providers, PlantUML servers and template / library
  URLs are hidden. A CSP like ALM OS's `DRAWIO_CSP` works without `'unsafe-eval'` (`embed-package.spec.ts`).

## A window of its own

A host may open the editor with `window.open` instead of a frame (ReqManTool: a modal frame is too small). When
`window.parent === window` and `window.opener` is set (`hostOf` in `embed-session.ts`), the protocol talks to the
opener exactly as to a frame's parent (`'*'`, messages only from that window). The host serves the page with the CSP
`sandbox allow-scripts allow-downloads`, so the origin stays opaque. The window closes itself (`window.close()`)
after `exit`, and after the `export` that follows a Save and close (ReqManTool asks for the picture, then closes);
closed by the user, it posts `exit` (with `modified`) on `pagehide`. Without a parent or opener, posts go to itself.

## Small frames

The host's frame or window may be small (~1100×820 in ALM OS, less): in embed mode the top bar wraps onto a second
row instead of pushing Save / Close out of view (`src/styles/embed.css`; the menus keep their width so their
dropdowns are not clipped), the toolbar scrolls sideways, the side panels scroll, and below 900 px they are hidden
behind their toolbar toggles (narrow-screen mode).

## Development

`npm run dev:embed` (`RD_EMBED_DEV=1`, also set by playwright.config.ts): the dev server lets `?embed=1` documents be
framed by any page (`frame-ancestors *`, no `X-Frame-Options`) and sends `Access-Control-Allow-Origin: *` (vite
`server.cors`). Without it the dev server keeps `frame-ancestors 'none'`.

## Package (`npm run build:embed`)

`vite build --mode embed` (into `dist-embed/build/`; `import.meta.env.MODE === 'embed'` switches the loaders to the
bundle) then `scripts/embed/package.ts`:

- `dist-embed/railway-drawer-embed/`: the embed build without source maps, web-host files (`_headers`, `_redirects`,
  `.htaccess`, `.assetsignore`) and the public/ text files it bundles (stencil sets, libraries, templates), plus `embed.json` (name, version, build commit, protocol summary), `LICENSE`, `NOTICE`,
  `THIRD-PARTY-LICENSES.txt` (every production dependency with its licence text, from `npm query .prod`) and
  `licenses/` (draw.io, stencils, ERTMS library, draw.io libraries).
- `dist-embed/railway-drawer-embed-<version>.zip`: the same files at the zip root (deflate), for hosts that serve the
  editor from a zip (ReqManTool's `drawio.zip`).

`embed.json` `build` is `git describe --dirty` (`<commit>-dirty` when packed from uncommitted changes). A host pins
the released zip by its sha256 (ReqManTool `view/bundled-licences.json`) and a rebuild differs (`builtAt`), so the
script refuses to replace an existing zip of the same version: bump `package.json` `version` for a new release
(`--force`, i.e. `npm run build:embed -- --force`, only for a local throwaway build). `dist-embed/` is not committed.
The standalone editor's chunk budget is unchanged: the embed code is its own chunk, loaded only with `?embed=1`, and
the bundled texts exist only in the embed build.

## Tests

- Unit: `src/ui/embed/__tests__/embed-protocol.test.ts`, `embed-session.test.ts`, `src/services/__tests__/png-mxfile.test.ts`.
- E2E: `tests/e2e/embed.spec.ts` (dev server) and `tests/e2e/embed-package.spec.ts` (built package, ALM OS headers);
  see [e2e.md](e2e.md).
