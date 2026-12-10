// First-class chat artifacts: create visual artifacts from a chat, browse all saved artifacts,
// and export any artifact to PDF (server-side Chromium with automatic print-dialog fallback).
import { api, agentPath } from './api.js';
import { state, emit } from './state.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { segmented } from './segmented.js';
import { groupTurns } from './turns.js';
import { parseUserContent } from './message-nodes.js';
import { allMessages, answerOf } from './export.js';
import { sessionTitle } from './session-row.js';
import { openSavedArtifact } from './artifact.js';
import { fmtDateTime } from './format.js';
import { notify } from './ui.js';
import { t } from './i18n.js';

const FORMATS = ['summary', 'deck', 'diagram', 'table'];

const slug = (text) => String(text ?? '')
  .toLowerCase()
  .normalize('NFKD')
  .replace(/[^\p{L}\p{N}]+/gu, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 60) || 'artifact';

const FORMAT_LABELS = {
  summary: () => t('artifact.format.summary'),
  deck: () => t('artifact.format.deck'),
  diagram: () => t('artifact.format.diagram'),
  table: () => t('artifact.format.table'),
};

export function formatLabel(format) {
  return (FORMAT_LABELS[format] ?? FORMAT_LABELS.summary)();
}

const watchedJobs = new Set();
let pollTimer = 0;

function stopPolling() {
  if (!pollTimer) return;
  clearInterval(pollTimer);
  pollTimer = 0;
}

function ensurePolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => { refreshArtifactCounts(); }, 2500);
}

export async function refreshArtifactCounts(agent = state.agent) {
  if (!agent) return {};
  try {
    const res = await api(`${agentPath(agent)}/artifacts`);
    if (agent !== state.agent) return state.artifactCounts;
    state.artifactCounts = res.counts ?? {};
    const jobs = Array.isArray(res.jobs) ? res.jobs : [];
    state.artifactJobs = jobs;

    let anyPending = false;
    for (const job of jobs) {
      if (job.status === 'pending') {
        anyPending = true;
        watchedJobs.add(job.id);
      } else if (watchedJobs.has(job.id)) {
        watchedJobs.delete(job.id);
        if (job.status === 'done') notify(t('artifact.create.ready', { title: job.title }));
        else if (job.status === 'error') notify(job.error || t('artifact.create.failed'));
      }
    }
    if (anyPending) ensurePolling();
    else stopPolling();

    emit('artifacts:changed', { counts: state.artifactCounts, artifacts: res.artifacts ?? [], jobs });
    return state.artifactCounts;
  } catch {
    return state.artifactCounts;
  }
}

export async function downloadArtifactPdf(artifact, button) {
  if (!artifact?.id) return;
  if (button) button.disabled = true;
  try {
    const res = await fetch(`/api/artifacts/${encodeURIComponent(artifact.id)}/pdf`, { credentials: 'same-origin' });
    if (res.status === 501) {
      window.open(`/artifact/saved/${encodeURIComponent(artifact.id)}?print=1`, '_blank', 'noopener,noreferrer');
      return;
    }
    if (!res.ok) {
      let msg = t('artifact.pdf.failed');
      try { msg = (await res.json())?.error?.message || msg; } catch { /* plain text */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `${slug(artifact.title)}.pdf` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    notify(t('artifact.pdf.done'));
  } catch (err) {
    notify(err.message || t('artifact.pdf.failed'));
  } finally {
    if (button) button.disabled = false;
  }
}

export async function openChatArtifacts(session) {
  if (!session?.id || !state.agent) return;
  const count = state.artifactCounts?.[session.id] ?? 0;
  const building = (state.artifactJobs ?? []).some((j) => j.sessionId === session.id && j.status === 'pending');
  if (!count && building) {
    notify(t('artifact.create.building'));
    return;
  }
  if (!count) return openCreateArtifactDialog(session);
  try {
    const res = await api(`${agentPath(state.agent)}/artifacts?${new URLSearchParams({ sessionId: session.id })}`);
    const list = res.artifacts ?? [];
    if (!list.length) {
      await refreshArtifactCounts();
      return openCreateArtifactDialog(session);
    }
    openSavedArtifact(list[0], {
      session,
      list,
      onCreateNew: () => openCreateArtifactDialog(session),
      onChanged: () => refreshArtifactCounts(),
    });
  } catch (err) {
    notify(err.message);
  }
}

export async function openCreateArtifactDialog(session) {
  if (!session?.id || !state.agent) return;
  const opener = document.activeElement;
  const shut = () => { document.removeEventListener('keydown', onKey, true); overlay.remove(); opener?.focus?.(); };
  const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); shut(); } };

  let format = 'summary';
  const formatPicker = segmented({
    label: t('artifact.create.format'),
    options: FORMATS.map((value) => ({ value, label: formatLabel(value), testid: `artifact-fmt-${value}` })),
    onSelect: (value) => { format = value; formatPicker.set(format); },
  });
  formatPicker.set(format);

  const instruction = h('input', {
    type: 'text',
    className: 'input input-sm artifact-instruction',
    maxlength: 400,
    placeholder: t('artifact.create.instructionPlaceholder'),
    'aria-label': t('artifact.create.instruction'),
    'data-testid': 'artifact-instruction',
  });
  const status = h('p', { className: 'dlg-note', role: 'status' });
  const generateBtn = h('button', { type: 'button', className: 'btn btn-primary btn-sm', 'data-testid': 'artifact-generate' }, t('artifact.create.submit'));
  const cancelBtn = h('button', { type: 'button', className: 'btn btn-sm', onClick: shut }, t('common.cancel'));
  const close = h('button', { type: 'button', className: 'ibtn', 'aria-label': t('common.close'), onClick: shut }, icon('x', 18));

  const body = h(
    'div',
    { className: 'dlg-body artifact-create-dlg' },
    h('p', { className: 'dlg-note' }, t('artifact.create.hint')),
    h('div', { className: 'dlg-field' }, h('span', { className: 'dlg-label' }, t('artifact.create.format')), formatPicker.el),
    h('label', { className: 'dlg-field' }, h('span', { className: 'dlg-label' }, t('artifact.create.instruction')), instruction),
    status,
    h('div', { className: 'dlg-actions' }, cancelBtn, generateBtn),
  );

  const panel = h(
    'div',
    { className: 'modal-box dlg-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('artifact.create.title'), 'data-testid': 'artifact-create-dialog' },
    h('div', { className: 'dlg-head' }, h('h2', {}, t('artifact.create.title')), h('span', { className: 'dlg-spacer' }), close),
    body,
  );
  const overlay = h('div', { className: 'dlg modal modal-open' }, panel);
  overlay.addEventListener('mousedown', (event) => { if (event.target === overlay && !generateBtn.disabled) shut(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);

  const run = async () => {
    generateBtn.disabled = true;
    cancelBtn.disabled = true;
    instruction.disabled = true;
    status.textContent = t('artifact.create.working');
    try {
      const messages = await allMessages(session.id);
      const turns = groupTurns(messages)
        .map((turn) => ({
          prompt: turn.user?.content ? parseUserContent(turn.user.content).text.trim() : '',
          reply: answerOf(turn),
        }))
        .filter((x) => x.prompt || x.reply);
      if (!turns.length) {
        status.textContent = t('artifact.create.empty');
        generateBtn.disabled = false;
        cancelBtn.disabled = false;
        instruction.disabled = false;
        return;
      }
      const res = await api(`${agentPath(state.agent)}/artifacts/generate`, {
        method: 'POST',
        body: {
          sessionId: session.id,
          title: sessionTitle(session),
          format,
          instruction: instruction.value.trim(),
          turns,
        },
      });
      if (res.job) {
        watchedJobs.add(res.job.id);
        state.artifactJobs = [res.job, ...(state.artifactJobs ?? []).filter((j) => j.id !== res.job.id)];
        ensurePolling();
        emit('artifacts:changed', { counts: state.artifactCounts, jobs: state.artifactJobs });
        shut();
        notify(t('artifact.create.started'));
        // Kick off a fast first check (e.g. for fast models/tests) right after closing.
        setTimeout(() => { refreshArtifactCounts(); }, 350);
      } else if (res.artifact) {
        await refreshArtifactCounts();
        shut();
        openSavedArtifact(res.artifact, {
          session,
          list: [res.artifact],
          onCreateNew: () => openCreateArtifactDialog(session),
          onChanged: () => refreshArtifactCounts(),
        });
      }
    } catch (err) {
      status.textContent = err.message;
      generateBtn.disabled = false;
      cancelBtn.disabled = false;
      instruction.disabled = false;
    }
  };

  generateBtn.addEventListener('click', run);
  instruction.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !generateBtn.disabled) run(); });
  instruction.focus();
}

export async function openArtifactsLibrary() {
  if (!state.agent) return;
  const opener = document.activeElement;
  const shut = () => { document.removeEventListener('keydown', onKey, true); overlay.remove(); opener?.focus?.(); };
  const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); shut(); } };
  const close = h('button', { type: 'button', className: 'ibtn', 'aria-label': t('common.close'), onClick: shut }, icon('x', 18));
  const body = h('div', { className: 'dlg-body artifact-lib-body' }, h('p', { className: 'dlg-note' }, t('common.loading')));
  const panel = h(
    'div',
    { className: 'modal-box dlg-panel dlg-wide', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('artifact.library.title'), 'data-testid': 'artifact-library-dialog' },
    h('div', { className: 'dlg-head' }, h('h2', {}, t('artifact.library.title')), h('span', { className: 'dlg-spacer' }), close),
    body,
  );
  const overlay = h('div', { className: 'dlg modal modal-open' }, panel);
  overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) shut(); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);

  const load = async () => {
    try {
      const res = await api(`${agentPath(state.agent)}/artifacts`);
      const list = res.artifacts ?? [];
      state.artifactCounts = res.counts ?? {};
      emit('artifacts:changed', { counts: state.artifactCounts, artifacts: list });
      if (!list.length) {
        body.replaceChildren(h('p', { className: 'dlg-note' }, t('artifact.library.empty')));
        return;
      }
      const rows = list.map((item) => {
        const pdfBtn = h('button', { type: 'button', className: 'ibtn ibtn-sm', title: t('artifact.pdf'), 'aria-label': t('artifact.pdf'), 'data-testid': 'artifact-lib-pdf', onClick: () => downloadArtifactPdf(item, pdfBtn) }, icon('printer', 15));
        const openChatBtn = h('button', {
          type: 'button',
          className: 'btn btn-sm',
          onClick: () => {
            shut();
            emit('session:select', item.sessionId);
          },
        }, t('artifact.library.openChat'));
        const delBtn = h('button', {
          type: 'button',
          className: 'ibtn ibtn-sm',
          title: t('common.delete'),
          'aria-label': t('common.delete'),
          onClick: async () => {
            if (!window.confirm(t('artifact.delete.confirm'))) return;
            try {
              await api(`/api/artifacts/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
              notify(t('artifact.delete.done'));
              await load();
            } catch (err) {
              notify(err.message);
            }
          },
        }, icon('trash', 15));

        const previewBtn = h(
          'button',
          {
            type: 'button',
            className: 'artifact-lib-main',
            'data-testid': 'artifact-lib-open',
            onClick: () => {
              shut();
              const session = state.sessions.find((s) => s.id === item.sessionId) ?? { id: item.sessionId };
              const sameChat = list.filter((x) => x.sessionId === item.sessionId);
              openSavedArtifact(item, {
                session,
                list: sameChat,
                onCreateNew: () => openCreateArtifactDialog(session),
                onChanged: () => refreshArtifactCounts(),
              });
            },
          },
          h('span', { className: 'artifact-lib-title' }, item.title),
          h(
            'span',
            { className: 'artifact-lib-meta' },
            h('span', { className: 'artifact-format-tag' }, formatLabel(item.format)),
            h('span', {}, fmtDateTime(Math.floor((item.createdAt ?? 0) / 1000))),
          ),
        );
        return h('div', { className: 'artifact-lib-row', 'data-testid': 'artifact-lib-row' }, previewBtn, openChatBtn, pdfBtn, delBtn);
      });
      body.replaceChildren(h('div', { className: 'artifact-lib-list' }, ...rows));
    } catch (err) {
      body.replaceChildren(h('p', { className: 'dlg-note' }, err.message));
    }
  };
  await load();
}
