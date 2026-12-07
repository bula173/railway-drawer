/**
 * Stored versions of a bound file (File > Compare…): GitLab = the commits of the branch that
 * changed the file (`repository/commits?ref_name&path`) and the file at a commit; SharePoint = the
 * drive item's versions and their content (Graph `/versions`).
 */
import { describe, it, expect, vi } from 'vitest';
import { GitLabClient, utf8ToBase64 } from '../providers/gitlab/gitlab-client';
import { GitLabProvider } from '../providers/gitlab/gitlab-provider';
import { GraphClient } from '../providers/sharepoint/graph-client';
import { SharePointProvider } from '../providers/sharepoint/sharepoint-provider';
import type { RemoteFileInfo } from '../providers/types';

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('GitLab versions', () => {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(String(input));
    calls.push(`${url.pathname}?${url.searchParams.toString()}`);
    if (url.pathname === '/api/v4/projects/7/repository/commits') {
      return json([
        { id: 'c3sha', short_id: 'c3', title: 'Signal S2: 4 aspects', author_name: 'Anna', committed_date: '2026-11-16T10:00:00Z' },
        { id: 'c1sha', short_id: 'c1', title: 'First version', author_name: 'Jan', authored_date: '2026-11-01T10:00:00Z' },
      ]);
    }
    if (url.pathname === '/api/v4/projects/7/repository/files/docs%2FStation%2Edrawio') {
      const ref = url.searchParams.get('ref');
      return json({ file_name: 'Station.drawio', size: 10, encoding: 'base64', content: utf8ToBase64(`<mxfile>${ref} Łódź</mxfile>`), last_commit_id: ref });
    }
    return json({ message: 'not found' }, 404);
  });
  const provider = new GitLabProvider({
    client: new GitLabClient({ baseUrl: 'https://gitlab.example.com', getToken: async () => 'tok', fetch: fetchImpl as unknown as typeof fetch }),
    auth: { account: () => ({ name: 'Anna', username: 'anna' }), signIn: vi.fn(), signOut: vi.fn(async () => undefined) },
    defaultProject: '',
    appBaseUrl: () => 'https://rd.example/',
  });
  const file: RemoteFileInfo = {
    providerId: 'gitlab',
    ref: { projectId: 7, projectPath: 'rail/ertms', branch: 'main', path: 'docs/Station.drawio', defaultBranch: 'main' },
    version: 'c3sha',
    name: 'Station.drawio',
    location: 'rail/ertms › main › docs/Station.drawio',
    parentPath: [],
  };

  it('lists the commits that changed the file on its branch, the bound one marked current', async () => {
    expect(provider.versionKind).toBe('commit');
    const versions = await provider.listVersions(file, { limit: 20 });
    expect(versions).toEqual([
      { id: 'c3sha', label: 'c3 — Signal S2: 4 aspects', author: 'Anna', at: '2026-11-16T10:00:00Z', current: true },
      { id: 'c1sha', label: 'c1 — First version', author: 'Jan', at: '2026-11-01T10:00:00Z' },
    ]);
    expect(calls[0]).toBe('/api/v4/projects/7/repository/commits?ref_name=main&path=docs%2FStation.drawio&per_page=20');
  });

  it('reads the file at a commit (UTF-8)', async () => {
    expect(await provider.readVersion(file, 'c1sha')).toBe('<mxfile>c1sha Łódź</mxfile>');
    await expect(provider.readVersion({ ...file, ref: null }, 'x')).rejects.toThrow(/Invalid GitLab/);
  });
});

describe('SharePoint versions', () => {
  it('lists the drive item versions (newest = current) and downloads one', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url.endsWith('/drives/d1/items/i1/versions')) {
        return json({ value: [{ id: '3.0', lastModifiedDateTime: '2026-11-16T10:00:00Z', lastModifiedBy: { user: { displayName: 'Anna' } } }, { id: '2.0', lastModifiedDateTime: '2026-11-10T10:00:00Z' }] });
      }
      if (url.endsWith('/drives/d1/items/i1/versions/2.0/content')) return new Response('<mxfile>v2</mxfile>', { status: 200 });
      return json({ error: { code: 'itemNotFound', message: 'nope' } }, 404);
    });
    const client = new GraphClient({ getToken: async () => 'tok', fetch: fetchImpl as unknown as typeof fetch });
    const provider = new SharePointProvider({ client, auth: { account: () => ({ name: 'A' }), signIn: vi.fn(), signOut: vi.fn() } as never, defaultSite: '' });
    const file: RemoteFileInfo = { providerId: 'sharepoint', ref: { driveId: 'd1', itemId: 'i1' }, version: 'etag', name: 'S.drawio', location: '', parentPath: [] };
    expect(provider.versionKind).toBe('version');
    expect(await provider.listVersions(file)).toEqual([
      { id: '3.0', label: 'Version 3.0', author: 'Anna', at: '2026-11-16T10:00:00Z', current: true },
      { id: '2.0', label: 'Version 2.0', at: '2026-11-10T10:00:00Z' },
    ]);
    expect(await provider.readVersion(file, '2.0')).toBe('<mxfile>v2</mxfile>');
  });
});
