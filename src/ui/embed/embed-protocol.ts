/**
 * @file embed-protocol.ts
 * @brief draw.io's embed JSON protocol (`?embed=1&proto=json`), the part a host page such as ReqManTool
 *        uses: the URL options, the host's actions, the editor's events and the texts of the embed bar.
 * @details
 * Every message is a JSON string posted between the frame and `window.parent` (target origin `'*'`: the
 * frame is sandboxed, its origin opaque). The editor sends `init` once it is ready, `load` after a load,
 * `save` (Save / Save and close), `export` (the answer to an export action) and `exit` (Close). The host
 * sends `load` (`xml`: `<mxfile>`, `<mxGraphModel>` or '' for a new diagram, or `xmlpng`: a PNG data URL
 * carrying the file), `export` (`format: 'xmlpng'`) and `status`. Other actions and URL options are
 * ignored. See docs/architecture/embed.md.
 */

/** The longest draw.io file the host keeps (ReqManTool: `MAX_DIAGRAM_XML_BYTES`). */
export const MAX_EMBED_XML_BYTES = 4 * 1024 * 1024;

/** The longest picture data URL the host keeps (ReqManTool: `MAX_DIAGRAM_URL_LENGTH`). */
export const MAX_EMBED_DATA_URL_LENGTH = 2_800_000;

export type EmbedLanguage = 'en' | 'pl';

/** Which buttons the embed bar shows, and its language (URL options, a load action may change the buttons). */
export interface EmbedOptions {
  lang: EmbedLanguage;
  saveButton: boolean;
  saveAndExitButton: boolean;
  exitButton: boolean;
}

function flag(value: unknown): boolean | null {
  if (value === undefined || value === null || value === '') return null;
  return value === true || value === 1 || value === '1' || value === 'true';
}

/**
 * The options of the page URL, as draw.io reads them: `noSaveBtn=1` turns Save into Save and close,
 * `saveAndExit=1` adds Save and close, `noExitBtn=1` drops Close; `lang` = `pl` or English.
 */
export function embedOptionsFromUrl(search: string): EmbedOptions {
  const params = new URLSearchParams(search);
  const noSave = flag(params.get('noSaveBtn')) === true;
  return {
    lang: params.get('lang')?.toLowerCase().startsWith('pl') ? 'pl' : 'en',
    saveButton: !noSave,
    saveAndExitButton: noSave || flag(params.get('saveAndExit')) === true,
    exitButton: flag(params.get('noExitBtn')) !== true,
  };
}

/** The options after a load action that names buttons (`saveAndExit`, `noSaveBtn`, `noExitBtn`). */
export function embedOptionsAfterLoad(options: EmbedOptions, action: EmbedLoadAction): EmbedOptions {
  const noSave = flag(action.noSaveBtn);
  const saveAndExit = flag(action.saveAndExit);
  const noExit = flag(action.noExitBtn);
  const next = { ...options };
  if (noSave !== null) next.saveButton = !noSave;
  if (saveAndExit !== null || noSave !== null) next.saveAndExitButton = saveAndExit === true || noSave === true;
  if (noExit !== null) next.exitButton = !noExit;
  return next;
}

export interface EmbedLoadAction {
  action: 'load';
  xml?: string;
  xmlpng?: string;
  title?: string;
  saveAndExit?: unknown;
  noSaveBtn?: unknown;
  noExitBtn?: unknown;
}

export interface EmbedExportAction {
  action: 'export';
  format?: string;
  xml?: string;
  scale?: number;
  border?: number;
  background?: string;
  spinKey?: string;
}

export interface EmbedStatusAction {
  action: 'status';
  message?: string;
  modified?: boolean;
}

export type EmbedAction = EmbedLoadAction | EmbedExportAction | EmbedStatusAction;

const optionalString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const optionalNumber = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The host's action in a message's data (a JSON string), or null for anything else (ignored). */
export function parseEmbedAction(data: unknown): EmbedAction | null {
  if (typeof data !== 'string' || !data.startsWith('{')) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  switch (m.action) {
    case 'load':
      return {
        action: 'load',
        xml: optionalString(m.xml),
        xmlpng: optionalString(m.xmlpng),
        title: optionalString(m.title),
        saveAndExit: m.saveAndExit,
        noSaveBtn: m.noSaveBtn,
        noExitBtn: m.noExitBtn,
      };
    case 'export':
      return {
        action: 'export',
        format: optionalString(m.format),
        xml: optionalString(m.xml),
        scale: optionalNumber(m.scale),
        border: optionalNumber(m.border),
        background: optionalString(m.background),
        spinKey: optionalString(m.spinKey),
      };
    case 'status':
      return {
        action: 'status',
        message: optionalString(m.message),
        modified: typeof m.modified === 'boolean' ? m.modified : undefined,
      };
    default:
      return null;
  }
}

/** The editor's events to the host. */
export type EmbedEvent =
  | { event: 'init' }
  | { event: 'load'; xml: string; title: string }
  | { event: 'save'; xml: string; exit: boolean }
  | { event: 'export'; format: string; data: string; xml: string; message: EmbedExportAction }
  | { event: 'exit'; modified: boolean };

/** The message for an event: a JSON string, as draw.io posts it. */
export function encodeEmbedEvent(event: EmbedEvent): string {
  return JSON.stringify(event);
}

/** The UTF-8 size of a text in bytes. */
export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

const TEXTS = {
  en: {
    save: 'Save',
    saveAndExit: 'Save and close',
    exit: 'Close',
    unsaved: 'Unsaved changes',
    saving: 'Saving…',
    loading: 'Loading…',
    discardTitle: 'Close without saving?',
    discardMessage: 'The diagram has unsaved changes. They are lost when you close it.',
    discard: 'Close without saving',
    cancel: 'Cancel',
    tooLarge: 'The diagram is too large to save (at most 4 MB of draw.io XML).',
    noDiagram: 'The picture carries no diagram: a new, empty diagram is shown.',
    exportFailed: 'The picture of the diagram could not be made',
    unknownFormat: 'Export format not supported here',
  },
  pl: {
    save: 'Zapisz',
    saveAndExit: 'Zapisz i zamknij',
    exit: 'Zamknij',
    unsaved: 'Niezapisane zmiany',
    saving: 'Zapisywanie…',
    loading: 'Wczytywanie…',
    discardTitle: 'Zamknąć bez zapisywania?',
    discardMessage: 'Diagram ma niezapisane zmiany. Po zamknięciu zostaną utracone.',
    discard: 'Zamknij bez zapisywania',
    cancel: 'Anuluj',
    tooLarge: 'Diagram jest za duży do zapisania (najwyżej 4 MB XML draw.io).',
    noDiagram: 'Obraz nie zawiera diagramu: pokazano nowy, pusty diagram.',
    exportFailed: 'Nie udało się utworzyć obrazu diagramu',
    unknownFormat: 'Ten format eksportu nie jest tu obsługiwany',
  },
} as const;

export type EmbedTexts = { readonly [K in keyof (typeof TEXTS)['en']]: string };

/** The embed bar's and its messages' texts in `lang`. */
export function embedTexts(lang: EmbedLanguage): EmbedTexts {
  return TEXTS[lang];
}
