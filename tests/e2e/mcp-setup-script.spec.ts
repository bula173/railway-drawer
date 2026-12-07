/**
 * @file mcp-setup-script.spec.ts
 * @brief AI panel > "Connect via MCP to local app" (the setup script is the only UI there), end to
 *        end and offline: the block loads lazily when the group opens, asks for a pairing code, generates the script for the chosen OS / client
 *        (URL + token inside, file name per OS), Copy puts it on the clipboard, Download saves the
 *        same text under railway-drawer-mcp-setup.{ps1,command,sh}; local mode validates the
 *        server path; "Test connection" reports the Cloudflare Access redirect (mocked 302) and the
 *        Worker's own 401 answer (mocked) as OK. Any port.
 */
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

async function openSetup(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('#graph-container').waitFor();
  await expect(async () => {
    await page.locator('[data-right-panel="ai"]').click();
    await expect(page.getByTestId('ai-panel')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await page.getByTestId('ai-connect-summary').click();
  await expect(page.getByTestId('ai-setup-body')).toBeVisible();
}

/** The tab's pairing code (sessionStorage; the panel shows it only inside the script). */
async function pairingToken(page: Page): Promise<string> {
  return page.evaluate(() => (JSON.parse(sessionStorage.getItem('rd.ai.pairing') ?? '{}') as { token?: string }).token ?? '');
}

test.describe('MCP setup script', () => {
  test('pairing -> script per OS / client with URL and token; Copy; Download', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openSetup(page);
    const origin = new URL(page.url()).origin;
    await expect(page.getByTestId('ai-setup-body')).toContainText('detected:');
    // remote mode needs the tab's pairing code first
    await expect(page.getByTestId('ai-setup-script')).toBeHidden();
    await page.getByTestId('ai-setup-pair').click();
    const script = page.getByTestId('ai-setup-script');
    await expect(script).toBeVisible();
    const token = await pairingToken(page);
    expect(token).toMatch(/^rdp1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    await expect(page.getByTestId('ai-setup-warning')).toContainText('pairing code');
    await expect(page.getByTestId('ai-setup-warning')).toContainText('expires');

    // Windows: PowerShell
    await page.getByTestId('ai-setup-os').selectOption('windows');
    await expect(page.getByTestId('ai-setup-file')).toHaveText('railway-drawer-mcp-setup.ps1');
    let text = await script.inputValue();
    expect(text).toContain(`$RdUrl = '${origin}/mcp'`);
    expect(text).toContain(`$RdToken = '${token}'`);
    expect(text).toContain('& claude mcp add --transport http --scope user $RdName $RdUrl');
    expect(text).toContain("Join-Path $env:APPDATA 'Claude\\claude_desktop_config.json'");
    await expect(page.getByTestId('ai-setup-run')).toContainText('-ExecutionPolicy Bypass');

    // Claude Code only: no Desktop config
    await page.getByTestId('ai-setup-client').selectOption('code');
    text = await script.inputValue();
    expect(text).toContain('claude mcp add');
    expect(text).not.toContain('claude_desktop_config.json');

    // Linux, Claude Desktop only
    await page.getByTestId('ai-setup-os').selectOption('linux');
    await page.getByTestId('ai-setup-client').selectOption('desktop');
    await expect(page.getByTestId('ai-setup-file')).toHaveText('railway-drawer-mcp-setup.sh');
    text = await script.inputValue();
    expect(text).toContain('${XDG_CONFIG_HOME:-$HOME/.config}/Claude/claude_desktop_config.json');
    expect(text).not.toContain('claude mcp add');

    // macOS, both
    await page.getByTestId('ai-setup-os').selectOption('macos');
    await page.getByTestId('ai-setup-client').selectOption('both');
    await expect(page.getByTestId('ai-setup-file')).toHaveText('railway-drawer-mcp-setup.command');
    text = await script.inputValue();
    expect(text).toContain(`RD_URL='${origin}/mcp'`);
    expect(text).toContain(`RD_TOKEN='${token}'`);
    expect(text).toContain('$HOME/Library/Application Support/Claude/claude_desktop_config.json');

    await page.getByTestId('ai-setup-copy').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('ai-setup-download').click()]);
    expect(download.suggestedFilename()).toBe('railway-drawer-mcp-setup.command');
    expect(await readFile(await download.path(), 'utf8')).toBe(text);

    // a new pairing code regenerates the script
    await page.getByTestId('ai-pair-new').click();
    await expect.poll(() => pairingToken(page)).not.toBe(token);
    const next = await pairingToken(page);
    expect(next).not.toBe(token);
    await expect(script).toHaveValue(new RegExp(`RD_TOKEN='${next.replace(/[.-]/g, '\\$&')}'`));
    // Disconnect: no code, no script
    await page.getByTestId('ai-pair-disconnect').click();
    await expect(script).toBeHidden();
    await expect(page.getByTestId('ai-setup-pair')).toBeVisible();
  });

  test('local mode validates the server path', async ({ page }) => {
    await openSetup(page);
    await page.getByTestId('ai-setup-os').selectOption('linux');
    await page.getByTestId('ai-setup-mode').selectOption('local');
    await expect(page.getByTestId('ai-setup-body')).toContainText('npm run build:mcp-local');
    await expect(page.getByTestId('ai-setup-error')).toBeVisible();
    await page.getByTestId('ai-setup-path').fill("/home/me/x'; rm -rf ~/railway-drawer-mcp.mjs");
    await expect(page.getByTestId('ai-setup-error')).toContainText('may only contain');
    await expect(page.getByTestId('ai-setup-script')).toBeHidden();
    await page.getByTestId('ai-setup-path').fill('/home/me/railway-drawer/tools/mcp-local/dist/railway-drawer-mcp.mjs');
    await expect(page.getByTestId('ai-setup-error')).toBeHidden();
    const text = await page.getByTestId('ai-setup-script').inputValue();
    expect(text).toContain("RD_SERVER_PATH='/home/me/railway-drawer/tools/mcp-local/dist/railway-drawer-mcp.mjs'");
    expect(text).toContain("RD_NAME='railway-drawer-local'");
    await expect(page.getByTestId('ai-setup-warning')).toContainText('local bridge token');
    await expect(page.getByTestId('ai-setup-test')).toBeHidden();
  });

  test('Test connection: Access redirect -> warning; Worker 401 -> OK', async ({ page }) => {
    await openSetup(page);
    await page.route('**/mcp', (route) => route.fulfill({ status: 302, headers: { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/rd' } }));
    await page.getByTestId('ai-setup-test').click();
    const result = page.getByTestId('ai-setup-test-result');
    await expect(result).toHaveAttribute('data-status', 'blocked');
    await expect(result).toContainText('MCP endpoint blocked by Cloudflare Access — ask the admin to add a Bypass policy for /mcp');
    await page.unroute('**/mcp');
    await page.route('**/mcp', (route) =>
      route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'pairing_required', message: 'x' }) })
    );
    await page.getByTestId('ai-setup-test').click();
    await expect(result).toHaveAttribute('data-status', 'ok');
    await expect(result).toContainText('OK:');
  });
});
