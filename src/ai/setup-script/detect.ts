/**
 * @file detect.ts
 * @brief Pure helpers of the "Setup script" block: the user's operating system (from
 *        navigator.userAgentData / platform / userAgent) and the "Test connection" probe of
 *        `<origin>/mcp` (Cloudflare Access login redirect vs the Worker's own 401 answer).
 */
import type { SetupOs } from './generate';

export interface NavigatorLike {
  userAgentData?: { platform?: string } | null;
  platform?: string;
  userAgent?: string;
}

function osOf(text: string | undefined): SetupOs | null {
  const t = (text ?? '').toLowerCase();
  if (!t) return null;
  // mac first: "darwin" contains "win"
  if (t.includes('mac') || t.includes('darwin') || t.includes('iphone') || t.includes('ipad')) return 'macos';
  if (t.includes('win')) return 'windows';
  if (['linux', 'x11', 'cros', 'chrome os', 'chromeos', 'android', 'bsd'].some((k) => t.includes(k))) return 'linux';
  return null;
}

/** The OS the browser runs on (userAgentData first, then platform, then userAgent; default Windows). */
export function detectOs(nav: NavigatorLike): SetupOs {
  return osOf(nav.userAgentData?.platform) ?? osOf(nav.platform) ?? osOf(nav.userAgent) ?? 'windows';
}

export type ProbeStatus = 'ok' | 'blocked' | 'missing' | 'error';

export interface ProbeResult {
  status: ProbeStatus;
  message: string;
}

export const ACCESS_BLOCKED_MESSAGE = 'MCP endpoint blocked by Cloudflare Access — ask the admin to add a Bypass policy for /mcp (docs/AI.md, "Cloudflare Access").';

/**
 * Asks `<origin>/mcp` like an MCP client would before it has the code: no cookies (the page's own
 * Access cookie would hide the problem), redirects not followed. The Worker answers 401
 * `pairing_required`; Cloudflare Access answers with a redirect to its login (an opaque redirect
 * here) or a 403.
 */
export async function probeMcpEndpoint(origin: string, fetchImpl: typeof fetch): Promise<ProbeResult> {
  const url = `${origin}/mcp`;
  let res: Response;
  try {
    res = await fetchImpl(url, { method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', headers: { accept: 'application/json, text/event-stream' } });
  } catch (e) {
    return { status: 'error', message: `Could not reach ${url}: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return { status: 'blocked', message: ACCESS_BLOCKED_MESSAGE };
  if (res.status === 401) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // not the Worker's JSON
    }
    if (body && typeof body === 'object' && (body as { error?: unknown }).error === 'pairing_required') {
      return { status: 'ok', message: `OK: ${url} answers MCP clients (no Cloudflare Access login in the way); they sign in with the pairing code.` };
    }
    return { status: 'blocked', message: `${url} asks for a login (HTTP 401) that MCP clients cannot do. ${ACCESS_BLOCKED_MESSAGE}` };
  }
  if (res.status === 403) return { status: 'blocked', message: `${url} is refused (HTTP 403). ${ACCESS_BLOCKED_MESSAGE}` };
  if (res.status === 429) return { status: 'ok', message: `OK: ${url} is reachable (rate limited right now: try again in a minute).` };
  return {
    status: 'missing',
    message: `No MCP endpoint at ${url} (HTTP ${res.status}): this server only serves the app (a dev or static copy). Remote MCP needs the Railway Drawer Worker (the production site); use the local MCP server here.`,
  };
}
