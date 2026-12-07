/**
 * @file setup-script.test.ts
 * @brief MCP setup scripts (src/ai/setup-script): key lines per OS x client x mode (snapshot),
 *        validation / escaping of every interpolated value (no shell / PowerShell injection), OS
 *        detection, the "Test connection" probe, and the lazy "Setup script" block of the AI panel.
 */
import { describe, expect, it, vi } from 'vitest';
import { ACCESS_BLOCKED_MESSAGE, detectOs, probeMcpEndpoint } from '../setup-script/detect';
import {
  LOCAL_DEFAULT_ORIGINS,
  SETUP_CLIENTS,
  SETUP_MODES,
  SETUP_OSES,
  SKILL_EOF,
  SetupInputError,
  generateSetupScript,
  localOriginCovered,
  psQuote,
  setupSkillFiles,
  shQuote,
  validateOrigin,
  validateServerPath,
  validateToken,
} from '../setup-script/generate';
import type { SetupInput, SetupOs } from '../setup-script/generate';
import { mountSetupScript } from '../setup-script/setup-ui';
import { DEFAULT_ORIGINS } from '../../../tools/mcp-local/src/bridge-server';
import { parsePairingToken } from '../bridge/protocol';
import { SKILL_NAMES } from '../skills';

const TOKEN = 'rdp1.AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const ORIGIN = 'https://railwaydrawer.mksystemdesign.org';
const EXPIRES = Date.UTC(2026, 11, 7, 20, 0, 0);
const PATHS: Record<SetupOs, string> = {
  windows: 'C:\\src\\railway-drawer\\tools\\mcp-local\\dist\\railway-drawer-mcp.mjs',
  macos: '/Users/me/src/railway-drawer/tools/mcp-local/dist/railway-drawer-mcp.mjs',
  linux: '/home/me/railway-drawer/tools/mcp-local/dist/railway-drawer-mcp.mjs',
};

function input(os: SetupOs, client: SetupInput['client'], mode: SetupInput['mode'], extra: Partial<SetupInput> = {}): SetupInput {
  return mode === 'remote'
    ? { os, client, mode, origin: ORIGIN, token: TOKEN, expiresAt: EXPIRES, ...extra }
    : { os, client, mode, origin: ORIGIN, token: TOKEN, port: 7391, serverPath: PATHS[os], ...extra };
}

/** The lines that carry the configuration (not the constant merge program). */
function keyLines(content: string): string[] {
  return content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^(#!|RD_[A-Z_]+=|\$Rd[A-Za-z]+ = |if claude mcp add|claude mcp remove|& claude mcp|RD_CONFIG|\$RdConfig|\$RdEntry|exit|if \[ "\$\(date)/.test(l));
}

describe('setup script generation', () => {
  for (const os of SETUP_OSES) {
    for (const client of SETUP_CLIENTS) {
      for (const mode of SETUP_MODES) {
        it(`${os} / ${client} / ${mode}: key lines`, () => {
          const s = generateSetupScript(input(os, client, mode));
          expect(s.fileName).toBe(`railway-drawer-mcp-setup.${os === 'windows' ? 'ps1' : os === 'macos' ? 'command' : 'sh'}`);
          // ASCII only (Windows PowerShell 5.1 reads BOM-less files as ANSI)
          expect([...s.content].every((c) => c === '\n' || (c >= ' ' && c <= '~'))).toBe(true);
          expect(keyLines(s.content)).toMatchSnapshot();
          const code = s.content.includes('claude mcp add');
          const desktop = s.content.includes('claude_desktop_config.json');
          expect(code).toBe(client !== 'desktop');
          expect(desktop).toBe(client !== 'code');
          if (code) expect(s.content).toMatch(/claude mcp remove ("\$RD_NAME"|\$RdName) -s user/);
          if (mode === 'remote') {
            expect(s.content).toContain(`${ORIGIN}/mcp`);
            expect(s.content).toContain(TOKEN);
            expect(s.content).toContain('expires 2026-12-07T20:00:00.000Z');
            // the code never goes into the URL
            expect(s.content).not.toContain('?pair=');
            if (desktop) expect(s.content).toContain('mcp-remote');
          } else {
            expect(s.content).toContain(PATHS[os].replace(/\\/g, os === 'windows' ? '\\' : '/'));
            expect(s.content).toContain('railway-drawer-local');
            expect(s.content).not.toContain('mcp-remote');
          }
          if (desktop) {
            expect(s.content).toContain(os === 'windows' ? "Join-Path $env:APPDATA 'Claude\\claude_desktop_config.json'" : os === 'macos' ? '$HOME/Library/Application Support/Claude/claude_desktop_config.json' : '${XDG_CONFIG_HOME:-$HOME/.config}/Claude/claude_desktop_config.json');
            expect(s.content).toContain('Restart Claude Desktop');
            expect(s.content).not.toMatch(/\bsed\b/);
            if (os === 'windows') expect(s.content).toMatch(/ConvertFrom-Json[\s\S]*ConvertTo-Json -InputObject \$cfg -Depth 20/);
            else expect(s.content).toContain("node - <<'RD_MERGE_JS'");
          }
        });
      }
    }
  }

  it('the remote Claude Code line uses the documented syntax (user scope, Bearer header)', () => {
    const sh = generateSetupScript(input('linux', 'code', 'remote')).content;
    expect(sh).toContain('claude mcp add --transport http --scope user "$RD_NAME" "$RD_URL" --header "Authorization: Bearer $RD_TOKEN"');
    expect(sh).toContain("RD_URL='https://railwaydrawer.mksystemdesign.org/mcp'");
    expect(sh).toContain(`RD_TOKEN='${TOKEN}'`);
    expect(sh).toContain(`RD_EXPIRES=${EXPIRES / 1000}`);
    const ps = generateSetupScript(input('windows', 'code', 'remote')).content;
    expect(ps).toContain('& claude mcp add --transport http --scope user $RdName $RdUrl --header "Authorization: Bearer $RdToken"');
    expect(ps).toContain(`$RdToken = '${TOKEN}'`);
  });

  it('Claude Desktop remote entry: npx mcp-remote with the code in env, not in args', () => {
    const sh = generateSetupScript(input('macos', 'desktop', 'remote')).content;
    const entryLine = sh.split('\n').find((l) => l.startsWith('RD_ENTRY='));
    const entry = JSON.parse(entryLine!.slice('RD_ENTRY='.length).replace(/^'|'$/g, '')) as { command: string; args: string[]; env: Record<string, string> };
    expect(entry).toEqual({
      command: 'npx',
      args: ['-y', 'mcp-remote', `${ORIGIN}/mcp`, '--header', 'Authorization:${RAILWAY_DRAWER_AUTH}'],
      env: { RAILWAY_DRAWER_AUTH: `Bearer ${TOKEN}` },
    });
    const ps = generateSetupScript(input('windows', 'desktop', 'remote')).content;
    expect(ps).toContain("args = @('-y', 'mcp-remote', $RdUrl, '--header', 'Authorization:${RAILWAY_DRAWER_AUTH}')");
    expect(ps).toContain('RAILWAY_DRAWER_AUTH = "Bearer $RdToken"');
  });

  it('local mode: stdio entry with token, port, and RAILWAY_DRAWER_ORIGINS only for a non-default origin', () => {
    const def = generateSetupScript(input('linux', 'both', 'local')).content;
    expect(def).not.toContain('RAILWAY_DRAWER_ORIGINS');
    expect(def).toContain('claude mcp add --env "RAILWAY_DRAWER_TOKEN=$RD_TOKEN" --env "RAILWAY_DRAWER_PORT=$RD_PORT" --transport stdio --scope user "$RD_NAME" -- "$RD_NODE" "$RD_SERVER_PATH"');
    const other = generateSetupScript(input('linux', 'both', 'local', { origin: 'https://rd.example.com' })).content;
    expect(other).toContain(`RD_ORIGINS='https://rd.example.com,${LOCAL_DEFAULT_ORIGINS.join(',')}'`);
    expect(other).toContain('--env "RAILWAY_DRAWER_ORIGINS=$RD_ORIGINS"');
    const ps = generateSetupScript(input('windows', 'code', 'local')).content;
    expect(ps).toContain("--transport stdio --scope user $RdName '--' $RdNode $RdServerPath");
  });

  it('the local defaults match the local MCP server', () => {
    expect([...LOCAL_DEFAULT_ORIGINS]).toEqual(DEFAULT_ORIGINS);
    expect(localOriginCovered('http://localhost:3000')).toBe(true);
    expect(localOriginCovered('http://localhost')).toBe(true);
    expect(localOriginCovered('http://localhost:3000x')).toBe(false);
    expect(localOriginCovered(ORIGIN)).toBe(true);
    expect(localOriginCovered('https://evil.example')).toBe(false);
  });
});

describe('injection safety', () => {
  const hostile = [
    "https://x.example'; rm -rf ~; '",
    'https://x.example/$(id)',
    'https://x.example?a=`id`',
    'https://user:pw@x.example',
    'https://x.example/path',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://ex$ample.com',
    "https://ex'ample.com",
    'https://x.example\n',
    'https://x.example#frag',
    'ftp://x.example',
  ];
  it.each(hostile)('origin %j is refused', (origin) => {
    expect(() => validateOrigin(origin)).toThrow(SetupInputError);
    expect(() => generateSetupScript(input('linux', 'both', 'remote', { origin }))).toThrow(SetupInputError);
    expect(() => generateSetupScript(input('windows', 'both', 'remote', { origin }))).toThrow(SetupInputError);
  });

  it('plain origins pass (with port, IPv4, localhost)', () => {
    for (const o of [ORIGIN, 'http://192.168.0.22', 'http://localhost:3630', 'https://rd-x.workers.dev']) expect(validateOrigin(o)).toBe(o);
  });

  const badTokens = [
    `${TOKEN}'`,
    `${TOKEN}"`,
    `${TOKEN}$(id)`,
    `${TOKEN}\n`,
    ` ${TOKEN}`,
    TOKEN.replace('rdp1', 'rdp2'),
    'rdp1.AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB`',
    "rdp1.AAAAAAAAAAAAAAAAAAAA';.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    '',
  ];
  it.each(badTokens)('token %j is refused', (token) => {
    expect(() => validateToken(token)).toThrow(SetupInputError);
    expect(() => generateSetupScript(input('macos', 'both', 'remote', { token }))).toThrow(SetupInputError);
  });

  it('a real pairing token passes', () => {
    expect(parsePairingToken(TOKEN)).not.toBeNull();
    expect(validateToken(TOKEN)).toBe(TOKEN);
  });

  const badPaths: [SetupOs, string][] = [
    ['macos', "/Users/me/x'; rm -rf ~; '.mjs"],
    ['macos', '/Users/me/$(id)/railway-drawer-mcp.mjs'],
    ['macos', '/Users/me/`id`/railway-drawer-mcp.mjs'],
    ['macos', '/Users/me/"x"/railway-drawer-mcp.mjs'],
    ['macos', '~/railway-drawer/railway-drawer-mcp.mjs'],
    ['macos', 'relative/railway-drawer-mcp.mjs'],
    ['macos', '/Users/me/a;b/railway-drawer-mcp.mjs'],
    ['macos', '/Users/me/a|b&c/railway-drawer-mcp.mjs'],
    ['macos', '/Users/me/x\n/railway-drawer-mcp.mjs'],
    ['macos', '/Users/me/railway-drawer-mcp.js'],
    ['linux', '/home/me/z\u00f3\u0142w/railway-drawer-mcp.mjs'],
    ['windows', 'C:\\Users\\me\\%APPDATA%\\railway-drawer-mcp.mjs'],
    ['windows', 'C:\\Users\\me\\x\u2019; calc; \u2019\\railway-drawer-mcp.mjs'],
    ['windows', "C:\\Users\\me\\x'+(calc)+'\\railway-drawer-mcp.mjs"],
    ['windows', 'C:\\Users\\me\\$env:X\\railway-drawer-mcp.mjs'],
    ['windows', '/Users/me/railway-drawer-mcp.mjs'],
    ['windows', ''],
  ];
  it.each(badPaths)('%s server path %j is refused', (os, serverPath) => {
    expect(() => validateServerPath(serverPath, os)).toThrow(SetupInputError);
    expect(() => generateSetupScript(input(os, 'both', 'local', { serverPath }))).toThrow(SetupInputError);
  });

  it('paths with spaces and parentheses pass and stay quoted', () => {
    const p = '/Users/me/My Projects (rd)/tools/mcp-local/dist/railway-drawer-mcp.mjs';
    expect(generateSetupScript(input('macos', 'desktop', 'local', { serverPath: p })).content).toContain(`RD_SERVER_PATH='${p}'`);
    const w = 'C:\\Program Files\\rd (x)\\railway-drawer-mcp.mjs';
    expect(generateSetupScript(input('windows', 'desktop', 'local', { serverPath: w })).content).toContain(`$RdServerPath = '${w}'`);
  });

  it('port, mode, client and OS are checked', () => {
    for (const port of [0, 80, 65536, 7391.5, Number.NaN]) expect(() => generateSetupScript(input('linux', 'both', 'local', { port }))).toThrow(SetupInputError);
    expect(() => generateSetupScript({ ...input('linux', 'both', 'remote'), os: 'beos' as SetupOs })).toThrow(SetupInputError);
    expect(() => generateSetupScript({ ...input('linux', 'both', 'remote'), client: 'cursor' as SetupInput['client'] })).toThrow(SetupInputError);
    expect(() => generateSetupScript({ ...input('linux', 'both', 'remote'), mode: 'x' as SetupInput['mode'] })).toThrow(SetupInputError);
    expect(() => generateSetupScript(input('linux', 'both', 'remote', { expiresAt: Number.NaN }))).toThrow(SetupInputError);
  });

  it('shQuote / psQuote keep any text literal', () => {
    expect(shQuote("a'b")).toBe(`'a'\\''b'`);
    expect(shQuote('$(id) `x` "y"')).toBe(`'$(id) \`x\` "y"'`);
    expect(psQuote("a'b")).toBe("'a''b'");
    expect(psQuote('a\u2019b\u2018c')).toBe("'a\u2019\u2019b\u2018\u2018c'");
    expect(psQuote('$env:X $(calc) "y"')).toBe(`'$env:X $(calc) "y"'`);
  });
});

describe('OS detection', () => {
  it.each([
    [{ userAgentData: { platform: 'Windows' } }, 'windows'],
    [{ userAgentData: { platform: 'macOS' } }, 'macos'],
    [{ userAgentData: { platform: 'Linux' } }, 'linux'],
    [{ userAgentData: { platform: 'Chrome OS' } }, 'linux'],
    [{ userAgentData: { platform: '' }, platform: 'MacIntel' }, 'macos'],
    [{ platform: 'Win32' }, 'windows'],
    [{ platform: 'darwin' }, 'macos'],
    [{ platform: 'Linux x86_64' }, 'linux'],
    [{ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }, 'macos'],
    [{ userAgent: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:120.0)' }, 'linux'],
    [{ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, 'windows'],
    [{}, 'windows'],
  ] as const)('%j -> %s', (nav, os) => {
    expect(detectOs(nav)).toBe(os);
  });
});

describe('Test connection probe', () => {
  const fetchWith = (res: Response | Error) =>
    vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init).toMatchObject({ redirect: 'manual', credentials: 'omit' });
      if (res instanceof Error) throw res;
      return res;
    }) as unknown as typeof fetch;

  it('Cloudflare Access redirect (302 / opaque redirect) -> blocked', async () => {
    const r = await probeMcpEndpoint(ORIGIN, fetchWith(new Response(null, { status: 302, headers: { location: 'https://x.cloudflareaccess.com/cdn-cgi/access/login' } })));
    expect(r).toEqual({ status: 'blocked', message: ACCESS_BLOCKED_MESSAGE });
    const opaque = { type: 'opaqueredirect', status: 0 } as Response;
    expect((await probeMcpEndpoint(ORIGIN, fetchWith(opaque))).status).toBe('blocked');
    expect((await probeMcpEndpoint(ORIGIN, fetchWith(new Response('denied', { status: 403 })))).status).toBe('blocked');
  });

  it("the Worker's 401 pairing_required -> ok; other answers -> missing / error", async () => {
    const ok = await probeMcpEndpoint(ORIGIN, fetchWith(new Response(JSON.stringify({ error: 'pairing_required' }), { status: 401 })));
    expect(ok.status).toBe('ok');
    expect((await probeMcpEndpoint(ORIGIN, fetchWith(new Response('<html>', { status: 401 })))).status).toBe('blocked');
    expect((await probeMcpEndpoint(ORIGIN, fetchWith(new Response('<!doctype html>', { status: 200 })))).status).toBe('missing');
    expect((await probeMcpEndpoint(ORIGIN, fetchWith(new Response('nf', { status: 404 })))).status).toBe('missing');
    expect((await probeMcpEndpoint(ORIGIN, fetchWith(new Response('', { status: 429 })))).status).toBe('ok');
    const err = await probeMcpEndpoint(ORIGIN, fetchWith(new TypeError('Failed to fetch')));
    expect(err).toEqual({ status: 'error', message: `Could not reach ${ORIGIN}/mcp: Failed to fetch` });
  });
});

describe('Setup script block', () => {
  it('needs a pairing code in remote mode, then shows the script, the warning and the file name', () => {
    const container = document.createElement('div');
    document.body.append(container);
    let pairing: { token: NonNullable<ReturnType<typeof parsePairingToken>>; expiresAt: number } | null = null;
    const block = mountSetupScript(container, {
      origin: ORIGIN,
      remote: () => pairing,
      local: () => ({ port: 7391, token: parsePairingToken(TOKEN)! }),
      createPairing: () => {
        pairing = { token: parsePairingToken(TOKEN)!, expiresAt: EXPIRES };
        block.refresh();
      },
      nav: { userAgentData: { platform: 'Linux' } },
    });
    const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    expect((q('ai-setup-os') as HTMLSelectElement).value).toBe('linux');
    expect(q('ai-setup-script').closest<HTMLElement>('.rd-ai-setup-script')!.hidden).toBe(true);
    q('ai-setup-pair').click();
    expect((q('ai-setup-script') as HTMLTextAreaElement).value).toContain(TOKEN);
    expect(q('ai-setup-file').textContent).toBe('railway-drawer-mcp-setup.sh');
    expect(q('ai-setup-warning').textContent).toContain('pairing code');
    const os = q('ai-setup-os') as HTMLSelectElement;
    os.value = 'windows';
    os.dispatchEvent(new Event('change'));
    expect(q('ai-setup-file').textContent).toBe('railway-drawer-mcp-setup.ps1');
    // local mode: the path is required and validated
    const mode = q('ai-setup-mode') as HTMLSelectElement;
    mode.value = 'local';
    mode.dispatchEvent(new Event('change'));
    expect(q('ai-setup-error').hidden).toBe(false);
    const path = q('ai-setup-path') as HTMLInputElement;
    path.value = "C:\\x'; calc\\railway-drawer-mcp.mjs";
    path.dispatchEvent(new Event('input'));
    expect(q('ai-setup-error').textContent).toContain('may only contain');
    path.value = PATHS.windows;
    path.dispatchEvent(new Event('input'));
    expect(q('ai-setup-error').hidden).toBe(true);
    expect((q('ai-setup-script') as HTMLTextAreaElement).value).toContain('railway-drawer-local');
    container.remove();
  });
});

describe('Claude Code skill in the setup script', () => {
  const base = { origin: ORIGIN, token: TOKEN, expiresAt: EXPIRES };
  it('is only written when asked and Claude Code is a client', () => {
    expect(generateSetupScript({ ...base, os: 'macos', client: 'code', mode: 'remote' }).content).not.toContain('rd_skill_file');
    expect(generateSetupScript({ ...base, os: 'macos', client: 'desktop', mode: 'remote', skill: true }).content).not.toContain('rd_skill_file');
    expect(generateSetupScript({ ...base, os: 'windows', client: 'desktop', mode: 'remote', skill: true }).content).not.toContain('Write-RdSkillFile');
  });

  it('sh: one quoted here-document per file, the folder honours CLAUDE_CONFIG_DIR', () => {
    const sh = generateSetupScript({ ...base, os: 'linux', client: 'both', mode: 'remote', skill: true }).content;
    expect(sh).toContain('RD_SKILL_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/railway-drawer"');
    expect(sh).toContain("rd_skill_file 'SKILL.md' <<'RD_SKILL_EOF'");
    for (const name of SKILL_NAMES) expect(sh).toContain(`rd_skill_file 'workflows/${name}.md' <<'RD_SKILL_EOF'`);
    expect(sh).toContain("rd_skill_file 'reference/etcs-glossary.md' <<'RD_SKILL_EOF'");
    expect(sh).toContain('and the railway-drawer skill files');
  });

  it('PowerShell: literal here-strings, written without BOM, backup of a changed file', () => {
    const ps = generateSetupScript({ ...base, os: 'windows', client: 'code', mode: 'remote', skill: true }).content;
    expect(ps).toContain("Write-RdSkillFile 'SKILL.md' @'");
    expect(ps).toContain('-ceq $Text');
    expect(ps).toContain("'.bak-'");
    expect(ps).toContain('New-Object System.Text.UTF8Encoding($false)');
    expect(ps).toContain('$RdSkillDir = if ($env:CLAUDE_CONFIG_DIR)');
  });

  it('the skill files can be quoted: no delimiter line, no here-string terminator, safe paths, SKILL.md front matter', () => {
    const files = setupSkillFiles();
    expect(files[0].path).toBe('SKILL.md');
    expect(files[0].content).toMatch(/^---\nname: railway-drawer\ndescription: .+\n---\n/);
    for (const name of SKILL_NAMES) expect(files[0].content).toContain(`(workflows/${name}.md)`);
    for (const f of files) {
      expect(f.content.endsWith('\n') && !f.content.endsWith('\n\n'), f.path).toBe(true);
      expect(f.content.split('\n').some((l) => l === SKILL_EOF || l.startsWith("'@")), f.path).toBe(false);
    }
  });

  it('the setup block offers the skill for Claude Code (on by default)', () => {
    const container = document.createElement('div');
    document.body.append(container);
    mountSetupScript(container, {
      origin: ORIGIN,
      remote: () => ({ token: parsePairingToken(TOKEN)!, expiresAt: EXPIRES }),
      local: () => ({ port: 7391, token: parsePairingToken(TOKEN)! }),
      createPairing: () => undefined,
      nav: { userAgentData: { platform: 'Linux' } },
    });
    const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const box = q('ai-setup-skill') as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect((q('ai-setup-script') as HTMLTextAreaElement).value).toContain('rd_skill_file');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect((q('ai-setup-script') as HTMLTextAreaElement).value).not.toContain('rd_skill_file');
    const client = q('ai-setup-client') as HTMLSelectElement;
    client.value = 'desktop';
    client.dispatchEvent(new Event('change'));
    expect(box.closest<HTMLElement>('label')!.hidden).toBe(true);
    container.remove();
  });
});
