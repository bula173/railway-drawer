/**
 * @file compare-dialog.ts
 * @brief File > Compare… (lazy chunk): what to compare the drawing with, then the compare view.
 *        - with a file… (.drawio / .xml / draw.io-compatible);
 *        - with the last saved version: a remote file's stored versions (GitLab commits /
 *          SharePoint versions, default the one the tab knows), else the drawing as opened in
 *          this tab (file open or autosave restore, DiagramDocument.openedSnapshot);
 *        - between two GitLab commits (providers whose versions are commits).
 */
import { ServiceRegistry } from '../../services/service-registry';
import type { RemoteSession } from '../../share/remote-session';
import type { RemoteFileInfo, RemoteVersion, StorageProvider } from '../../share/providers/types';
import { openAppModal } from '../app-dialogs';
import type { TabData } from '../tabs';
import { comparableFromParts, diffDocuments, readComparable } from './document-diff';
import type { ComparableDoc } from './document-diff';
import type { CompareMeta } from './change-list';
import { CompareView } from './compare-view';

let view: CompareView | null = null;

/** The compare view (one per app). */
export function compareView(): CompareView {
  view ??= new CompareView(document.getElementById('graph-container')!);
  return view;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function time(iso: string): string {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '';
}

/** The tab's drawing as a comparable document (all drawing pages). */
export function currentComparable(tab: TabData): Promise<ComparableDoc> {
  return readComparable(tab.document.getProjectXml());
}

/** Compares `before` with `after` and opens the view on `tab`. */
export function showComparison(tab: TabData, before: ComparableDoc, after: ComparableDoc, labels: { before: string; after: string }): CompareView {
  const diff = diffDocuments(before, after);
  const meta: CompareMeta = { title: tab.document.getProjectName() || after.name || 'Diagram', beforeLabel: labels.before, afterLabel: labels.after, at: new Date().toISOString() };
  const v = compareView();
  v.open(tab, diff, meta);
  return v;
}

function versionLabel(v: RemoteVersion): string {
  const when = v.at ? ` (${time(v.at)})` : '';
  const who = v.author ? ` — ${v.author}` : '';
  return `${v.label}${who}${when}${v.current ? ' · saved here' : ''}`;
}

type Mode = 'file' | 'saved' | 'commits';

export function openCompareDialog(tab: TabData): void {
  const modal = openAppModal({ title: 'Compare', testId: 'compare-dialog', className: 'rd-cmp-dialog' });
  const name = tab.document.getProjectName() || 'this drawing';
  modal.body.append(el('p', 'rd-cmp-dialog-intro', `Compare "${name}" with:`));
  const form = el('div', 'rd-cmp-dialog-options');
  form.setAttribute('role', 'radiogroup');
  form.setAttribute('aria-label', 'Compare with');
  const radios = new Map<Mode, HTMLInputElement>();
  const option = (mode: Mode, label: string): { row: HTMLElement; extra: HTMLElement; radio: HTMLInputElement } => {
    const row = el('div', 'rd-cmp-dialog-option');
    const l = el('label', 'rd-cmp-dialog-radio');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'rd-cmp-mode';
    radio.value = mode;
    radio.dataset.testid = `compare-mode-${mode}`;
    l.append(radio, document.createTextNode(` ${label}`));
    const extra = el('div', 'rd-cmp-dialog-extra');
    row.append(l, extra);
    form.append(row);
    radios.set(mode, radio);
    return { row, extra, radio };
  };

  // with a file
  const fileOpt = option('file', 'A file…');
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = '.drawio,.xml,.dio,application/xml,text/xml';
  fileInput.dataset.testid = 'compare-file';
  fileInput.className = 'rd-cmp-file';
  fileInput.setAttribute('aria-label', 'File to compare with');
  fileInput.addEventListener('change', () => (fileOpt.radio.checked = true));
  fileOpt.extra.append(fileInput);

  // with the last saved version
  const savedOpt = option('saved', 'The last saved version');
  const savedInfo = el('span', 'rd-cmp-dialog-hint');
  const versionSelect = el('select', 'rd-cmp-input');
  versionSelect.dataset.testid = 'compare-version';
  versionSelect.setAttribute('aria-label', 'Stored version');
  versionSelect.hidden = true;
  savedOpt.extra.append(savedInfo, versionSelect);

  // between two commits
  const commitsOpt = option('commits', 'Between two GitLab commits');
  commitsOpt.row.hidden = true;
  const olderSelect = el('select', 'rd-cmp-input');
  olderSelect.dataset.testid = 'compare-commit-older';
  olderSelect.setAttribute('aria-label', 'Older commit');
  const newerSelect = el('select', 'rd-cmp-input');
  newerSelect.dataset.testid = 'compare-commit-newer';
  newerSelect.setAttribute('aria-label', 'Newer commit');
  const l1 = el('label', 'rd-cmp-field');
  l1.append(el('span', undefined, 'Older'), olderSelect);
  const l2 = el('label', 'rd-cmp-field');
  l2.append(el('span', undefined, 'Newer'), newerSelect);
  commitsOpt.extra.append(l1, l2);

  const error = el('p', 'rd-cmp-dialog-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  modal.body.append(form, error);

  const snapshot = tab.document.openedSnapshot();
  let remote: { provider: StorageProvider; file: RemoteFileInfo } | null = null;
  let versions: RemoteVersion[] = [];
  const setLocal = (): void => {
    versionSelect.hidden = true;
    if (snapshot) savedInfo.textContent = `The drawing as opened in this tab (${time(snapshot.at)}).`;
    else {
      savedInfo.textContent = 'This tab was not opened from a file: nothing saved to compare with.';
      savedOpt.radio.disabled = true;
    }
  };
  setLocal();
  radios.get(snapshot ? 'saved' : 'file')!.checked = true;

  const session = ServiceRegistry.get<RemoteSession>('remoteSession');
  if (session?.getBinding(tab.id)) {
    savedInfo.textContent = 'Loading the stored versions…';
    void session
      .boundProvider(tab.id)
      .then(async (bound) => {
        if (modal.closed) return;
        if (!bound?.provider.listVersions || !bound.provider.readVersion) {
          setLocal();
          return;
        }
        remote = bound;
        versions = await bound.provider.listVersions(bound.file, { limit: 50 });
        if (modal.closed) return;
        const kind = bound.provider.versionKind === 'commit' ? 'commit' : 'version';
        savedInfo.textContent = `${bound.provider.label}: ${bound.file.name}, ${versions.length} stored ${kind}${versions.length === 1 ? '' : 's'}.`;
        versionSelect.replaceChildren(...versions.map((v) => new Option(versionLabel(v), v.id)));
        versionSelect.value = (versions.find((v) => v.current) ?? versions[0])?.id ?? '';
        versionSelect.hidden = versions.length === 0;
        savedOpt.radio.disabled = versions.length === 0;
        if (versions.length) savedOpt.radio.checked = true;
        if (bound.provider.versionKind === 'commit' && versions.length >= 2) {
          commitsOpt.row.hidden = false;
          olderSelect.replaceChildren(...versions.map((v) => new Option(versionLabel(v), v.id)));
          newerSelect.replaceChildren(...versions.map((v) => new Option(versionLabel(v), v.id)));
          newerSelect.value = versions[0].id;
          olderSelect.value = versions[1].id;
        }
      })
      .catch((e: unknown) => {
        if (modal.closed) return;
        setLocal();
        savedInfo.textContent = `${savedInfo.textContent} (Stored versions unavailable: ${e instanceof Error ? e.message : String(e)})`;
      });
  }

  const run = async (): Promise<void> => {
    error.hidden = true;
    const mode = [...radios.entries()].find(([, r]) => r.checked)?.[0];
    try {
      let before: ComparableDoc;
      let after: ComparableDoc | null = null;
      let labels: { before: string; after: string } = { before: '', after: 'Current drawing' };
      if (mode === 'file') {
        const file = fileInput.files?.[0];
        if (!file) throw new Error('Choose a file first.');
        before = await readComparable(await file.text());
        labels.before = `File "${file.name}"`;
      } else if (mode === 'saved') {
        if (remote && versions.length) {
          const v = versions.find((x) => x.id === versionSelect.value) ?? versions[0];
          before = await readComparable(await remote.provider.readVersion!(remote.file, v.id));
          labels.before = `${remote.provider.label} ${v.label}`;
        } else if (snapshot) {
          before = await comparableFromParts(snapshot.name, snapshot.pageId, snapshot.mainXml, snapshot.extraPages);
          labels.before = `As opened (${time(snapshot.at)})`;
        } else throw new Error('Nothing saved to compare with.');
      } else if (mode === 'commits' && remote) {
        const older = versions.find((x) => x.id === olderSelect.value);
        const newer = versions.find((x) => x.id === newerSelect.value);
        if (!older || !newer || older.id === newer.id) throw new Error('Choose two different commits.');
        before = await readComparable(await remote.provider.readVersion!(remote.file, older.id));
        after = await readComparable(await remote.provider.readVersion!(remote.file, newer.id));
        labels = { before: `${remote.provider.label} ${older.label}`, after: `${remote.provider.label} ${newer.label}` };
      } else throw new Error('Choose what to compare with.');
      after ??= await currentComparable(tab);
      modal.close();
      showComparison(tab, before, after, labels);
    } catch (e) {
      error.textContent = e instanceof Error ? e.message : String(e);
      error.hidden = false;
    }
  };

  const cancel = el('button', 'rd-tpl-btn', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => modal.close());
  const ok = el('button', 'rd-tpl-btn rd-tpl-btn-primary', 'Compare');
  ok.type = 'button';
  ok.dataset.testid = 'compare-run';
  ok.addEventListener('click', () => void run());
  modal.actions.append(cancel, ok);
  ok.focus();
}
