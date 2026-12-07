// @vitest-environment node
/**
 * @file setup-script-run.test.ts
 * @brief Runs what the MCP setup scripts run, in a temporary HOME (never the real config):
 *        the node JSON merge program on every path (missing / empty / BOM / other servers kept /
 *        unchanged = no write / invalid JSON / wrong shapes), and the whole generated macOS and Linux
 *        sh scripts with a fake `claude` on PATH (added, idempotent second run, backup, missing
 *        claude, expired code, invalid config untouched, hostile-looking quoting stays literal).
 *        POSIX only (skipped on Windows; the PowerShell script is checked by its text).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MERGE_JS, desktopEntry, generateSetupScript, setupSkillFiles, shQuote } from '../setup-script/generate';
import type { SetupOs } from '../setup-script/generate';

const posix = process.platform !== 'win32';
const TOKEN = 'rdp1.AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const ORIGIN = 'https://railwaydrawer.mksystemdesign.org';
const NODE_DIR = dirname(process.execPath);

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rd-mcp-setup-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Run {
  code: number;
  out: string;
  err: string;
}

function merge(file: string, entry: object, extra: Record<string, string> = {}): Run {
  const r = spawnSync(process.execPath, ['-'], {
    input: MERGE_JS,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', RD_CONFIG: file, RD_SERVER: 'railway-drawer', RD_ENTRY: JSON.stringify(entry), ...extra },
  });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}

const ENTRY = desktopEntry({ mode: 'remote', url: `${ORIGIN}/mcp`, token: TOKEN });
const backups = (file: string): string[] => readdirSync(dirname(file)).filter((f) => f.includes('.bak-'));

describe('JSON merge program (node)', () => {
  it('creates a missing file (and its folder), then is idempotent', () => {
    const file = join(dir, 'Claude', 'claude_desktop_config.json');
    const first = merge(file, ENTRY);
    expect(first.code).toBe(0);
    expect(first.out).toContain('added MCP server "railway-drawer"');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcpServers: { 'railway-drawer': ENTRY } });
    const second = merge(file, ENTRY);
    expect(second.code).toBe(10);
    expect(second.out).toContain('already up to date');
    expect(backups(file)).toEqual([]);
  });

  it('keeps other servers and settings, backs up, replaces only its entry; key order does not matter', () => {
    const file = join(dir, 'claude_desktop_config.json');
    const other = { mcpServers: { fs: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'] }, 'railway-drawer': { command: 'old' } }, globalShortcut: 'Ctrl+Space' };
    writeFileSync(file, `\uFEFF${JSON.stringify(other)}`);
    const r = merge(file, ENTRY);
    expect(r.code).toBe(0);
    expect(r.out).toContain('updated');
    const now = JSON.parse(readFileSync(file, 'utf8'));
    expect(now.globalShortcut).toBe('Ctrl+Space');
    expect(now.mcpServers.fs).toEqual(other.mcpServers.fs);
    expect(now.mcpServers['railway-drawer']).toEqual(ENTRY);
    expect(backups(file)).toHaveLength(1);
    expect(readFileSync(join(dir, backups(file)[0]), 'utf8')).toContain('"command":"old"');
    // same entry with another key order: unchanged
    now.mcpServers['railway-drawer'] = { env: ENTRY.env, args: ENTRY.args, command: ENTRY.command };
    writeFileSync(file, JSON.stringify(now));
    expect(merge(file, ENTRY).code).toBe(10);
  });

  it('an empty file counts as {}; command / PATH overrides are applied', () => {
    const file = join(dir, 'c.json');
    writeFileSync(file, '  \n');
    const r = merge(file, ENTRY, { RD_COMMAND: '/opt/node/bin/npx', RD_ENV_PATH: '/opt/node/bin:/usr/bin:/bin' });
    expect(r.code).toBe(0);
    const e = JSON.parse(readFileSync(file, 'utf8')).mcpServers['railway-drawer'];
    expect(e.command).toBe('/opt/node/bin/npx');
    expect(e.env).toEqual({ RAILWAY_DRAWER_AUTH: `Bearer ${TOKEN}`, PATH: '/opt/node/bin:/usr/bin:/bin' });
  });

  it.each([
    ['invalid JSON', '{ "mcpServers": { '],
    ['an array', '[1, 2]'],
    ['mcpServers not an object', '{ "mcpServers": [] }'],
    ['null', 'null'],
  ])('%s: refused, file untouched, no backup', (_name, text) => {
    const file = join(dir, 'c.json');
    writeFileSync(file, text);
    const r = merge(file, ENTRY);
    expect(r.code).toBe(2);
    expect(r.err).toContain('Nothing was changed');
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(backups(file)).toEqual([]);
  });
});

function fakeTools(withClaude: boolean): { bin: string; log: string } {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const log = join(dir, 'claude.log');
  if (withClaude) {
    // records its argv, one argument per line, and succeeds
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> ${shQuote(log)}; done\nprintf '==END==\\n' >> ${shQuote(log)}\nexit 0\n`);
    chmodSync(join(bin, 'claude'), 0o755);
  }
  return { bin, log };
}

function runScript(content: string, env: Record<string, string>): Run {
  const file = join(dir, 'setup.sh');
  writeFileSync(file, content);
  const r = spawnSync('/bin/sh', [file], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}

describe.skipIf(!posix)('generated sh scripts in a fake HOME', () => {
  const configOf = (os: SetupOs, home: string): string =>
    os === 'macos' ? join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') : join(home, '.config', 'Claude', 'claude_desktop_config.json');

  it.each(['macos', 'linux'] as SetupOs[])('%s remote, both clients: configures, then is idempotent', (os) => {
    const home = join(dir, 'home');
    mkdirSync(home);
    const { bin, log } = fakeTools(true);
    const env = { HOME: home, PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin` };
    const script = generateSetupScript({ os, client: 'both', mode: 'remote', origin: ORIGIN, token: TOKEN, expiresAt: Date.now() + 3_600_000 }).content;
    const first = runScript(script, env);
    expect(first.err).toBe('');
    expect(first.code).toBe(0);
    expect(first.out).toContain('Claude Code: MCP server "railway-drawer" set (user scope)');
    expect(first.out).toContain('Claude Desktop: added MCP server "railway-drawer"');
    expect(first.out).toContain('Restart Claude Desktop');
    const cfgFile = configOf(os, home);
    const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
    const entry = cfg.mcpServers['railway-drawer'];
    expect(entry.command).toMatch(/\/npx$/);
    expect(entry.args).toEqual(['-y', 'mcp-remote', `${ORIGIN}/mcp`, '--header', 'Authorization:${RAILWAY_DRAWER_AUTH}']);
    expect(entry.env.RAILWAY_DRAWER_AUTH).toBe(`Bearer ${TOKEN}`);
    expect(entry.env.PATH.split(':')[0]).toBe(NODE_DIR);
    expect(readFileSync(log, 'utf8').split('==END==\n').filter(Boolean)).toEqual([
      'mcp\nremove\nrailway-drawer\n-s\nuser\n',
      `mcp\nadd\n--transport\nhttp\n--scope\nuser\nrailway-drawer\n${ORIGIN}/mcp\n--header\nAuthorization: Bearer ${TOKEN}\n`,
    ]);
    const second = runScript(script, env);
    expect(second.code).toBe(0);
    expect(second.out).toContain('already up to date');
    expect(second.out).not.toContain('Restart Claude Desktop to load');
    expect(backups(cfgFile)).toEqual([]);
  });

  it('keeps other servers, backs up; missing claude -> message and exit 1 (Desktop still done)', () => {
    const home = join(dir, 'home');
    const cfgFile = configOf('macos', home);
    mkdirSync(dirname(cfgFile), { recursive: true });
    writeFileSync(cfgFile, JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    const { bin } = fakeTools(false);
    const script = generateSetupScript({ os: 'macos', client: 'both', mode: 'remote', origin: ORIGIN, token: TOKEN, expiresAt: Date.now() + 3_600_000 }).content;
    const r = runScript(script, { HOME: home, PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin` });
    expect(r.code).toBe(1);
    expect(r.err).toContain("the 'claude' command was not found on PATH");
    const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
    expect(Object.keys(cfg.mcpServers)).toEqual(['other', 'railway-drawer']);
    expect(backups(cfgFile)).toHaveLength(1);
  });

  it('an invalid config stays untouched; an expired code stops before any change', () => {
    const home = join(dir, 'home');
    const cfgFile = configOf('linux', home);
    mkdirSync(dirname(cfgFile), { recursive: true });
    writeFileSync(cfgFile, '{ broken');
    const { bin, log } = fakeTools(true);
    const env = { HOME: home, PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin` };
    const ok = generateSetupScript({ os: 'linux', client: 'desktop', mode: 'remote', origin: ORIGIN, token: TOKEN, expiresAt: Date.now() + 3_600_000 }).content;
    const r = runScript(ok, env);
    expect(r.code).toBe(1);
    expect(r.err).toContain('is not valid JSON');
    expect(readFileSync(cfgFile, 'utf8')).toBe('{ broken');
    const expired = generateSetupScript({ os: 'linux', client: 'both', mode: 'remote', origin: ORIGIN, token: TOKEN, expiresAt: Date.now() - 1000 }).content;
    const e = runScript(expired, env);
    expect(e.code).toBe(1);
    expect(e.err).toContain('has expired');
    expect(existsSync(log)).toBe(false);
  });

  it('local mode: stdio entry with node and the server path (spaces and parentheses stay literal)', () => {
    const home = join(dir, 'home');
    mkdirSync(home);
    const serverPath = join(dir, 'My Clone (rd)', 'railway-drawer-mcp.mjs');
    mkdirSync(dirname(serverPath), { recursive: true });
    writeFileSync(serverPath, '// fake server\n');
    const { bin, log } = fakeTools(true);
    const script = generateSetupScript({ os: 'macos', client: 'both', mode: 'local', origin: 'https://rd.example.com', token: TOKEN, port: 7400, serverPath }).content;
    const r = runScript(script, { HOME: home, PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin` });
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const entry = JSON.parse(readFileSync(configOf('macos', home), 'utf8')).mcpServers['railway-drawer-local'];
    expect(entry.command).toBe(join(NODE_DIR, 'node'));
    expect(entry.args).toEqual([serverPath]);
    expect(entry.env).toMatchObject({ RAILWAY_DRAWER_TOKEN: TOKEN, RAILWAY_DRAWER_PORT: '7400' });
    expect(entry.env.RAILWAY_DRAWER_ORIGINS.split(',')[0]).toBe('https://rd.example.com');
    const add = readFileSync(log, 'utf8').split('==END==\n').filter(Boolean)[1].split('\n');
    expect(add).toContain(`RAILWAY_DRAWER_TOKEN=${TOKEN}`);
    expect(add.slice(-3, -1)).toEqual([join(NODE_DIR, 'node'), serverPath]);
    // a missing server file: clear message, nothing configured
    rmSync(serverPath);
    const missing = runScript(script, { HOME: join(dir, 'home2'), PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin` });
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('npm run build:mcp-local');
  });

  it('shQuote output is literal in sh', () => {
    for (const v of ["a'b", '$(echo pwned)', '`id`', '"x" \\ $HOME', "''", '\n;rm -rf /']) {
      const r = spawnSync('/bin/sh', ['-c', `printf %s ${shQuote(v)}`], { encoding: 'utf8' });
      expect(r.stdout).toBe(v);
    }
  });
});

describe.skipIf(!posix)('Claude Code skill written by the sh script in a fake HOME', () => {
  it.each(['macos', 'linux'] as SetupOs[])('%s: writes the skill, is idempotent, backs up a changed file, honours CLAUDE_CONFIG_DIR', (os) => {
    const home = join(dir, 'home');
    mkdirSync(home);
    const { bin } = fakeTools(true);
    const env = { HOME: home, PATH: `${bin}:${NODE_DIR}:/usr/bin:/bin` };
    const script = generateSetupScript({ os, client: 'code', mode: 'remote', origin: ORIGIN, token: TOKEN, expiresAt: Date.now() + 3_600_000, skill: true }).content;
    const skillDir = join(home, '.claude', 'skills', 'railway-drawer');
    const files = setupSkillFiles();

    const first = runScript(script, env);
    expect(first.err).toBe('');
    expect(first.code).toBe(0);
    expect(first.out).toContain(`Claude Code skill: ${files.length} file(s) written in ${skillDir} (0 unchanged)`);
    for (const f of files) expect(readFileSync(join(skillDir, f.path), 'utf8'), f.path).toBe(f.content);

    const second = runScript(script, env);
    expect(second.code).toBe(0);
    expect(second.out).toContain(`Claude Code skill: up to date in ${skillDir}`);
    expect(readdirSync(skillDir).filter((n) => n.includes('.bak-'))).toEqual([]);

    writeFileSync(join(skillDir, 'SKILL.md'), 'my own edit\n');
    const third = runScript(script, env);
    expect(third.code).toBe(0);
    expect(third.out).toContain(`Claude Code skill: 1 file(s) written in ${skillDir} (${files.length - 1} unchanged)`);
    expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf8')).toBe(files[0].content);
    const baks = readdirSync(skillDir).filter((n) => n.startsWith('SKILL.md.bak-'));
    expect(baks).toHaveLength(1);
    expect(readFileSync(join(skillDir, baks[0]), 'utf8')).toBe('my own edit\n');
    expect(readdirSync(skillDir).filter((n) => n.includes('.tmp-'))).toEqual([]);

    const config = join(dir, 'claude-config');
    const fourth = runScript(script, { ...env, CLAUDE_CONFIG_DIR: config });
    expect(fourth.code).toBe(0);
    expect(existsSync(join(config, 'skills', 'railway-drawer', 'workflows', 'subset026-procedure-scenario.md'))).toBe(true);
  });
});
