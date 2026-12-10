/**
 * @file embed-session.ts
 * @brief Embed mode (`?embed=1`, lazy chunk started by main-editor.ts): the editor of one diagram for a
 *        host page (ReqManTool), driven by draw.io's embed JSON protocol (embed-protocol.ts).
 * @details
 * - Posts `init` to `window.parent` once ready; takes actions only from `window.parent`.
 * - `load`: opens the host's `<mxfile>` / `<mxGraphModel>` (or the file a PNG carries, `xmlpng`) in the one
 *   tab, as File > Open does; '' keeps the new, empty diagram.
 * - Save / Save and close (and Ctrl+S, through the document's save handler) post `save` with the `<mxfile>`;
 *   the host answers with `export` (`xmlpng`): the first page as PNG with the file in its `mxfile` text chunk.
 * - `status` shows the host's message; `modified: false` marks the saved file as the unsaved-changes base.
 * - Close posts `exit`; with unsaved changes it asks first and posts `exit` with `modified: true`.
 * - `ai-config` (`available: true`) installs the AI panel (lazy, as in the standalone app) with AI through the
 *   host: its requests go out as `ai-request` / `ai-cancel`, `ai-response` answers them (src/ai/host-ai.ts).
 * See docs/architecture/embed.md.
 */
import { InternalEvent } from '@maxgraph/core';
import { HostAiRequests, setHostAiChannel } from '../../ai/host-ai';
import { installAi } from '../../ai/install-ai';
import { askConfirm } from '../../core/confirm';
import { ProjectService } from '../../services/project-service';
import { bytesToPngDataUrl, pngDataUrlToBytes, readPngMxfile, writePngMxfile } from '../../services/png-mxfile';
import { commandRegistry } from '../commands/registry';
import { renderXmlToPng, stripModelComments } from '../diagram-image-export';
import { globalNotificationManager } from '../notification';
import type { TabData, TabManager } from '../tabs';
import {
  MAX_EMBED_XML_BYTES,
  embedOptionsAfterLoad,
  embedOptionsFromUrl,
  embedTexts,
  encodeEmbedEvent,
  parseEmbedAction,
  utf8Bytes,
} from './embed-protocol';
import type { EmbedAiConfigAction, EmbedEvent, EmbedExportAction, EmbedLoadAction, EmbedOptions, EmbedStatusAction, EmbedTexts } from './embed-protocol';

/** `<html>` class while the host offers AI: shows the AI view (src/styles/embed.css). */
export const EMBED_AI_CLASS = 'rd-embed-ai';

/** The AI panel is installed once per page (its view stays; a later `available: false` hides it). */
let aiInstalled = false;

/** How long a host status message stays in the embed bar. */
const STATUS_MS = 4000;

/** What the session needs of the page (tests give their own). */
export interface EmbedHost {
  /** The window the protocol talks to: `window.parent` in a frame, `window.opener` in a window the host opened. */
  parent: Window;
  /** The window whose `message` events carry the host's actions. */
  self: Window;
  search: string;
  /** In a window of its own: closes it once the host is done with it (after `exit`, or the export after a saved exit). */
  close?: () => void;
}

/** The host of this page: its frame's parent, else the window that opened it (null when neither). */
export function hostOf(win: Window): Pick<EmbedHost, 'parent' | 'close'> | null {
  if (win.parent !== win) return { parent: win.parent };
  const opener = win.opener as Window | null;
  return opener && opener !== win ? { parent: opener, close: () => win.close() } : null;
}

/** The session the embed bar's commands act on. */
let activeSession: EmbedSession | null = null;

function setActiveSession(session: EmbedSession | null): void {
  activeSession = session;
}

/** The embed bar's commands (registered once; they act on the active session). */
function registerEmbedCommands(): void {
  if (commandRegistry.has('embedSave')) return;
  commandRegistry.register([
    { id: 'embedSave', label: 'Save', run: () => activeSession?.save(false) },
    { id: 'embedSaveAndExit', label: 'Save and close', run: () => activeSession?.save(true) },
    { id: 'embedExit', label: 'Close', run: () => void activeSession?.exit() },
  ]);
}

export class EmbedSession {
  private options: EmbedOptions;
  private readonly texts: EmbedTexts;
  private readonly tab: TabData;
  /** The file the host has (the last load, or the last save it confirmed with `status`). */
  private savedXml = '';
  /** The file of the last `save` event, until the host confirms it. */
  private sentXml: string | null = null;
  private modified = false;
  private busy: 'loading' | 'saving' | null = null;
  /** The last save was Save and close: the export the host asks for next ends the session. */
  private exitAfterExport = false;
  /** The window is closing (exit posted): no second `exit` on pagehide. */
  private closing = false;
  private statusText = '';
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly bar: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly buttons: Record<'save' | 'saveAndExit' | 'exit', HTMLButtonElement>;
  private readonly stopWatching: () => void;
  /** AI requests in flight to the host. */
  private readonly ai = new HostAiRequests((message) => this.post(message));

  constructor(
    private readonly tabManager: TabManager,
    private readonly host: EmbedHost,
  ) {
    this.options = embedOptionsFromUrl(host.search);
    this.texts = embedTexts(this.options.lang);
    document.documentElement.lang = this.options.lang;
    const tab = tabManager.getActiveTab() ?? tabManager.openNewTab();
    this.tab = tab;
    // Ctrl+S and File > Save: Save (or Save and close when the host shows no Save button)
    tab.document.setSaveHandler(() => this.save(!this.options.saveButton));

    registerEmbedCommands();
    setActiveSession(this);
    const { bar, statusEl, buttons } = this.buildBar();
    this.bar = bar;
    this.statusEl = statusEl;
    this.buttons = buttons;
    this.stopWatching = this.watchChanges(tab);
    this.savedXml = tab.document.getProjectXml();
    this.render();

    host.self.addEventListener('message', this.onMessage);
    if (host.close) host.self.addEventListener('pagehide', this.onPageHide);
    this.post({ event: 'init' });
  }

  destroy(): void {
    if (activeSession === this) setActiveSession(null);
    this.ai.failAll({ kind: 'network', message: 'The editor session ended.' });
    setHostAiChannel(null);
    document.documentElement.classList.remove(EMBED_AI_CLASS);
    this.host.self.removeEventListener('message', this.onMessage);
    this.host.self.removeEventListener('pagehide', this.onPageHide);
    this.stopWatching();
    if (this.statusTimer) clearTimeout(this.statusTimer);
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.tab.document.setSaveHandler(null);
    this.bar.remove();
  }

  /** Whether the diagram differs from the file the host has. */
  isModified(): boolean {
    return this.tab.document.getProjectXml() !== this.savedXml;
  }

  private post(event: EmbedEvent): void {
    // The frame is sandboxed (opaque origin): '*', as the host posts to us
    this.host.parent.postMessage(encodeEmbedEvent(event), '*');
  }

  private readonly onMessage = (event: MessageEvent): void => {
    if (event.source !== this.host.parent) return;
    const action = parseEmbedAction(event.data);
    if (!action) return;
    if (action.action === 'load') void this.load(action);
    else if (action.action === 'export') void this.exportImage(action);
    else if (action.action === 'ai-config') this.aiConfig(action);
    else if (action.action === 'ai-response') this.ai.receive(action);
    else this.status(action);
  };

  /** The host offers AI through itself, or withdraws it. */
  private aiConfig(action: EmbedAiConfigAction): void {
    const root = document.documentElement;
    if (!action.available) {
      this.ai.failAll({ kind: 'not_configured', message: 'AI was turned off.' });
      setHostAiChannel(null);
      root.classList.remove(EMBED_AI_CLASS);
      // the AI view was shown: back to Properties
      if (document.getElementById('ai-panel')?.hidden === false) document.querySelector<HTMLElement>('[data-right-panel="properties"]')?.click();
      return;
    }
    setHostAiChannel(this.ai.channel({ provider: action.provider, model: action.model, maxTokens: action.maxTokens, label: action.label }));
    root.classList.add(EMBED_AI_CLASS);
    document.querySelector('[data-right-panel="ai"]')?.setAttribute('title', `AI assistant: describe the drawing (AI through ${action.label})`);
    if (!aiInstalled) {
      aiInstalled = true;
      installAi(this.tabManager, globalNotificationManager);
    }
  }

  // ------------------------------------------------------------------ actions

  private async load(action: EmbedLoadAction): Promise<void> {
    this.options = embedOptionsAfterLoad(this.options, action);
    this.busy = 'loading';
    this.render();
    try {
      let xml = action.xml ?? '';
      if (action.xmlpng !== undefined) {
        const bytes = pngDataUrlToBytes(action.xmlpng);
        xml = (bytes && (await readPngMxfile(bytes, MAX_EMBED_XML_BYTES))) ?? '';
        if (!xml) globalNotificationManager.warning(this.texts.noDiagram);
      }
      const title = action.title?.trim() || '';
      if (xml.trim()) await this.tab.saveLoadController.loadProjectXml(xml, title || 'diagram.drawio', { quiet: true });
      if (title) this.tabManager.renameActiveProject(title);
    } catch {
      // loadProjectXml told the user; the (empty) diagram stays
    } finally {
      this.busy = null;
      this.savedXml = this.tab.document.getProjectXml();
      this.sentXml = null;
      this.modified = false;
      this.render();
      this.post({ event: 'load', xml: this.savedXml, title: this.tab.document.getProjectName() });
    }
  }

  save(exit: boolean): void {
    if (this.busy === 'loading') return;
    const xml = this.tab.document.getProjectXml();
    if (utf8Bytes(xml) > MAX_EMBED_XML_BYTES) {
      globalNotificationManager.error(this.texts.tooLarge);
      return;
    }
    this.exitAfterExport = exit;
    this.sentXml = xml;
    this.busy = 'saving';
    this.render();
    this.post({ event: 'save', xml, exit });
  }

  private async exportImage(action: EmbedExportAction): Promise<void> {
    const format = action.format ?? 'xmlpng';
    if (format !== 'xmlpng' && format !== 'png') {
      globalNotificationManager.error(`${this.texts.unknownFormat}: ${format}`);
      this.busy = null;
      this.render();
      return;
    }
    this.busy = 'saving';
    this.render();
    try {
      const xml = action.xml || this.tab.document.getProjectXml();
      const parsed = await new ProjectService().parseProjectXml(xml);
      const png = await renderXmlToPng(stripModelComments(parsed.graphXml), {
        scale: action.scale ?? 1,
        border: action.border ?? 0,
        background: action.background ?? '#ffffff',
      });
      let data = png;
      if (format === 'xmlpng') {
        const bytes = pngDataUrlToBytes(png);
        if (!bytes) throw new Error('no PNG');
        data = bytesToPngDataUrl(writePngMxfile(bytes, xml));
      }
      this.post({ event: 'export', format, data, xml, message: action });
      // ReqManTool asks for the picture after a save and closes the editor when it has it (saved exit)
      if (this.exitAfterExport) this.closeWindow();
    } catch (error) {
      globalNotificationManager.error(`${this.texts.exportFailed}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.busy = null;
      this.render();
    }
  }

  private status(action: EmbedStatusAction): void {
    this.busy = null;
    if (action.modified === false) {
      this.savedXml = this.sentXml ?? this.tab.document.getProjectXml();
      this.sentXml = null;
      this.modified = this.isModified();
    }
    this.statusText = action.message ?? '';
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.statusTimer = this.statusText
      ? setTimeout(() => {
          this.statusText = '';
          this.render();
        }, STATUS_MS)
      : null;
    this.render();
  }

  async exit(): Promise<void> {
    const modified = this.isModified();
    if (modified) {
      const discard = await askConfirm({
        title: this.texts.discardTitle,
        message: this.texts.discardMessage,
        confirmLabel: this.texts.discard,
        cancelLabel: this.texts.cancel,
        danger: true,
        testId: 'embed-discard',
      });
      if (!discard) return;
    }
    this.post({ event: 'exit', modified });
    this.closeWindow();
  }

  /** A window of its own closes itself (after the message above is queued); a frame is removed by its host. */
  private closeWindow(): void {
    if (!this.host.close) return;
    this.closing = true;
    const close = this.host.close;
    setTimeout(close, 0);
  }

  /** A window of its own closed by the user (or the browser): tell the host, as Close would (once). */
  private readonly onPageHide = (): void => {
    if (this.closing) return;
    this.closing = true;
    this.post({ event: 'exit', modified: this.isModified() });
  };

  // ------------------------------------------------------------------ UI

  /** The model, the scenarios and the Railway Script of the tab change the file: recheck the unsaved state. */
  private watchChanges(tab: TabData): () => void {
    const onChange = (): void => {
      if (this.changeTimer) clearTimeout(this.changeTimer);
      this.changeTimer = setTimeout(() => {
        this.changeTimer = null;
        const modified = this.isModified();
        if (modified !== this.modified) {
          this.modified = modified;
          this.render();
        }
      }, 250);
    };
    const model = tab.graph.getDataModel();
    model.addListener(InternalEvent.CHANGE, onChange);
    const stopScenarios = tab.document.scenarios.subscribe(onChange);
    const stopScript = tab.document.railwayScript.subscribe(() => onChange());
    return () => {
      model.removeListener(onChange);
      stopScenarios();
      stopScript();
    };
  }

  private buildBar(): { bar: HTMLElement; statusEl: HTMLElement; buttons: Record<'save' | 'saveAndExit' | 'exit', HTMLButtonElement> } {
    const bar = document.createElement('div');
    bar.className = 'rd-embed-bar';
    bar.setAttribute('role', 'group');
    bar.dataset.testid = 'embed-bar';
    const statusEl = document.createElement('span');
    statusEl.className = 'rd-embed-status';
    statusEl.setAttribute('aria-live', 'polite');
    const button = (id: string, label: string, primary = false): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = primary ? 'rd-embed-btn rd-embed-btn-primary' : 'rd-embed-btn';
      b.dataset.command = id;
      b.textContent = label;
      b.addEventListener('click', () => commandRegistry.run(id, commandRegistry.context('toolbar')));
      return b;
    };
    const buttons = {
      save: button('embedSave', this.texts.save, true),
      saveAndExit: button('embedSaveAndExit', this.texts.saveAndExit),
      exit: button('embedExit', this.texts.exit),
    };
    bar.append(statusEl, buttons.save, buttons.saveAndExit, buttons.exit);
    const right = document.querySelector('.top-bar-right');
    if (right) right.appendChild(bar);
    else document.body.prepend(bar);
    return { bar, statusEl, buttons };
  }

  private render(): void {
    this.buttons.save.hidden = !this.options.saveButton;
    this.buttons.saveAndExit.hidden = !this.options.saveAndExitButton;
    this.buttons.exit.hidden = !this.options.exitButton;
    // Only while loading: a host that never answers a save must not lock the buttons
    const disabled = this.busy === 'loading';
    this.buttons.save.disabled = disabled;
    this.buttons.saveAndExit.disabled = disabled;
    const text =
      this.busy === 'loading'
        ? this.texts.loading
        : this.busy === 'saving'
          ? this.texts.saving
          : this.statusText || (this.modified ? this.texts.unsaved : '');
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('rd-embed-status-unsaved', !this.busy && !this.statusText && this.modified);
    this.bar.dataset.modified = String(this.modified);
  }
}

/** Starts embed mode on the tab manager's one tab (main-editor.ts, `?embed=1`). */
export function startEmbedSession(tabManager: TabManager): EmbedSession {
  // No host (the page opened on its own): posts go to itself, as draw.io's embed mode does
  const host = hostOf(window) ?? { parent: window };
  return new EmbedSession(tabManager, { ...host, self: window, search: window.location.search });
}
