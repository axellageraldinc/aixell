// Lightweight optional reason popover shown after a thumbs up / thumbs down vote.
// Lives on document.body with fixed coordinates so cards and the reader modal never clip it.
import { h } from './dom.js';
import { icon } from './icons.js';
import { t } from './i18n.js';

const MAX_LEN = 240;
const EDGE_GAP = 8;
const ANCHOR_GAP = 6;
const SETTLE_DELAYS = [150, 350];

let panel = null;
let anchor = null;
let activeCleanup = null;

function visibleViewport() {
  const vv = window.visualViewport;
  return {
    top: vv?.offsetTop ?? 0,
    left: vv?.offsetLeft ?? 0,
    width: vv?.width ?? window.innerWidth,
    height: vv?.height ?? window.innerHeight,
  };
}

export function computeVoteReasonPosition(rect, { width, height }, view) {
  const minLeft = view.left + EDGE_GAP;
  const maxLeft = Math.max(minLeft, view.left + view.width - width - EDGE_GAP);
  const left = Math.max(minLeft, Math.min(rect.right - width, maxLeft));

  const minTop = view.top + EDGE_GAP;
  const maxTop = Math.max(minTop, view.top + view.height - height - EDGE_GAP);
  const below = rect.bottom + ANCHOR_GAP;
  const above = rect.top - height - ANCHOR_GAP;
  const preferred = below + height <= view.top + view.height - EDGE_GAP ? below : above;
  const top = Math.max(minTop, Math.min(preferred, maxTop));

  return { left: Math.round(left), top: Math.round(top) };
}

function place() {
  if (!panel || !anchor || panel.hidden) return;
  const rect = anchor.getBoundingClientRect();
  if (!rect.width && !rect.height) { closeVoteReason(false); return; }
  const width = panel.offsetWidth || 280;
  const height = panel.offsetHeight || 120;
  const { left, top } = computeVoteReasonPosition(rect, { width, height }, visibleViewport());
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
}

export function closeVoteReason(restoreFocus = false) {
  if (!panel) return;
  const prevAnchor = anchor;
  panel.hidden = true;
  panel.replaceChildren();
  activeCleanup?.();
  activeCleanup = null;
  anchor = null;
  if (restoreFocus) prevAnchor?.focus?.();
}

export function openVoteReason(trigger, { vote, reason = '', onSave }) {
  closeVoteReason(false);
  if (!trigger || !vote) return;
  if (!panel) {
    panel = h('div', { className: 'pop fr-vote-pop', role: 'dialog', 'aria-modal': 'false', hidden: true, 'data-testid': 'vote-reason-pop' });
    document.body.append(panel);
  }
  anchor = trigger;

  const titleText = vote > 0 ? t('feed.vote.reasonUp') : t('feed.vote.reasonDown');
  const closeBtn = h('button', { type: 'button', className: 'ibtn fr-vote-close', 'aria-label': t('common.close'), title: `${t('common.close')} (Esc)` }, icon('x', 16));
  const input = h('input', {
    type: 'text',
    className: 'input fr-vote-input',
    maxLength: MAX_LEN,
    value: reason,
    placeholder: t('feed.vote.reasonPlaceholder'),
    'aria-label': titleText,
    'data-testid': 'vote-reason-input',
  });
  const skipBtn = h('button', { type: 'button', className: 'btn btn-sm', 'data-testid': 'vote-reason-skip' }, t('feed.vote.skip'));
  const saveBtn = h('button', { type: 'submit', className: 'btn btn-sm btn-primary', 'data-testid': 'vote-reason-save' }, t('common.save'));
  const form = h('form', { className: 'fr-vote-form' },
    h('div', { className: 'fr-vote-head' }, h('span', { className: 'fr-vote-title' }, titleText), closeBtn),
    input,
    h('div', { className: 'fr-vote-foot' }, skipBtn, saveBtn));

  closeBtn.addEventListener('click', () => closeVoteReason(true));
  skipBtn.addEventListener('click', () => closeVoteReason(true));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const next = input.value.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
    if (next === reason.trim()) { closeVoteReason(true); return; }
    saveBtn.disabled = true;
    try {
      await onSave?.(next);
      closeVoteReason(true);
    } finally {
      saveBtn.disabled = false;
    }
  });

  panel.setAttribute('aria-label', titleText);
  panel.replaceChildren(form);
  panel.hidden = false;
  place();
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);

  const onPointerDown = (event) => {
    if (!panel.contains(event.target) && !trigger.contains(event.target)) closeVoteReason(false);
  };
  const onKeyDown = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeVoteReason(true);
  };
  const timers = new Set();
  const clearTimers = () => {
    for (const id of timers) clearTimeout(id);
    timers.clear();
  };
  const scheduleSettle = () => {
    place();
    clearTimers();
    for (const delay of SETTLE_DELAYS) {
      const id = setTimeout(() => {
        timers.delete(id);
        place();
      }, delay);
      timers.add(id);
    }
  };
  const onPlace = () => place();

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', scheduleSettle);
  window.visualViewport?.addEventListener('resize', scheduleSettle);
  window.visualViewport?.addEventListener('scroll', onPlace);
  document.addEventListener('scroll', onPlace, true);
  input.addEventListener('focus', scheduleSettle);
  scheduleSettle();

  activeCleanup = () => {
    clearTimers();
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', scheduleSettle);
    window.visualViewport?.removeEventListener('resize', scheduleSettle);
    window.visualViewport?.removeEventListener('scroll', onPlace);
    document.removeEventListener('scroll', onPlace, true);
    input.removeEventListener('focus', scheduleSettle);
  };
}
