# Embed mode (host pages, ReqManTool)

The editor as the diagram editor of another web page, in place of draw.io: ALM ReqManTool frames it the way it framed
draw.io (`view/src/components/drawio.ts`, `DrawioEditorModal.tsx`). Same app, same file format; `?embed=1` switches the
shell, and a lazy chunk speaks draw.io's embed JSON protocol with the host.

## Opening

`index.html?embed=1&proto=json[&lang=pl][&saveAndExit=1][&noSaveBtn=1][&noExitBtn=1]…`, relative to wherever the
package is served (relative base, any path). Other draw.io parameters (`spin`, `libraries`, `ui`, `stealth`,
`lockdown`, `pwa`, `plugins`, `modified`, …) are accepted and ignored.

- `src/config/embed-mode.ts` `EMBED_MODE` (`?embed=1`). `main.ts` adds the class `rd-embed` to `<html>`; boot
  differences are in [boot.md](boot.md): no start card, no sharing / `#R` links, no AI panel at boot (only when the host
  offers AI through itself, below), a `TabManager` without autosave and without cache restore (nothing in browser
  storage: the frame has none).
- `src/styles/embed.css` (under `.rd-embed`) hides the tabs, the save status, Share, the AI panel (unless `rd-embed-ai`), the network and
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
| `{event:'ai-request', id, request}` | a model request of the AI chat (only after `ai-config` with `available:true`; below) |
| `{event:'ai-cancel', id}` | Stop (or the editor's 330 s timeout) for a request in flight |

| Host -> editor | Effect |
|---|---|
| `{action:'load', xml \| xmlpng, title?, saveAndExit?, noSaveBtn?, noExitBtn?}` | replaces the document. `xml`: `<mxfile>` or a bare `<mxGraphModel>`; `''` = new empty diagram. `xmlpng`: PNG data URL carrying the file (`src/services/png-mxfile.ts`: tEXt / zTXt / iTXt `mxfile`). Resets "modified". |
| `{action:'export', format:'xmlpng' \| 'png', xml?, scale?, border?, background?}` | renders the page (`renderXmlToPng`, defaults scale 1, border 0, white) and, for xmlpng, writes the file into a tEXt `mxfile` chunk before the first IDAT (`encodeURIComponent`, as draw.io; ReqManTool's reader stops at IDAT). |
| `{action:'status', message?, modified?}` | shows `message` for 4 s; `modified:false` marks the last sent file as saved |
| `{action:'ai-config', available, provider?, model?, maxTokens?, label?}` | `available:true`: AI through the host (below); `false` (or never sent): no AI |
| `{action:'ai-response', id, ok:true, result}` / `{action:'ai-response', id, ok:false, error}` | the answer to one `ai-request` |

Everything else (`configure`, `merge`, `dialog`, `prompt`, `template`, `draft`, other export formats, `autosave`) is
ignored. The bar (`.rd-embed-bar` in the top bar: status, Save / Save and close / Close as commands `embedSave`,
`embedSaveAndExit`, `embedExit`) shows "unsaved changes" by comparing the project XML with the last loaded / confirmed
one; Close with changes asks (`askConfirm`, `embed-discard`). Limits: a save above 4 MiB of XML is refused with a
notification; exports are checked against ReqManTool's 2,800,000-character data URL limit in the e2e spec.

Saved files are the app's normal project XML (`<mxfile>` with the draw.io pages and the app's sections): plain draw.io
files round-trip losslessly (unknown shapes, `image=data:image/png,…` styles), guarded by
`src/services/__tests__/drawio-compat.test.ts` like any file.

## AI through the host (ALM OS)

Not part of draw.io's protocol: an addition of this editor, used by ALM OS ≥ 0.12.0-beta.29 (its admin holds ONE
provider key on the server; roles decide who may use it). Nothing changes for a host that never sends `ai-config`.

- `{action:'ai-config', available:true, provider, model, maxTokens, label}` (`label` e.g. `ALM OS`): `embed-session.ts`
  publishes a channel (`src/ai/host-ai.ts` `setHostAiChannel`), adds `rd-embed-ai` to `<html>` (the AI view shows,
  `embed.css`) and installs the AI panel once (`installAi`, lazy as in the standalone app). A later `ai-config` replaces
  provider / model / cap; `available:false` withdraws it (requests in flight fail, the view hides, Properties is shown).
- The panel (`ai-panel.ts` host mode, default in embed mode): no Connect AI API (no key fields), no Connect via MCP /
  pairing; settings in memory only; the note "AI through <label>: <provider> <model>; your administrator's key; requests
  are recorded" and Confirm each change. The chat's provider is the `host` family (`src/ai/chat/providers/host.ts`,
  `HOST_PROVIDER`, never offered in the standalone app).
- One request per model step: `{event:'ai-request', id:'ai-<n>', request:{system, tools:[{name, description,
  input_schema}], messages:[{role:'user', text} | {role:'assistant', text, tool_calls:[{id, name, input}]} |
  {role:'tool', results:[{call_id, ok, content, image?:{media_type, data}}]}], max_tokens?}}`. Provider-native extras
  (thinking, signatures, effort) are dropped. `max_tokens` = the smaller of the user's setting and `maxTokens`; left out
  when neither is set. Images (base64): only from the last 2 tool messages, png / jpeg / gif / webp, at most 2 MiB decoded
  each; others are left out and the tool result text says so. More than 400 messages: nothing is sent, the user is told to
  start a New conversation. Today a request carries a ~17 KB system prompt and 57 tools (~95 KB).
- The answer, one message, not streamed: `{action:'ai-response', id, ok:true, result:{text, tool_calls:[{id, name,
  input}], stop:'end'|'tool_use'|'max_tokens'|'refusal', usage:{input_tokens, output_tokens}, model}}` or `{…, ok:false,
  error:{kind:'forbidden'|'rate_limit'|'bad_request'|'not_configured'|'server'|'network', message, retryAfter?}}`
  (`retryAfter` in seconds). Unknown ids and late answers are ignored; an unknown `stop` counts as `end`, an unknown
  error kind as `server`, a malformed result as a server error. The host's message is shown as text.
- Stop posts `{event:'ai-cancel', id}`; the editor waits at most 330 s (`HOST_AI_TIMEOUT_MS`), then cancels and says the
  host did not answer. One request in flight per editor.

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
- No request leaves the package directory: sharing / remote providers, PlantUML servers and template / library
  URLs are hidden. AI only through the host by postMessage (`ai-request` / `ai-response` above): the editor makes no
  request to any AI provider, holds no key and stores nothing (`embed-package.spec.ts` checks a whole AI turn makes no
  network request). A CSP like ALM OS's `DRAWIO_CSP` works without `'unsafe-eval'` (`embed-package.spec.ts`).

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

- Unit: `src/ui/embed/__tests__/embed-protocol.test.ts`, `embed-session.test.ts`, `src/services/__tests__/png-mxfile.test.ts`,
  `src/ai/__tests__/host-ai.test.ts` (requests, cancel, timeout, request shape, images, errors, a chat turn through the
  host), `ai-panel-ui.test.ts` (host mode).
- E2E: `tests/e2e/embed.spec.ts` (dev server) and `tests/e2e/embed-package.spec.ts` (built package, ALM OS headers);
  see [e2e.md](e2e.md).
