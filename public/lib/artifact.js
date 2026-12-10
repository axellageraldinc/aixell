// Preview panel: runs either an ephemeral HTML / SVG block from a reply OR a saved, first-class
// chat artifact in a sandboxed frame next to the chat (full-screen sheet on mobile).
import { h } from './dom.js';
import { api } from './api.js';
import { icon } from './icons.js';
import { notify } from './ui.js';
import { t } from './i18n.js';

let panel = null;
let frameBox = null;
let switcherBar = null;
let titleEl = null;
let openLink = null;
let pdfBtn = null;
let renameBtn = null;
let deleteBtn = null;
let reloadBtn = null;
let current = null; // { mode: 'ephemeral', code, kind } | { mode: 'saved', artifact, list, session, onCreateNew, onChanged }

const slug = (text) => String(text ?? '')
  .toLowerCase()
  .normalize('NFKD')
  .replace(/[^\p{L}\p{N}]+/gu, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 60) || 'artifact';

function ensure() {
  if (panel) return;
  const close = h('button', { type: 'button', className: 'ibtn', 'aria-label': t('artifact.preview.close'), 'data-testid': 'artifact-close', onClick: closeArtifact }, icon('x', 18));
  reloadBtn = h('button', { type: 'button', className: 'ibtn', 'aria-label': t('artifact.rerun'), title: t('artifact.rerun'), onClick: () => rerun() }, icon('refresh', 18));
  pdfBtn = h('button', { type: 'button', className: 'btn btn-sm', 'aria-label': t('artifact.pdf'), title: t('artifact.pdf'), 'data-testid': 'artifact-pdf', hidden: true, onClick: exportPdf }, icon('printer', 15), h('span', {}, t('artifact.pdf.short')));
  const save = h('button', { type: 'button', className: 'ibtn', 'aria-label': t('artifact.download'), title: t('artifact.download'), 'data-testid': 'artifact-download', onClick: download }, icon('download', 18));
  renameBtn = h('button', { type: 'button', className: 'ibtn', 'aria-label': t('artifact.rename'), title: t('artifact.rename'), 'data-testid': 'artifact-rename', hidden: true, onClick: renameCurrent }, icon('pencil', 16));
  deleteBtn = h('button', { type: 'button', className: 'ibtn', 'aria-label': t('common.delete'), title: t('common.delete'), 'data-testid': 'artifact-delete', hidden: true, onClick: deleteCurrent }, icon('trash', 16));
  openLink = h('a', { className: 'ibtn', target: '_blank', rel: 'noopener noreferrer', 'aria-label': t('artifact.openTab'), title: t('artifact.openTab'), 'data-testid': 'artifact-open' }, icon('external-link', 16));
  titleEl = h('h2', { className: 'artifact-title' }, t('artifact.preview'));
  switcherBar = h('div', { className: 'artifact-switcher', 'data-testid': 'artifact-switcher', hidden: true });
  frameBox = h('div', { className: 'artifact-frame' });
  panel = h(
    'aside',
    { className: 'artifact', 'data-testid': 'artifact', 'aria-label': t('artifact.preview'), hidden: true },
    h('header', { className: 'artifact-head' }, titleEl, h('span', { className: 'dlg-spacer' }), pdfBtn, save, openLink, renameBtn, deleteBtn, reloadBtn, close),
    switcherBar,
    frameBox,
  );
  document.body.append(panel);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !panel.hidden && !document.querySelector('.dlg')) closeArtifact(); });
}

function rerun() {
  if (!current) return;
  if (current.mode === 'ephemeral') showEphemeral(current.code, current.kind);
  else showSaved(current.artifact);
}

async function download() {
  if (!current) return;
  if (current.mode === 'ephemeral') {
    const type = current.kind === 'svg' ? 'image/svg+xml' : 'text/html';
    const url = URL.createObjectURL(new Blob([current.code], { type: `${type};charset=utf-8` }));
    const a = h('a', { href: url, download: current.kind === 'svg' ? t('artifact.filename.svg') : t('artifact.filename.html') });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return;
  }
  try {
    let html = current.artifact.html;
    if (!html) {
      const res = await api(`/api/artifacts/${encodeURIComponent(current.artifact.id)}`);
      html = res.artifact?.html ?? '';
      current.artifact.html = html;
    }
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const a = h('a', { href: url, download: `${slug(current.artifact.title)}.html` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (err) {
    notify(err.message);
  }
}

async function exportPdf() {
  if (current?.mode !== 'saved' || !current.artifact?.id) return;
  const item = current.artifact;
  pdfBtn.disabled = true;
  try {
    const res = await fetch(`/api/artifacts/${encodeURIComponent(item.id)}/pdf`, { credentials: 'same-origin' });
    if (res.status === 501) {
      window.open(`/artifact/saved/${encodeURIComponent(item.id)}?print=1`, '_blank', 'noopener,noreferrer');
      return;
    }
    if (!res.ok) {
      let msg = t('artifact.pdf.failed');
      try { msg = (await res.json())?.error?.message || msg; } catch { /* plain text */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `${slug(item.title)}.pdf` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    notify(t('artifact.pdf.done'));
  } catch (err) {
    notify(err.message || t('artifact.pdf.failed'));
  } finally {
    pdfBtn.disabled = false;
  }
}

async function renameCurrent() {
  if (current?.mode !== 'saved' || !current.artifact?.id) return;
  const next = window.prompt(t('artifact.rename.prompt'), current.artifact.title);
  if (!next || !next.trim() || next.trim() === current.artifact.title) return;
  try {
    const res = await api(`/api/artifacts/${encodeURIComponent(current.artifact.id)}`, { method: 'PATCH', body: { title: next.trim() } });
    current.artifact.title = res.artifact.title;
    const inList = current.list.find((x) => x.id === current.artifact.id);
    if (inList) inList.title = res.artifact.title;
    titleEl.textContent = res.artifact.title;
    renderSwitcher();
    current.onChanged?.();
  } catch (err) {
    notify(err.message);
  }
}

async function deleteCurrent() {
  if (current?.mode !== 'saved' || !current.artifact?.id) return;
  if (!window.confirm(t('artifact.delete.confirm'))) return;
  const id = current.artifact.id;
  try {
    await api(`/api/artifacts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    notify(t('artifact.delete.done'));
    current.list = current.list.filter((x) => x.id !== id);
    current.onChanged?.();
    if (current.list.length) {
      current.artifact = current.list[0];
      showSaved(current.artifact);
      renderSwitcher();
    } else {
      closeArtifact();
    }
  } catch (err) {
    notify(err.message);
  }
}

function renderSwitcher() {
  if (current?.mode !== 'saved') {
    switcherBar.hidden = true;
    switcherBar.replaceChildren();
    return;
  }
  const pills = current.list.map((item) =>
    h(
      'button',
      {
        type: 'button',
        className: item.id === current.artifact.id ? 'artifact-tab is-active' : 'artifact-tab',
        title: item.title,
        onClick: () => {
          current.artifact = item;
          showSaved(item);
          renderSwitcher();
        },
      },
      item.title,
    ),
  );
  const addBtn = current.onCreateNew
    ? h('button', { type: 'button', className: 'artifact-tab artifact-tab-new', 'data-testid': 'artifact-new', onClick: () => current.onCreateNew() }, icon('plus', 13), h('span', {}, t('artifact.new')))
    : null;
  if (pills.length <= 1 && !addBtn) {
    switcherBar.hidden = true;
    switcherBar.replaceChildren();
    return;
  }
  switcherBar.hidden = false;
  switcherBar.replaceChildren(...pills, ...(addBtn ? [addBtn] : []));
}

function setModeControls(saved) {
  pdfBtn.hidden = !saved;
  renameBtn.hidden = !saved;
  deleteBtn.hidden = !saved;
  reloadBtn.hidden = saved;
}

async function showEphemeral(code, kind) {
  current = { mode: 'ephemeral', code, kind };
  setModeControls(false);
  renderSwitcher();
  try {
    const { id } = await api('/api/artifacts', { method: 'POST', body: { code, kind } });
    const frame = h('iframe', { className: 'artifact-iframe', src: `/artifact/${id}`, title: t('artifact.preview'), 'data-testid': 'artifact-frame', referrerpolicy: 'no-referrer' });
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
    frameBox.replaceChildren(frame);
    openLink.href = `/artifact/${id}`;
  } catch (err) {
    frameBox.replaceChildren(h('p', { className: 'dlg-note' }, err.message));
    notify(err.message);
  }
}

function showSaved(artifact) {
  titleEl.textContent = artifact.title || t('artifact.preview');
  const url = `/artifact/saved/${encodeURIComponent(artifact.id)}`;
  const frame = h('iframe', { className: 'artifact-iframe', src: url, title: artifact.title || t('artifact.preview'), 'data-testid': 'artifact-frame', referrerpolicy: 'no-referrer' });
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
  frameBox.replaceChildren(frame);
  openLink.href = url;
}

export function openArtifact(code, kind) {
  ensure();
  titleEl.textContent = kind === 'svg' ? t('artifact.preview.svg') : t('artifact.preview.html');
  panel.hidden = false;
  document.body.classList.add('artifact-open');
  return showEphemeral(code, kind);
}

export function openSavedArtifact(artifact, { session = null, list = null, onCreateNew = null, onChanged = null } = {}) {
  if (!artifact?.id) return;
  ensure();
  const items = Array.isArray(list) && list.length ? [...list] : [artifact];
  if (!items.some((x) => x.id === artifact.id)) items.unshift(artifact);
  current = { mode: 'saved', artifact, list: items, session, onCreateNew, onChanged };
  setModeControls(true);
  renderSwitcher();
  showSaved(artifact);
  panel.hidden = false;
  document.body.classList.add('artifact-open');
}

export async function openSavedArtifactById(id, fallbackTitle = '') {
  if (!id) return;
  openSavedArtifact({ id, title: fallbackTitle || t('artifact.preview') });
  try {
    const res = await api(`/api/artifacts/${encodeURIComponent(id)}`);
    if (res.artifact && current?.mode === 'saved' && current.artifact?.id === id) {
      current.artifact = res.artifact;
      current.list = current.list.map((x) => (x.id === id ? res.artifact : x));
      titleEl.textContent = res.artifact.title || titleEl.textContent;
      renderSwitcher();
    }
  } catch { /* iframe already shows error if missing */ }
}

export function closeArtifact() {
  if (!panel) return;
  panel.hidden = true;
  document.body.classList.remove('artifact-open');
  frameBox.replaceChildren();
}

// Which fenced languages get a preview button.
export function previewKind(lang, text) {
  const l = String(lang ?? '').toLowerCase();
  if (l === 'svg' || (l === 'xml' && /^\s*<svg[\s>]/i.test(text))) return 'svg';
  if (l === 'html' || l === 'htm') return 'html';
  return null;
}
