import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PNG } from 'pngjs';
import { setConfirmProvider } from '../../../core/confirm';
import { bytesToPngDataUrl, pngDataUrlToBytes, readPngMxfile, writePngMxfile } from '../../../services/png-mxfile';
import type { TabManager } from '../../tabs';
import { hostAiChannel } from '../../../ai/host-ai';
import { EMBED_AI_CLASS, EmbedSession, hostOf } from '../embed-session';

const ai = vi.hoisted(() => ({ installs: 0 }));
vi.mock('../../../ai/install-ai', () => ({
  installAi: () => {
    ai.installs++;
  },
}));

/** A small real PNG as a data URL (jsdom has no canvas: it stands for the rendered diagram). */
function pngDataUrl(): string {
  const png = new PNG({ width: 4, height: 3 });
  png.data.fill(200);
  return bytesToPngDataUrl(new Uint8Array(PNG.sync.write(png)));
}

const render = vi.hoisted(() => ({ calls: [] as Array<{ xml: string; opts: unknown }>, url: '' }));
vi.mock('../../diagram-image-export', () => ({
  renderXmlToPng: async (xml: string, opts: unknown) => {
    render.calls.push({ xml, opts });
    return render.url;
  },
  stripModelComments: (xml: string) => xml,
}));

const MODEL = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const FILE = (label: string): string =>
  `<mxfile host="test"><diagram id="p1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>` +
  `<mxCell id="2" value="${label}" vertex="1" parent="1"><mxGeometry x="10" y="10" width="40" height="20" as="geometry"/></mxCell>` +
  `</root></mxGraphModel></diagram></mxfile>`;

/** The pieces of a tab the session uses: the "file" is a string the fake load / edits set. */
function fakeApp() {
  const state = { xml: FILE('empty'), name: 'Diagram 1', saveHandler: null as (() => void) | null };
  const changeListeners: Array<() => void> = [];
  const tab = {
    document: {
      getProjectXml: () => state.xml,
      getProjectName: () => state.name,
      setSaveHandler: (h: (() => void) | null) => (state.saveHandler = h),
      scenarios: { subscribe: () => () => undefined },
      railwayScript: { subscribe: () => () => undefined },
    },
    graph: {
      getDataModel: () => ({
        addListener: (_event: string, fn: () => void) => changeListeners.push(fn),
        removeListener: () => undefined,
      }),
    },
    saveLoadController: {
      loadProjectXml: vi.fn(async (xml: string) => {
        state.xml = xml;
      }),
    },
  };
  const tabManager = {
    getActiveTab: () => tab,
    openNewTab: () => tab,
    renameActiveProject: vi.fn((name: string) => (state.name = name)),
  } as unknown as TabManager;
  const edit = (label: string): void => {
    state.xml = FILE(label);
    changeListeners.forEach((fn) => fn());
  };
  return { state, tab, tabManager, edit };
}

/** The host: the frame's parent window (records what the editor posts) and the frame's own window. */
function fakeHost(search = '?embed=1&proto=json&saveAndExit=1&lang=pl') {
  const posted: Array<Record<string, unknown>> = [];
  const parent = { postMessage: (data: string, target: string) => posted.push({ ...JSON.parse(data), target }) } as unknown as Window;
  const self = new EventTarget() as unknown as Window;
  const send = (action: Record<string, unknown>, source: unknown = parent): void => {
    const event = new Event('message');
    Object.defineProperties(event, { data: { value: JSON.stringify(action) }, source: { value: source } });
    self.dispatchEvent(event);
  };
  const events = (name: string) => posted.filter((m) => m.event === name);
  return { host: { parent, self, search }, posted, send, events };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('EmbedSession (draw.io embed JSON protocol)', () => {
  let sessions: Array<{ destroy(): void }> = [];
  beforeEach(() => {
    render.calls = [];
    render.url = pngDataUrl();
    document.body.innerHTML = '<div class="top-bar-right"></div>';
  });
  afterEach(() => {
    sessions.forEach((s) => s.destroy());
    sessions = [];
    setConfirmProvider(null);
  });
  const start = (app = fakeApp(), h = fakeHost()) => {
    const session = new EmbedSession(app.tabManager, h.host);
    sessions.push(session);
    return { app, h, session };
  };

  it('posts init to the parent (target origin *) and shows the bar in the URL language', () => {
    const { h } = start();
    expect(h.posted).toEqual([{ event: 'init', target: '*' }]);
    const labels = Array.from(document.querySelectorAll('.rd-embed-bar button:not([hidden])'), (b) => b.textContent);
    expect(labels).toEqual(['Zapisz', 'Zapisz i zamknij', 'Zamknij']);
  });

  it('load xml: opens the file, names the diagram after the title, answers load, nothing unsaved', async () => {
    const { app, h, session } = start();
    h.send({ action: 'load', autosave: 0, saveAndExit: '1', modified: 'unsavedChanges', title: 'REQ-7', noExitBtn: 0, xml: FILE('A') });
    await flush();
    expect(app.tab.saveLoadController.loadProjectXml).toHaveBeenCalledWith(FILE('A'), 'REQ-7', { quiet: true });
    expect(app.tabManager.renameActiveProject).toHaveBeenCalledWith('REQ-7');
    expect(h.events('load')).toEqual([{ event: 'load', xml: FILE('A'), title: 'REQ-7', target: '*' }]);
    expect(session.isModified()).toBe(false);
  });

  it('load xml "": keeps the new, empty diagram', async () => {
    const { app, h } = start();
    h.send({ action: 'load', xml: '', title: 'New' });
    await flush();
    expect(app.tab.saveLoadController.loadProjectXml).not.toHaveBeenCalled();
    expect(h.events('load')).toHaveLength(1);
  });

  it('load xmlpng: opens the file the picture carries', async () => {
    const { app, h } = start();
    const xmlpng = bytesToPngDataUrl(writePngMxfile(pngDataUrlToBytes(pngDataUrl())!, FILE('from png')));
    h.send({ action: 'load', xmlpng, title: 'REQ-8' });
    await flush();
    expect(app.tab.saveLoadController.loadProjectXml).toHaveBeenCalledWith(FILE('from png'), 'REQ-8', { quiet: true });
  });

  it('save / save and close / Ctrl+S post save with the file; export answers xmlpng carrying it', async () => {
    const { app, h } = start();
    h.send({ action: 'load', xml: FILE('A'), title: 'T' });
    await flush();
    app.edit('B');
    (document.querySelector('[data-command="embedSave"]') as HTMLButtonElement).click();
    expect(h.events('save')).toEqual([{ event: 'save', xml: FILE('B'), exit: false, target: '*' }]);
    (document.querySelector('[data-command="embedSaveAndExit"]') as HTMLButtonElement).click();
    expect(h.events('save')[1]).toMatchObject({ xml: FILE('B'), exit: true });
    app.state.saveHandler?.();
    expect(h.events('save')[2]).toMatchObject({ exit: false });

    const action = { action: 'export', format: 'xmlpng', xml: FILE('B'), spinKey: 'saving', scale: 1, border: 8, background: '#ffffff' };
    h.send(action);
    await flush();
    const [exported] = h.events('export');
    expect(exported).toMatchObject({ event: 'export', format: 'xmlpng', xml: FILE('B'), message: action });
    // the first page rendered as the host asked; the PNG carries the whole file
    expect(render.calls[0].xml).toContain('value="B"');
    expect(render.calls[0].xml.startsWith('<mxGraphModel')).toBe(true);
    expect(render.calls[0].opts).toEqual({ scale: 1, border: 8, background: '#ffffff' });
    const bytes = pngDataUrlToBytes(exported.data as string)!;
    expect(PNG.sync.read(Buffer.from(bytes)).width).toBe(4);
    expect(await readPngMxfile(bytes)).toBe(FILE('B'));
  });

  it('status modified:false makes the saved file the base; the message shows in the bar', async () => {
    const { app, h, session } = start();
    h.send({ action: 'load', xml: FILE('A') });
    await flush();
    app.edit('B');
    expect(session.isModified()).toBe(true);
    session.save(false);
    app.edit('C'); // edited while the host was saving
    h.send({ action: 'status', message: 'Wstawiono do tekstu', modified: false });
    expect(document.querySelector('.rd-embed-status')?.textContent).toBe('Wstawiono do tekstu');
    expect(session.isModified()).toBe(true);
    app.edit('B');
    expect(session.isModified()).toBe(false);
  });

  it('exit: unchanged closes at once; with changes it asks, and Close without saving posts modified:true', async () => {
    const { app, h, session } = start();
    h.send({ action: 'load', xml: FILE('A') });
    await flush();
    await session.exit();
    expect(h.events('exit')).toEqual([{ event: 'exit', modified: false, target: '*' }]);

    app.edit('B');
    const answers = [false, true];
    const asked = vi.fn(async () => answers.shift()!);
    setConfirmProvider(asked);
    await session.exit();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ title: 'Zamknąć bez zapisywania?', danger: true }));
    expect(h.events('exit')).toHaveLength(1);
    await session.exit();
    expect(h.events('exit')[1]).toMatchObject({ event: 'exit', modified: true });
  });

  it('takes actions only from the parent window', async () => {
    const { app, h } = start();
    h.send({ action: 'load', xml: FILE('X') }, {});
    await flush();
    expect(app.tab.saveLoadController.loadProjectXml).not.toHaveBeenCalled();
  });

  it('noSaveBtn: Ctrl+S saves and closes; a file over 4 MiB is not sent', () => {
    const { app, h } = start(fakeApp(), fakeHost('?embed=1&noSaveBtn=1'));
    app.state.saveHandler?.();
    expect(h.events('save')[0]).toMatchObject({ exit: true });
    app.state.xml = FILE('x'.repeat(4 * 1024 * 1024));
    (document.querySelector('[data-command="embedSaveAndExit"]') as HTMLButtonElement).click();
    expect(h.events('save')).toHaveLength(1);
  });

  it('the model of the first page goes to the renderer', async () => {
    const { h } = start();
    h.send({ action: 'export', format: 'xmlpng', xml: `<mxfile><diagram id="a" name="P">${MODEL}</diagram></mxfile>` });
    await flush();
    expect(render.calls[0].xml).toContain('<mxCell id="1" parent="0"');
    expect(h.events('export')).toHaveLength(1);
  });

  describe('in a window of its own (window.opener)', () => {
    const inWindow = () => {
      const h = fakeHost();
      const close = vi.fn();
      const app = fakeApp();
      const session = new EmbedSession(app.tabManager, { ...h.host, close });
      sessions.push(session);
      return { app, h, close, session };
    };

    it('hostOf: the parent in a frame, the opener (with close) in a window, none for a page on its own', () => {
      const parent = {} as Window;
      const framed = { parent } as unknown as Window;
      expect(hostOf(framed)).toEqual({ parent });
      const opener = {} as Window;
      const win = { opener, close: vi.fn() } as unknown as Window & { close: ReturnType<typeof vi.fn> };
      (win as unknown as { parent: Window }).parent = win;
      const host = hostOf(win)!;
      expect(host.parent).toBe(opener);
      host.close!();
      expect(win.close).toHaveBeenCalledTimes(1);
      const alone = { opener: null } as unknown as Window;
      (alone as unknown as { parent: Window }).parent = alone;
      expect(hostOf(alone)).toBeNull();
    });

    it('Close posts exit, then closes the window', async () => {
      const { h, close } = inWindow();
      (document.querySelector('[data-command="embedExit"]') as HTMLButtonElement).click();
      await flush();
      expect(h.events('exit')).toEqual([{ event: 'exit', modified: false, target: '*' }]);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('Save and close: the window closes after the export the host asks for, not after the save', async () => {
      const { h, close } = inWindow();
      (document.querySelector('[data-command="embedSaveAndExit"]') as HTMLButtonElement).click();
      await flush();
      expect(h.events('save')).toHaveLength(1);
      expect(close).not.toHaveBeenCalled();
      h.send({ action: 'export', format: 'xmlpng', xml: String(h.events('save')[0].xml) });
      await flush();
      expect(h.events('export')).toHaveLength(1);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('Save (no exit) and its export keep the window open', async () => {
      const { h, close } = inWindow();
      (document.querySelector('[data-command="embedSave"]') as HTMLButtonElement).click();
      h.send({ action: 'export', format: 'xmlpng' });
      await flush();
      expect(h.events('export')).toHaveLength(1);
      expect(close).not.toHaveBeenCalled();
    });

    it('closed by the user (pagehide): posts exit with the unsaved state, once', async () => {
      const { app, h } = inWindow();
      app.edit('B');
      h.host.self.dispatchEvent(new Event('pagehide'));
      h.host.self.dispatchEvent(new Event('pagehide'));
      expect(h.events('exit')).toEqual([{ event: 'exit', modified: true, target: '*' }]);
    });

    it('a frame ignores pagehide (its host removes it)', () => {
      const { h } = start();
      h.host.self.dispatchEvent(new Event('pagehide'));
      expect(h.events('exit')).toEqual([]);
    });
  });

  describe('AI through the host', () => {
    it('ai-config installs the AI view once and publishes the channel; requests go out and answers come back', async () => {
      const { h } = start();
      expect(hostAiChannel()).toBeNull();
      h.send({ action: 'ai-config', available: true, provider: 'anthropic', model: 'm', maxTokens: 100, label: 'ALM OS' });
      h.send({ action: 'ai-config', available: true, provider: 'anthropic', model: 'm2', maxTokens: 100, label: 'ALM OS' });
      expect(ai.installs).toBe(1);
      expect(document.documentElement.classList.contains(EMBED_AI_CLASS)).toBe(true);
      const channel = hostAiChannel();
      expect(channel?.config).toEqual({ provider: 'anthropic', model: 'm2', maxTokens: 100, label: 'ALM OS' });

      const pending = channel!.request({ system: 's', tools: [], messages: [] }, new AbortController().signal);
      const [request] = h.events('ai-request');
      expect(request).toMatchObject({ event: 'ai-request', target: '*', request: { system: 's' } });
      // only the host's answers count
      h.send({ action: 'ai-response', id: request.id, ok: true, result: { text: 'not from the host' } }, {});
      h.send({ action: 'ai-response', id: request.id, ok: true, result: { text: 'hi' } });
      await expect(pending).resolves.toMatchObject({ text: 'hi' });
    });

    it('available: false withdraws the channel and fails what is in flight; so does the end of the session', async () => {
      const { h, session } = start();
      h.send({ action: 'ai-config', available: true, label: 'ALM OS' });
      const pending = hostAiChannel()!.request({ system: 's', tools: [], messages: [] }, new AbortController().signal);
      h.send({ action: 'ai-config', available: false });
      await expect(pending).rejects.toMatchObject({ error: { kind: 'not_configured' } });
      expect(hostAiChannel()).toBeNull();
      expect(document.documentElement.classList.contains(EMBED_AI_CLASS)).toBe(false);

      h.send({ action: 'ai-config', available: true, label: 'ALM OS' });
      session.destroy();
      expect(hostAiChannel()).toBeNull();
      expect(document.documentElement.classList.contains(EMBED_AI_CLASS)).toBe(false);
    });
  });
});

