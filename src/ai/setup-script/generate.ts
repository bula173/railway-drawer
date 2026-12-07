/**
 * @file generate.ts
 * @brief Setup scripts that connect Claude Desktop and / or Claude Code to Railway Drawer over MCP,
 *        per operating system: PowerShell on Windows (.ps1), POSIX sh on macOS (.command) and Linux
 *        (.sh). Pure (no DOM, no runtime APIs): the AI panel's "Setup script" block (setup-ui.ts,
 *        lazy) renders the result.
 *
 * What a script does (idempotent, prints every change):
 *   - Claude Code: `claude mcp remove <name> -s user` (errors ignored), then `claude mcp add` in user
 *     scope (remote: `--transport http <url> --header "Authorization: Bearer <code>"`; local: stdio
 *     `node <server.mjs>` with the token / port as `--env`). A clear message when `claude` is missing.
 *   - Claude Code skill (optional, `skill`): writes the "railway-drawer" skill (SKILL.md + workflow
 *     and reference files, skills/claude-skill.ts) to ${CLAUDE_CONFIG_DIR:-~/.claude}/skills/
 *     railway-drawer/; unchanged files are not written, a changed file is backed up first
 *     (<file>.bak-<timestamp>). The texts are constants of this app, written through quoted
 *     here-documents (sh) / literal here-strings (PowerShell), so nothing in them is expanded.
 *   - Claude Desktop: merges ONE entry into claude_desktop_config.json at the OS path (timestamped
 *     backup first, file created when missing, other servers kept, unchanged entry = no write). The
 *     config file only takes stdio commands, so the remote server goes through `npx -y mcp-remote
 *     <url> --header Authorization:${RAILWAY_DRAWER_AUTH}` (the code in `env`, not in the URL). The
 *     JSON is merged by a real JSON parser: PowerShell ConvertFrom-Json / ConvertTo-Json -Depth 20 on
 *     Windows, node on macOS / Linux (both Desktop entries run on node - npx or the local server - so
 *     node is a prerequisite anyway and a python3 fallback could never run). Never sed.
 *
 * Injection safety: every interpolated value is validated first (origin = http(s) origin of plain
 * host characters, pairing token = `rdp1.<base64url>.<base64url>`, port = integer, server path =
 * absolute path of a small ASCII set) and then quoted for the target shell (sh single quotes,
 * PowerShell single quotes); the merge programs are constants that read their inputs from the
 * environment, so no value is ever parsed as code.
 */
import { formatPairingToken, parsePairingToken } from '../bridge/protocol';
import { CLAUDE_SKILL_NAME, claudeSkillFiles } from '../skills/claude-skill';
import type { SkillFile } from '../skills/claude-skill';

export type SetupOs = 'windows' | 'macos' | 'linux';
export type SetupClient = 'desktop' | 'code' | 'both';
export type SetupMode = 'remote' | 'local';

export const SETUP_OSES: readonly SetupOs[] = ['windows', 'macos', 'linux'];
export const SETUP_CLIENTS: readonly SetupClient[] = ['both', 'desktop', 'code'];
export const SETUP_MODES: readonly SetupMode[] = ['remote', 'local'];

export const REMOTE_SERVER_NAME = 'railway-drawer';
export const LOCAL_SERVER_NAME = 'railway-drawer-local';
/** Environment variable of the Claude Desktop entry that holds `Bearer <code>` for mcp-remote. */
export const AUTH_ENV = 'RAILWAY_DRAWER_AUTH';
export const SETUP_FILE_BASE = 'railway-drawer-mcp-setup';
/** Page origins the local MCP server accepts by default (tools/mcp-local DEFAULT_ORIGINS). */
export const LOCAL_DEFAULT_ORIGINS: readonly string[] = [
  'https://railwaydrawer.mksystemdesign.org',
  'http://192.168.0.22',
  'http://localhost:*',
  'http://127.0.0.1:*',
  'https://localhost:*',
];

export interface SetupInput {
  os: SetupOs;
  client: SetupClient;
  mode: SetupMode;
  /** Page origin (location.origin): the remote MCP URL is `<origin>/mcp`. */
  origin: string;
  /** Pairing code `rdp1.<session>.<secret>` (remote) or the local bridge token (local). */
  token: string;
  /** Remote: ms epoch when the pairing code expires (the script refuses to run after it). */
  expiresAt?: number;
  /** Local: bridge port. */
  port?: number;
  /** Local: absolute path of tools/mcp-local/dist/railway-drawer-mcp.mjs on the user's machine. */
  serverPath?: string;
  /** Claude Code: also install the Railway Drawer skill (~/.claude/skills/railway-drawer). */
  skill?: boolean;
}

export interface SetupScript {
  fileName: string;
  mime: string;
  content: string;
  /** How to run the downloaded file. */
  runHint: string;
}

/** A value that cannot be put into a script (shown to the user as is). */
export class SetupInputError extends Error {}

// ------------------------------------------------------------------ validation

const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const IPV6 = /^\[[0-9A-Fa-f:.]+\]$/;
/** Characters a server path may contain (ASCII only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI). */
const PATH_CHARS = /^[A-Za-z0-9 _.\-/\\:()+,@]+$/;

/** The page origin, exactly `http(s)://host[:port]` (no credentials, path, query or odd characters). */
export function validateOrigin(origin: string): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new SetupInputError(`Not a web origin: ${JSON.stringify(origin)}`);
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.origin !== origin) {
    throw new SetupInputError(`Not a plain http(s) origin: ${JSON.stringify(origin)}`);
  }
  if (!HOST.test(url.hostname) && !IPV6.test(url.hostname)) throw new SetupInputError(`Unsupported host name: ${JSON.stringify(url.hostname)}`);
  if (url.port && !/^\d{1,5}$/.test(url.port)) throw new SetupInputError(`Unsupported port: ${JSON.stringify(url.port)}`);
  return url.origin;
}

/** The pairing code in its canonical form `rdp1.<22 base64url>.<43 base64url>`. */
export function validateToken(token: string): string {
  const parsed = parsePairingToken(token);
  if (!parsed || formatPairingToken(parsed) !== token) throw new SetupInputError('The pairing code is malformed: create a new one.');
  return token;
}

export function validatePort(port: number | undefined): number {
  if (port === undefined || !Number.isInteger(port) || port < 1024 || port > 65535) throw new SetupInputError(`The local port must be a whole number from 1024 to 65535 (got ${String(port)}).`);
  return port;
}

/** An absolute path to the local server's .mjs (drive letter on Windows, `/` elsewhere). */
export function validateServerPath(path: string | undefined, os: SetupOs): string {
  const p = (path ?? '').trim();
  if (!p) throw new SetupInputError('Enter the path of railway-drawer-mcp.mjs in your clone of the repository.');
  if (p.length > 1024 || !PATH_CHARS.test(p)) {
    throw new SetupInputError('The server path may only contain letters A-Z, digits, spaces and _ . - / \\ : ( ) + , @ (no quotes, $, %, ~, ; or other shell characters).');
  }
  if (!p.toLowerCase().endsWith('.mjs')) throw new SetupInputError('The server path must point to railway-drawer-mcp.mjs (tools/mcp-local/dist).');
  if (os === 'windows' ? !/^[A-Za-z]:[\\/]/.test(p) : !p.startsWith('/')) {
    throw new SetupInputError(os === 'windows' ? 'Use an absolute Windows path, e.g. C:\\src\\railway-drawer\\tools\\mcp-local\\dist\\railway-drawer-mcp.mjs.' : 'Use an absolute path starting with / (not ~).');
  }
  return p;
}

function validateExpiry(expiresAt: number | undefined): number {
  if (expiresAt === undefined || !Number.isFinite(expiresAt) || expiresAt <= 0) throw new SetupInputError('The pairing code has no expiry: create a new one.');
  return Math.floor(expiresAt / 1000);
}

/** Does the local server accept pages from `origin` without RAILWAY_DRAWER_ORIGINS? */
export function localOriginCovered(origin: string): boolean {
  return LOCAL_DEFAULT_ORIGINS.some((pattern) => {
    if (!pattern.endsWith(':*')) return pattern === origin;
    const base = pattern.slice(0, -2);
    return origin === base || (origin.startsWith(`${base}:`) && /^\d+$/.test(origin.slice(base.length + 1)));
  });
}

// ------------------------------------------------------------------ quoting

/** POSIX sh single-quoted string (nothing inside is expanded; `'` becomes `'\''`). */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** PowerShell single-quoted string (nothing expanded; every quote character PowerShell accepts is doubled). */
export function psQuote(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, (c) => c + c)}'`;
}

// ------------------------------------------------------------------ entries

interface Plan {
  os: SetupOs;
  client: SetupClient;
  mode: SetupMode;
  name: string;
  origin: string;
  url: string;
  token: string;
  /** Unix seconds (remote only). */
  expires?: number;
  port?: number;
  serverPath?: string;
  /** Local: extra RAILWAY_DRAWER_ORIGINS value, when the page's origin is not a default. */
  origins?: string;
  skill: boolean;
}

/** The Claude Desktop entry as written (command / PATH are completed at run time on macOS / Linux). */
export function desktopEntry(plan: Pick<Plan, 'mode' | 'url' | 'token' | 'port' | 'serverPath' | 'origins'>): { command: string; args: string[]; env: Record<string, string> } {
  if (plan.mode === 'remote') {
    return { command: 'npx', args: ['-y', 'mcp-remote', plan.url, '--header', `Authorization:\${${AUTH_ENV}}`], env: { [AUTH_ENV]: `Bearer ${plan.token}` } };
  }
  const env: Record<string, string> = { RAILWAY_DRAWER_TOKEN: plan.token, RAILWAY_DRAWER_PORT: String(plan.port) };
  if (plan.origins) env.RAILWAY_DRAWER_ORIGINS = plan.origins;
  return { command: 'node', args: [plan.serverPath ?? ''], env };
}

function plan(input: SetupInput): Plan {
  if (!SETUP_OSES.includes(input.os)) throw new SetupInputError(`Unknown operating system: ${String(input.os)}`);
  if (!SETUP_CLIENTS.includes(input.client)) throw new SetupInputError(`Unknown client: ${String(input.client)}`);
  if (!SETUP_MODES.includes(input.mode)) throw new SetupInputError(`Unknown mode: ${String(input.mode)}`);
  const origin = validateOrigin(input.origin);
  const token = validateToken(input.token);
  if (input.mode === 'remote') {
    return { os: input.os, client: input.client, mode: 'remote', name: REMOTE_SERVER_NAME, origin, url: `${origin}/mcp`, token, expires: validateExpiry(input.expiresAt), skill: input.skill === true };
  }
  return {
    os: input.os,
    client: input.client,
    mode: 'local',
    name: LOCAL_SERVER_NAME,
    origin,
    url: `${origin}/mcp`,
    token,
    port: validatePort(input.port),
    serverPath: validateServerPath(input.serverPath, input.os),
    origins: localOriginCovered(origin) ? undefined : [origin, ...LOCAL_DEFAULT_ORIGINS].join(','),
    skill: input.skill === true,
  };
}

const wantsCode = (p: Plan): boolean => p.client !== 'desktop';
const wantsDesktop = (p: Plan): boolean => p.client !== 'code';
const wantsSkill = (p: Plan): boolean => wantsCode(p) && p.skill;

/** Here-document delimiter of the skill files (sh). */
export const SKILL_EOF = 'RD_SKILL_EOF';
const SKILL_PATH = /^[a-z0-9-]+(?:\/[a-z0-9-]+)*\.md$/i;

/** The skill files, checked so they can go into a quoted here-document / literal here-string. */
export function setupSkillFiles(): SkillFile[] {
  const files = claudeSkillFiles();
  for (const f of files) {
    if (!SKILL_PATH.test(f.path)) throw new SetupInputError(`Invalid skill file path: ${f.path}`);
    for (const line of f.content.split('\n')) {
      if (line === SKILL_EOF || line.startsWith("'@")) throw new SetupInputError(`Skill file ${f.path} contains a line the script cannot quote`);
    }
  }
  return files;
}

function shSkillLines(): string[] {
  const L = [
    '# --- Claude Code skill (railway-drawer) ---',
    `RD_SKILL_DIR="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/${CLAUDE_SKILL_NAME}"`,
    'RD_SKILL_STAMP=$(date +%Y%m%d-%H%M%S)',
    'RD_SKILL_CHANGED=0',
    'RD_SKILL_SAME=0',
    'RD_SKILL_OK=1',
    'rd_skill_file() {',
    '  f="$RD_SKILL_DIR/$1"',
    '  t="$f.tmp-$$"',
    '  if ! mkdir -p "$(dirname "$f")" || ! cat > "$t"; then rm -f "$t"; RD_SKILL_OK=0; return 1; fi',
    '  if [ -f "$f" ] && cmp -s "$t" "$f"; then rm -f "$t"; RD_SKILL_SAME=$((RD_SKILL_SAME + 1)); return 0; fi',
    '  if [ -f "$f" ]; then cp "$f" "$f.bak-$RD_SKILL_STAMP" && say "Claude Code skill: backup of the old file: $f.bak-$RD_SKILL_STAMP"; fi',
    '  if mv "$t" "$f"; then RD_SKILL_CHANGED=$((RD_SKILL_CHANGED + 1)); else rm -f "$t"; RD_SKILL_OK=0; return 1; fi',
    '}',
  ];
  for (const f of setupSkillFiles()) L.push(`rd_skill_file ${shQuote(f.path)} <<'${SKILL_EOF}'`, ...f.content.trimEnd().split('\n'), SKILL_EOF);
  L.push(
    'if [ "$RD_SKILL_OK" -eq 1 ]; then',
    '  if [ "$RD_SKILL_CHANGED" -gt 0 ]; then say "Claude Code skill: $RD_SKILL_CHANGED file(s) written in $RD_SKILL_DIR ($RD_SKILL_SAME unchanged)"; else say "Claude Code skill: up to date in $RD_SKILL_DIR"; fi',
    'else',
    '  warn "Claude Code skill: could not write $RD_SKILL_DIR (see the message above)."',
    '  RD_FAILED=1',
    'fi',
    ''
  );
  return L;
}

/** Writes one skill file in PowerShell: unchanged = no write, changed = backup first. */
export const SKILL_PS = [
  'function Write-RdSkillFile([string]$Rel, [string]$Text) {',
  '  $f = Join-Path $RdSkillDir $Rel',
  '  $d = Split-Path -Parent $f',
  '  if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }',
  '  $Text = ($Text -replace "`r`n", "`n") + "`n"',
  '  if (Test-Path -LiteralPath $f -PathType Leaf) {',
  '    if ([System.IO.File]::ReadAllText($f) -ceq $Text) { $script:RdSkillSame++; return }',
  "    $b = $f + '.bak-' + (Get-Date -Format 'yyyyMMdd-HHmmss')",
  '    Copy-Item -LiteralPath $f -Destination $b -Force',
  '    Write-Host "Claude Code skill: backup of the old file: $b"',
  '  }',
  '  [System.IO.File]::WriteAllText($f, $Text, (New-Object System.Text.UTF8Encoding($false)))',
  '  $script:RdSkillChanged++',
  '}',
].join('\n');

function psSkillLines(): string[] {
  const L = [
    '# --- Claude Code skill (railway-drawer) ---',
    ...SKILL_PS.split('\n'),
    `$RdSkillDir = if ($env:CLAUDE_CONFIG_DIR) { Join-Path $env:CLAUDE_CONFIG_DIR 'skills\\${CLAUDE_SKILL_NAME}' } else { Join-Path $env:USERPROFILE '.claude\\skills\\${CLAUDE_SKILL_NAME}' }`,
    '$RdSkillChanged = 0',
    '$RdSkillSame = 0',
    'try {',
  ];
  for (const f of setupSkillFiles()) L.push(`  Write-RdSkillFile ${psQuote(f.path)} @'`, ...f.content.trimEnd().split('\n'), "'@");
  L.push(
    '  if ($RdSkillChanged -gt 0) { Write-Host "Claude Code skill: $RdSkillChanged file(s) written in $RdSkillDir ($RdSkillSame unchanged)" } else { Write-Host "Claude Code skill: up to date in $RdSkillDir" }',
    '} catch {',
    '  Write-Host "Claude Code skill: could not write $RdSkillDir ($($_.Exception.Message))" -ForegroundColor Yellow',
    '  $RdFailed = $true',
    '}',
    ''
  );
  return L;
}

export function setupFileName(os: SetupOs): string {
  return `${SETUP_FILE_BASE}.${os === 'windows' ? 'ps1' : os === 'macos' ? 'command' : 'sh'}`;
}

export function runHint(os: SetupOs): string {
  const file = setupFileName(os);
  if (os === 'windows') return `powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\\Downloads\\${file}"`;
  return `sh ~/Downloads/${file}`;
}

/** The setup script for `input` (throws SetupInputError for a value that cannot be used). */
export function generateSetupScript(input: SetupInput): SetupScript {
  const p = plan(input);
  const content = p.os === 'windows' ? powershellScript(p) : shScript(p);
  return { fileName: setupFileName(p.os), mime: p.os === 'windows' ? 'text/plain' : 'text/x-shellscript', content, runHint: runHint(p.os) };
}

function clientsLabel(p: Plan): string {
  return p.client === 'both' ? 'Claude Desktop + Claude Code' : p.client === 'desktop' ? 'Claude Desktop' : 'Claude Code';
}

function headerLines(p: Plan, comment: string): string[] {
  const osName = p.os === 'windows' ? 'Windows' : p.os === 'macos' ? 'macOS' : 'Linux';
  const lines = [
    `Railway Drawer: connect ${clientsLabel(p)} over MCP (${osName}, ${p.mode === 'remote' ? 'remote server' : 'local MCP server'}).`,
    `Generated by the Railway Drawer AI panel for ${p.origin}`,
    p.mode === 'remote'
      ? 'SECRET: this file contains your pairing code. Do not share or commit it; delete it after use.'
      : 'SECRET: this file contains the local bridge token of your browser. Do not share or commit it.',
    p.mode === 'remote'
      ? `The pairing code expires ${new Date((p.expires ?? 0) * 1000).toISOString()} (or with New code / Disconnect): then generate the script again.`
      : 'The token stays valid until "New local token" in the AI panel.',
    `Run: ${runHint(p.os)}`,
    `Safe to run again: it only replaces the "${p.name}" MCP server entry${wantsSkill(p) ? ' and the railway-drawer skill files (a changed file is backed up first)' : ''}.`,
  ];
  return lines.map((l) => `${comment} ${l}`);
}

// ------------------------------------------------------------------ POSIX sh (macOS / Linux)

/** JSON merge for macOS / Linux, run as `node -` (inputs from the environment; exit 0 changed, 10 unchanged, 2 error). */
export const MERGE_JS = `const fs = require('fs');
const path = require('path');
const out = (s) => process.stdout.write(s + '\\n');
const fail = (s) => { process.stderr.write(s + '\\n'); process.exit(2); };
const file = process.env.RD_CONFIG;
const name = process.env.RD_SERVER;
const entry = JSON.parse(process.env.RD_ENTRY);
if (process.env.RD_COMMAND) entry.command = process.env.RD_COMMAND;
if (process.env.RD_ENV_PATH) entry.env = Object.assign({}, entry.env, { PATH: process.env.RD_ENV_PATH });
const canon = (v) => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
let cfg = {};
const existed = fs.existsSync(file);
if (existed) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\\uFEFF/, '');
  if (text.trim() !== '') {
    try { cfg = JSON.parse(text); } catch (e) { fail('Claude Desktop: ' + file + ' is not valid JSON (' + e.message + '). Nothing was changed: fix or move the file, then run this script again.'); }
  }
}
if (!isObject(cfg)) fail('Claude Desktop: ' + file + ' does not hold a JSON object. Nothing was changed.');
if (cfg.mcpServers === undefined) cfg.mcpServers = {};
if (!isObject(cfg.mcpServers)) fail('Claude Desktop: "mcpServers" in ' + file + ' is not an object. Nothing was changed.');
const before = cfg.mcpServers[name];
if (before !== undefined && canon(before) === canon(entry)) { out('Claude Desktop: "' + name + '" is already up to date in ' + file); process.exit(10); }
fs.mkdirSync(path.dirname(file), { recursive: true });
if (existed) {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const backup = file + '.bak-' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
  fs.copyFileSync(file, backup);
  out('Claude Desktop: backup of the old config: ' + backup);
}
cfg.mcpServers[name] = entry;
const tmp = file + '.tmp-' + process.pid;
fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\\n', { mode: 0o600 });
fs.renameSync(tmp, file);
out('Claude Desktop: ' + (before === undefined ? 'added' : 'updated') + ' MCP server "' + name + '" in ' + file);
`;

function shScript(p: Plan): string {
  const L: string[] = ['#!/bin/sh', ...headerLines(p, '#'), 'set -u', ''];
  L.push(`RD_NAME=${shQuote(p.name)}`);
  if (p.mode === 'remote') L.push(`RD_URL=${shQuote(p.url)}`);
  L.push(`RD_TOKEN=${shQuote(p.token)}`);
  if (p.mode === 'remote') L.push(`RD_EXPIRES=${p.expires}`);
  else {
    L.push(`RD_PORT=${p.port}`, `RD_SERVER_PATH=${shQuote(p.serverPath ?? '')}`);
    if (p.origins) L.push(`RD_ORIGINS=${shQuote(p.origins)}`);
  }
  if (wantsDesktop(p)) {
    L.push(`RD_ENTRY=${shQuote(JSON.stringify(desktopEntry(p)))}`);
    L.push(
      p.os === 'macos'
        ? 'RD_CONFIG="$HOME/Library/Application Support/Claude/claude_desktop_config.json"'
        : 'RD_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/Claude/claude_desktop_config.json"'
    );
  }
  L.push(
    'RD_FAILED=0',
    'RD_DESKTOP=none',
    '',
    "say() { printf '%s\\n' \"$*\"; }",
    "warn() { printf '%s\\n' \"$*\" >&2; }",
    ''
  );
  if (p.mode === 'remote') {
    L.push(
      'if [ "$(date +%s)" -ge "$RD_EXPIRES" ]; then',
      '  warn "This setup script has expired (its pairing code is no longer valid). In Railway Drawer: AI panel > Connect to AI assistant > Create pairing code, then generate the script again."',
      '  exit 1',
      'fi',
      ''
    );
  } else {
    L.push(
      'RD_NODE=$(command -v node 2>/dev/null || true)',
      'if [ -z "$RD_NODE" ]; then',
      '  warn "Node.js was not found on PATH: the local MCP server needs it (install Node.js 24, https://nodejs.org)."',
      '  exit 1',
      'fi',
      'if [ ! -f "$RD_SERVER_PATH" ]; then',
      '  warn "Local MCP server not found: $RD_SERVER_PATH"',
      '  warn "Build it in your clone of the Railway Drawer repository: npm ci && npm run build:mcp-local"',
      '  exit 1',
      'fi',
      ''
    );
  }
  if (wantsCode(p)) {
    L.push('# --- Claude Code (user scope) ---', 'if command -v claude >/dev/null 2>&1; then', '  claude mcp remove "$RD_NAME" -s user >/dev/null 2>&1 || true');
    if (p.mode === 'remote') {
      L.push('  if claude mcp add --transport http --scope user "$RD_NAME" "$RD_URL" --header "Authorization: Bearer $RD_TOKEN"; then', '    say "Claude Code: MCP server \\"$RD_NAME\\" set (user scope) -> $RD_URL"');
    } else {
      const origins = p.origins ? ' --env "RAILWAY_DRAWER_ORIGINS=$RD_ORIGINS"' : '';
      L.push(
        `  if claude mcp add --env "RAILWAY_DRAWER_TOKEN=$RD_TOKEN" --env "RAILWAY_DRAWER_PORT=$RD_PORT"${origins} --transport stdio --scope user "$RD_NAME" -- "$RD_NODE" "$RD_SERVER_PATH"; then`,
        '    say "Claude Code: MCP server \\"$RD_NAME\\" set (user scope) -> node $RD_SERVER_PATH"'
      );
    }
    L.push(
      '  else',
      '    warn "Claude Code: \'claude mcp add\' failed (see the message above)."',
      '    RD_FAILED=1',
      '  fi',
      'else',
      '  warn "Claude Code: the \'claude\' command was not found on PATH. Install Claude Code (https://code.claude.com/docs) or open a new terminal, then run this script again."',
      '  RD_FAILED=1',
      'fi',
      ''
    );
  }
  if (wantsSkill(p)) L.push(...shSkillLines());
  if (wantsDesktop(p)) {
    L.push('# --- Claude Desktop (claude_desktop_config.json, merged by a JSON parser) ---', 'rd_merge() {');
    L.push(
      '  export RD_CONFIG RD_ENTRY RD_COMMAND RD_ENV_PATH',
      '  RD_SERVER="$RD_NAME"; export RD_SERVER',
      '  if command -v node >/dev/null 2>&1; then',
      "    node - <<'RD_MERGE_JS'",
      ...MERGE_JS.trimEnd().split('\n'),
      'RD_MERGE_JS',
      '  else',
      '    warn "Claude Desktop: node was not found to edit the JSON config safely."',
      '    return 2',
      '  fi',
      '}',
      ''
    );
    if (p.mode === 'remote') {
      L.push(
        'RD_NPX=$(command -v npx 2>/dev/null || true)',
        'RD_NODE=$(command -v node 2>/dev/null || true)',
        'if [ -z "$RD_NPX" ] || [ -z "$RD_NODE" ]; then',
        '  warn "Claude Desktop: Node.js (node and npx) was not found. Claude Desktop starts the remote Railway Drawer server through \'npx -y mcp-remote\', so install Node.js LTS (https://nodejs.org) and run this script again."',
        '  warn "Without Node.js: Claude Desktop > Settings > Connectors > Add custom connector, with the MCP server URL (with the code) from the Railway Drawer AI panel."',
        '  RD_FAILED=1',
        'else',
        '  RD_COMMAND="$RD_NPX"',
        '  RD_ENV_PATH="$(dirname "$RD_NODE"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"',
        '  rd_merge; rc=$?',
        '  if [ "$rc" -eq 0 ]; then RD_DESKTOP=changed; elif [ "$rc" -eq 10 ]; then RD_DESKTOP=same; else RD_FAILED=1; fi',
        'fi',
        ''
      );
    } else {
      L.push(
        'RD_COMMAND="$RD_NODE"',
        'RD_ENV_PATH=""',
        'rd_merge; rc=$?',
        'if [ "$rc" -eq 0 ]; then RD_DESKTOP=changed; elif [ "$rc" -eq 10 ]; then RD_DESKTOP=same; else RD_FAILED=1; fi',
        ''
      );
    }
  }
  L.push(
    'say ""',
    'if [ "$RD_DESKTOP" = changed ]; then',
    `  say "Restart Claude Desktop to load the change: quit it completely (${p.os === 'macos' ? 'Cmd+Q' : 'File > Quit'}), then start it again."`,
    'elif [ "$RD_DESKTOP" = same ]; then',
    '  say "Claude Desktop needs no change (restart it if the server is not listed)."',
    'fi',
    p.mode === 'remote'
      ? 'say "Keep the Railway Drawer tab open and paired: MCP tool calls run in it."'
      : 'say "Then press \\"Connect local server\\" in the Railway Drawer AI panel once your MCP client has started the server."',
    'if [ "$RD_FAILED" -ne 0 ]; then say "Finished with problems (see the messages above)."; else say "Done."; fi'
  );
  if (p.os === 'macos') {
    L.push("if [ -t 0 ] && [ -t 1 ]; then printf 'Press Enter to close this window. '; read -r _ || true; fi");
  }
  L.push('exit "$RD_FAILED"', '');
  return L.join('\n');
}

// ------------------------------------------------------------------ PowerShell (Windows)

/** JSON merge in PowerShell (5.1 and 7): returns 'added' | 'updated' | 'unchanged' or throws (nothing changed). */
export const MERGE_PS = `function Merge-RdConfig([string]$File, [string]$Name, $Entry) {
  $cfg = $null
  $existed = Test-Path -LiteralPath $File
  if ($existed) {
    $text = [System.IO.File]::ReadAllText($File)
    if ($text.Trim().Length -gt 0) {
      try { $cfg = ConvertFrom-Json -InputObject $text } catch { throw "Claude Desktop: $File is not valid JSON ($($_.Exception.Message)). Nothing was changed: fix or move the file, then run this script again." }
    }
  }
  if ($null -eq $cfg) { $cfg = New-Object PSObject }
  if ($cfg.GetType().FullName -ne 'System.Management.Automation.PSCustomObject') { throw "Claude Desktop: $File does not hold a JSON object. Nothing was changed." }
  if ($null -eq $cfg.PSObject.Properties['mcpServers']) { $cfg | Add-Member -NotePropertyName 'mcpServers' -NotePropertyValue (New-Object PSObject) }
  $servers = $cfg.PSObject.Properties['mcpServers'].Value
  if ($null -eq $servers -or $servers.GetType().FullName -ne 'System.Management.Automation.PSCustomObject') { throw "Claude Desktop: 'mcpServers' in $File is not an object. Nothing was changed." }
  $newJson = ConvertTo-Json -InputObject $Entry -Depth 20 -Compress
  $old = $servers.PSObject.Properties[$Name]
  if ($null -ne $old -and (ConvertTo-Json -InputObject $old.Value -Depth 20 -Compress) -eq $newJson) { return 'unchanged' }
  $dir = Split-Path -Parent $File
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  if ($existed) {
    $backup = $File + '.bak-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
    Copy-Item -LiteralPath $File -Destination $backup -Force
    Write-Host "Claude Desktop: backup of the old config: $backup"
  }
  $state = if ($null -eq $old) { 'added' } else { 'updated' }
  $servers | Add-Member -NotePropertyName $Name -NotePropertyValue $Entry -Force
  $json = ConvertTo-Json -InputObject $cfg -Depth 20
  $tmp = $File + '.tmp'
  [System.IO.File]::WriteAllText($tmp, $json + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $tmp -Destination $File -Force
  return $state
}`;

function psEntry(p: Plan): string {
  const e = desktopEntry(p);
  const env = Object.entries(e.env)
    .map(([k, v]) => `${k} = ${k === AUTH_ENV ? '"Bearer $RdToken"' : k === 'RAILWAY_DRAWER_TOKEN' ? '$RdToken' : psQuote(v)}`)
    .join('; ');
  const command = p.mode === 'remote' ? psQuote('npx') : '$RdNode';
  const args = p.mode === 'remote' ? `@('-y', 'mcp-remote', $RdUrl, '--header', ${psQuote(e.args[4])})` : '@($RdServerPath)';
  return `[pscustomobject][ordered]@{ command = ${command}; args = ${args}; env = [pscustomobject][ordered]@{ ${env} } }`;
}

function powershellScript(p: Plan): string {
  const L: string[] = [...headerLines(p, '#'), "$ErrorActionPreference = 'Stop'", ''];
  L.push(`$RdName = ${psQuote(p.name)}`);
  if (p.mode === 'remote') L.push(`$RdUrl = ${psQuote(p.url)}`);
  L.push(`$RdToken = ${psQuote(p.token)}`);
  if (p.mode === 'remote') L.push(`$RdExpires = ${p.expires}`);
  else {
    L.push(`$RdPort = ${psQuote(String(p.port))}`, `$RdServerPath = ${psQuote(p.serverPath ?? '')}`);
    if (p.origins) L.push(`$RdOrigins = ${psQuote(p.origins)}`);
  }
  L.push('$RdFailed = $false', "$RdDesktop = 'none'", '');
  if (p.mode === 'remote') {
    L.push(
      'if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() -ge $RdExpires) {',
      "  Write-Host 'This setup script has expired (its pairing code is no longer valid). In Railway Drawer: AI panel > Connect to AI assistant > Create pairing code, then generate the script again.' -ForegroundColor Red",
      '  exit 1',
      '}',
      ''
    );
  } else {
    L.push(
      '$RdNodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1',
      'if ($null -eq $RdNodeCmd) {',
      "  Write-Host 'Node.js was not found on PATH: the local MCP server needs it (install Node.js 24, https://nodejs.org).' -ForegroundColor Red",
      '  exit 1',
      '}',
      '$RdNode = $RdNodeCmd.Source',
      'if (-not (Test-Path -LiteralPath $RdServerPath -PathType Leaf)) {',
      '  Write-Host "Local MCP server not found: $RdServerPath" -ForegroundColor Red',
      "  Write-Host 'Build it in your clone of the Railway Drawer repository: npm ci; npm run build:mcp-local' -ForegroundColor Red",
      '  exit 1',
      '}',
      ''
    );
  }
  if (wantsCode(p)) {
    L.push(
      '# --- Claude Code (user scope) ---',
      'if (Get-Command claude -ErrorAction SilentlyContinue) {',
      '  try { & claude mcp remove $RdName -s user 2>&1 | Out-Null } catch { }',
      p.mode === 'remote'
        ? '  & claude mcp add --transport http --scope user $RdName $RdUrl --header "Authorization: Bearer $RdToken"'
        : `  & claude mcp add --env "RAILWAY_DRAWER_TOKEN=$RdToken" --env "RAILWAY_DRAWER_PORT=$RdPort"${p.origins ? ' --env "RAILWAY_DRAWER_ORIGINS=$RdOrigins"' : ''} --transport stdio --scope user $RdName '--' $RdNode $RdServerPath`,
      '  if ($LASTEXITCODE -eq 0) {',
      p.mode === 'remote' ? '    Write-Host "Claude Code: MCP server ""$RdName"" set (user scope) -> $RdUrl"' : '    Write-Host "Claude Code: MCP server ""$RdName"" set (user scope) -> node $RdServerPath"',
      '  } else {',
      "    Write-Host \"Claude Code: 'claude mcp add' failed (see the message above).\" -ForegroundColor Yellow",
      '    $RdFailed = $true',
      '  }',
      '} else {',
      "  Write-Host \"Claude Code: the 'claude' command was not found on PATH. Install Claude Code (https://code.claude.com/docs) or open a new terminal, then run this script again.\" -ForegroundColor Yellow",
      '  $RdFailed = $true',
      '}',
      ''
    );
  }
  if (wantsSkill(p)) L.push(...psSkillLines());
  if (wantsDesktop(p)) {
    L.push('# --- Claude Desktop (claude_desktop_config.json, merged with ConvertFrom-Json / ConvertTo-Json) ---', ...MERGE_PS.split('\n'), '');
    L.push("$RdConfig = Join-Path $env:APPDATA 'Claude\\claude_desktop_config.json'");
    const merge = [
      `  $RdEntry = ${psEntry(p)}`,
      '  try {',
      '    $state = Merge-RdConfig -File $RdConfig -Name $RdName -Entry $RdEntry',
      "    if ($state -eq 'unchanged') { Write-Host \"Claude Desktop: \"\"$RdName\"\" is already up to date in $RdConfig\"; $RdDesktop = 'same' }",
      "    else { Write-Host \"Claude Desktop: $state MCP server \"\"$RdName\"\" in $RdConfig\"; $RdDesktop = 'changed' }",
      '  } catch {',
      '    Write-Host $_.Exception.Message -ForegroundColor Yellow',
      '    $RdFailed = $true',
      '  }',
    ];
    if (p.mode === 'remote') {
      L.push(
        'if (-not (Get-Command npx -ErrorAction SilentlyContinue)) {',
        "  Write-Host \"Claude Desktop: Node.js (npx) was not found. Claude Desktop starts the remote Railway Drawer server through 'npx -y mcp-remote', so install Node.js LTS (https://nodejs.org) and run this script again.\" -ForegroundColor Yellow",
        "  Write-Host 'Without Node.js: Claude Desktop > Settings > Connectors > Add custom connector, with the MCP server URL (with the code) from the Railway Drawer AI panel.' -ForegroundColor Yellow",
        '  $RdFailed = $true',
        '} else {',
        ...merge,
        '}',
        ''
      );
    } else {
      L.push(...merge.map((l) => l.slice(2)), '');
    }
  }
  L.push(
    "Write-Host ''",
    "if ($RdDesktop -eq 'changed') { Write-Host 'Restart Claude Desktop to load the change: quit it completely (tray icon > Quit), then start it again.' }",
    "elseif ($RdDesktop -eq 'same') { Write-Host 'Claude Desktop needs no change (restart it if the server is not listed).' }",
    p.mode === 'remote'
      ? "Write-Host 'Keep the Railway Drawer tab open and paired: MCP tool calls run in it.'"
      : "Write-Host 'Then press \"Connect local server\" in the Railway Drawer AI panel once your MCP client has started the server.'",
    "if ($RdFailed) { Write-Host 'Finished with problems (see the messages above).'; exit 1 } else { Write-Host 'Done.'; exit 0 }",
    ''
  );
  return L.join('\n');
}
