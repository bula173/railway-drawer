/**
 * @file setup-ui.ts
 * @brief The AI panel's "Connect via MCP to local app" group (lazy: loaded when the group is first
 *        opened). OS (detected), client (Claude Desktop / Claude Code / both) and mode (remote pairing
 *        code of this tab, or the local MCP server of a repository clone) -> a script (generate.ts) in
 *        a read-only box with Copy and Download (Blob, no inline script), the secret / expiry warning,
 *        and "Test connection" for `<origin>/mcp`. The panel's pairing controls (status / expiry,
 *        New code, Disconnect) and local-server controls are placed here per mode; there is no manual
 *        setup UI (raw token, URL, JSON): the script is the one way in.
 */
import './setup-script.css';
import type { LocalBridgeSettings, RemotePairing } from '../bridge/pairing';
import { formatPairingToken } from '../bridge/protocol';
import { detectOs, probeMcpEndpoint } from './detect';
import type { NavigatorLike } from './detect';
import { SetupInputError, generateSetupScript } from './generate';
import type { SetupClient, SetupMode, SetupOs, SetupScript } from './generate';

export interface SetupScriptHost {
  origin: string;
  /** The tab's remote pairing (null = none yet). */
  remote(): RemotePairing | null;
  local(): LocalBridgeSettings;
  /** Creates the remote pairing in the panel (then the panel calls refresh()). */
  createPairing(): void;
  /** The panel's remote pairing controls (status / expiry, New code, Disconnect): shown in remote mode. */
  remoteControls?: HTMLElement;
  /** The panel's local server controls (Connect / Disconnect / status): shown in local mode. */
  localControls?: HTMLElement;
  notify?: { success(message: string): void; error(message: string): void };
  fetchImpl?: typeof fetch;
  nav?: NavigatorLike;
}

export interface SetupScriptBlock {
  /** Re-renders after the pairing / local settings changed. */
  refresh(): void;
}

const OS_LABELS: Record<SetupOs, string> = { windows: 'Windows (PowerShell)', macos: 'macOS', linux: 'Linux' };
const CLIENT_LABELS: Record<SetupClient, string> = { both: 'Claude Desktop + Claude Code', desktop: 'Claude Desktop', code: 'Claude Code' };
const MODE_LABELS: Record<SetupMode, string> = { remote: 'Remote: this site (pairing code)', local: 'Local MCP server (repository clone)' };
const PATH_PLACEHOLDER: Record<SetupOs, string> = {
  windows: 'C:\\src\\railway-drawer\\tools\\mcp-local\\dist\\railway-drawer-mcp.mjs',
  macos: '/Users/you/src/railway-drawer/tools/mcp-local/dist/railway-drawer-mcp.mjs',
  linux: '/home/you/src/railway-drawer/tools/mcp-local/dist/railway-drawer-mcp.mjs',
};

let counter = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, testId: string, onClick: () => void, extra = ''): HTMLButtonElement {
  const b = el('button', `rd-btn rd-ai-btn ${extra}`.trim(), label);
  b.type = 'button';
  b.dataset.testid = testId;
  b.addEventListener('click', onClick);
  return b;
}

function select<T extends string>(label: string, testId: string, values: Record<T, string>, value: T, onChange: (v: T) => void): { wrap: HTMLElement; field: HTMLSelectElement } {
  const wrap = el('div', 'rd-ai-field');
  const id = `rd-ai-setup-${++counter}`;
  const l = el('label', 'rd-field-label', label);
  l.htmlFor = id;
  const field = el('select', 'rd-input');
  field.id = id;
  field.dataset.testid = testId;
  for (const [v, text] of Object.entries(values) as [T, string][]) {
    const o = el('option', undefined, text);
    o.value = v;
    field.append(o);
  }
  field.value = value;
  field.addEventListener('change', () => onChange(field.value as T));
  wrap.append(l, field);
  return { wrap, field };
}

/** Saves `text` as a file through a Blob URL (no data: URL, no inline script: CSP-safe). */
function downloadText(text: string, fileName: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function mountSetupScript(container: HTMLElement, host: SetupScriptHost): SetupScriptBlock {
  const detected = detectOs(host.nav ?? (navigator as NavigatorLike));
  let os: SetupOs = detected;
  let client: SetupClient = 'both';
  let mode: SetupMode = 'remote';
  let serverPath = '';
  let skill = true;
  let current: SetupScript | null = null;

  const root = el('div', 'rd-ai-setup-body');
  root.dataset.testid = 'ai-setup-body';
  const intro = el(
    'p',
    'rd-ai-note',
    'A script for your computer that registers Railway Drawer as an MCP server in Claude Code (claude mcp add, user scope) and / or Claude Desktop (claude_desktop_config.json, merged with a backup). Safe to run again.'
  );

  const grid = el('div', 'rd-ai-setup-grid');
  const osSel = select('Operating system', 'ai-setup-os', OS_LABELS, os, (v) => {
    os = v;
    pathInput.placeholder = PATH_PLACEHOLDER[os];
    render();
  });
  const osNote = el('span', 'rd-ai-setup-detected', `detected: ${OS_LABELS[detected]}`);
  osSel.wrap.append(osNote);
  const clientSel = select('Client', 'ai-setup-client', CLIENT_LABELS, client, (v) => {
    client = v;
    render();
  });
  const modeSel = select('Connection', 'ai-setup-mode', MODE_LABELS, mode, (v) => {
    mode = v;
    render();
  });
  grid.append(osSel.wrap, clientSel.wrap, modeSel.wrap);

  // Claude Code: also install the railway-drawer skill (guided workflows, offline copy of the MCP prompts)
  const skillRow = el('label', 'rd-ai-setup-skill');
  const skillBox = el('input');
  skillBox.type = 'checkbox';
  skillBox.checked = skill;
  skillBox.dataset.testid = 'ai-setup-skill';
  skillBox.addEventListener('change', () => {
    skill = skillBox.checked;
    render();
  });
  skillRow.append(skillBox, document.createTextNode(' Also install the Claude Code skill "railway-drawer" (~/.claude/skills: drawing workflows and references)'));

  // local mode: the server path of the user's repository clone
  const localBox = el('div', 'rd-ai-field');
  const pathId = `rd-ai-setup-${++counter}`;
  const pathLabel = el('label', 'rd-field-label', 'Path to railway-drawer-mcp.mjs (tools/mcp-local/dist in your clone)');
  pathLabel.htmlFor = pathId;
  const pathInput = el('input', 'rd-input');
  pathInput.id = pathId;
  pathInput.type = 'text';
  pathInput.spellcheck = false;
  pathInput.autocomplete = 'off';
  pathInput.placeholder = PATH_PLACEHOLDER[os];
  pathInput.dataset.testid = 'ai-setup-path';
  pathInput.addEventListener('input', () => {
    serverPath = pathInput.value;
    render();
  });
  const localNote = el(
    'p',
    'rd-ai-note',
    'The local MCP server is not published as a package: it needs a clone of the Railway Drawer repository, Node.js 24 and "npm ci && npm run build:mcp-local" (docs/AI.md). After your MCP client has started it, press "Connect local server" below.'
  );
  localBox.append(pathLabel, pathInput, localNote);

  const needPairing = el('div', 'rd-ai-setup-need');
  needPairing.append(
    el('p', 'rd-ai-note', 'The script carries this tab\'s pairing code: create one first.'),
    button('Create pairing code', 'ai-setup-pair', () => host.createPairing(), 'rd-btn-solid rd-btn-primary')
  );

  const warning = el('p', 'rd-ai-setup-warning');
  warning.dataset.testid = 'ai-setup-warning';
  warning.setAttribute('role', 'note');
  const error = el('p', 'rd-ai-setup-error');
  error.dataset.testid = 'ai-setup-error';
  error.setAttribute('role', 'alert');

  const codeId = `rd-ai-setup-${++counter}`;
  const codeLabel = el('label', 'rd-field-label', 'Script');
  codeLabel.htmlFor = codeId;
  const code = el('textarea', 'rd-input rd-ai-readonly rd-ai-setup-code');
  code.id = codeId;
  code.readOnly = true;
  code.rows = 12;
  code.wrap = 'off';
  code.spellcheck = false;
  code.dataset.testid = 'ai-setup-script';
  const copy = button('Copy', 'ai-setup-copy', () => {
    if (!current) return;
    const text = current.content;
    void (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'))).then(
      () => host.notify?.success('Setup script copied'),
      () => {
        code.focus();
        code.select();
        host.notify?.error('Copy failed: the script is selected, press Ctrl+C / Cmd+C.');
      }
    );
  });
  const download = button('Download', 'ai-setup-download', () => {
    if (current) downloadText(current.content, current.fileName, current.mime);
  });
  const fileName = el('span', 'rd-ai-setup-file');
  fileName.dataset.testid = 'ai-setup-file';
  const actions = el('div', 'rd-ai-row');
  actions.append(copy, download, fileName);
  const runHint = el('p', 'rd-ai-note');
  runHint.dataset.testid = 'ai-setup-run';
  const desktopAlt = el(
    'p',
    'rd-ai-note',
    'Claude Desktop runs the remote server through "npx -y mcp-remote", so it needs Node.js (nodejs.org). Claude Desktop has no official Linux build; on Linux the script writes ~/.config/Claude/ as the community builds read it.'
  );
  const scriptBox = el('div', 'rd-ai-setup-script');
  scriptBox.append(codeLabel, code, actions, runHint);

  // Test connection (remote): is /mcp reachable for MCP clients, or behind the Cloudflare Access login?
  const testBtn = button('Test connection', 'ai-setup-test', () => {
    testResult.dataset.status = 'pending';
    testResult.textContent = 'Testing…';
    testBtn.disabled = true;
    void probeMcpEndpoint(host.origin, host.fetchImpl ?? fetch.bind(globalThis))
      .then((r) => {
        testResult.dataset.status = r.status;
        testResult.textContent = r.message;
      })
      .finally(() => {
        testBtn.disabled = false;
      });
  });
  const testResult = el('p', 'rd-ai-setup-result');
  testResult.dataset.testid = 'ai-setup-test-result';
  testResult.setAttribute('aria-live', 'polite');
  const testRow = el('div', 'rd-ai-setup-test');
  const testHead = el('div', 'rd-ai-row');
  testHead.append(testBtn);
  testRow.append(testHead, testResult);

  const remoteSlot = el('div', 'rd-ai-setup-controls');
  if (host.remoteControls) remoteSlot.append(host.remoteControls);
  const localSlot = el('div', 'rd-ai-setup-controls');
  if (host.localControls) localSlot.append(host.localControls);
  root.append(intro, grid, skillRow, remoteSlot, localBox, needPairing, error, warning, scriptBox, desktopAlt, testRow, localSlot);
  container.replaceChildren(root);

  function render(): void {
    const remote = host.remote();
    localBox.hidden = mode !== 'local';
    localSlot.hidden = mode !== 'local';
    remoteSlot.hidden = mode !== 'remote' || !remote;
    testRow.hidden = mode !== 'remote';
    desktopAlt.hidden = mode !== 'remote' || client === 'code';
    skillRow.hidden = client === 'desktop';
    needPairing.hidden = !(mode === 'remote' && !remote);
    current = null;
    error.textContent = '';
    error.hidden = true;
    if (mode === 'remote' && !remote) {
      warning.hidden = true;
      scriptBox.hidden = true;
      return;
    }
    try {
      const local = host.local();
      current =
        mode === 'remote' && remote
          ? generateSetupScript({ os, client, mode, origin: host.origin, token: formatPairingToken(remote.token), expiresAt: remote.expiresAt, skill })
          : generateSetupScript({ os, client, mode, origin: host.origin, token: formatPairingToken(local.token), port: local.port, serverPath, skill });
    } catch (e) {
      if (!(e instanceof SetupInputError)) throw e;
      // an empty path is the normal start of local mode: a hint, not an alarm
      error.textContent = e.message;
      error.hidden = false;
      warning.hidden = true;
      scriptBox.hidden = true;
      return;
    }
    warning.hidden = false;
    warning.textContent =
      mode === 'remote' && remote
        ? `The script contains your pairing code, a secret: whoever has it can draw in your paired tab. Don't share or commit it; delete it after running. It expires ${new Date(remote.expiresAt).toLocaleString()} (or with New code / Disconnect): then generate the script again.`
        : 'The script contains the local bridge token of this browser, a secret: don\'t share or commit it. It stays valid until "New local token".';
    scriptBox.hidden = false;
    code.value = current.content;
    fileName.textContent = current.fileName;
    runHint.textContent = `Run: ${current.runHint}${os === 'macos' ? ' (or chmod +x it and double-click)' : ''}`;
  }

  render();
  return { refresh: render };
}
