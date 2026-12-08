// Lightweight optional reason popover shown after a thumbs up / thumbs down vote.
// Lives on document.body with fixed coordinates so cards and the reader modal never clip it.
import { h } from './dom.js';
import { icon } from './icons.js';
import { t } from './i18n.js';

const MAX_LEN = 240;

let panel = null;
let anchor = null;
let activeCleanup = null;

function viewportHeight() {
  return window.visualViewport?.height ?? window.innerHeight;
}

function place() {
  if (!panel || !anchor || panel.hidden) return;
  const rect = anchor.getBoundingClientRect();
  if (!rect.width && !rect.height) { closeVoteReason(false); return; }
  const width = panel.offsetWidth || 280;
  const height = panel.offsetHeight || 120;
  const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
  const vh = viewportHeight();
  const below = rect.bottom + 6;
  const top = below + height > vh - 8 ? Math.max(8, rect.top - height - 6) : below;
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
  const onPlace = () => place();

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', onPlace);
  window.visualViewport?.addEventListener('resize', onPlace);
  document.addEventListener('scroll', onPlace, true);

  activeCleanup = () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', onPlace);
    window.visualViewport?.removeEventListener('resize', onPlace);
    document.removeEventListener('scroll', onPlace, true);
  };
}
