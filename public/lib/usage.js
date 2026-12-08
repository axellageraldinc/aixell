// Chat info (the drawer): this chat only (key/value rows + context bar).
import { h, $ } from './dom.js';
import { state, on } from './state.js';
import { fmtInt, fmtMoney } from './format.js';
import { contextInfo } from './models.js';
import { copyWithFeedback } from './clipboard.js';
import { t } from './i18n.js';

const sessionEl = $('#usage-session');

const section = (title, ...children) => h('section', { className: 'usage-section' }, h('h3', {}, title), children);
const kv = (rows) => h('dl', { className: 'kv' }, rows.map(([label, value]) => h('div', {}, h('dt', {}, label), h('dd', {}, value))));

function contextBar() {
  const { used, approx, windowSize, ratio, level } = contextInfo();
  if (used == null) return h('p', { className: 'muted' }, t('usage.context.empty'));
  const fill = h('span', { className: `level-${level}` });
  fill.style.width = ratio == null ? '0%' : `${Math.min(100, ratio * 100).toFixed(1)}%`;
  const caption = windowSize
    ? `${approx ? '~' : ''}${fmtInt(used)} / ${fmtInt(windowSize)} · ${Math.round(ratio * 100)}%${approx ? ` ${t('usage.context.average')}` : ''}`
    : t('usage.context.unknownSize', { used: fmtInt(used) });
  return h(
    'div',
    { className: 'context-bar' },
    windowSize
      ? h('div', { className: 'ctx-track', role: 'meter', 'aria-label': t('usage.context.label'), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(ratio * 100) }, fill)
      : null,
    h('p', {}, caption),
  );
}

// The chat ID as a button that copies it (it also works as a link: #/<agent>/<id>).
function idChip(id) {
  const button = h('button', { type: 'button', className: 'id-chip', 'data-testid': 'chat-id', title: t('sessions.row.copyId') }, id);
  button.addEventListener('click', () => copyWithFeedback(id, (ok) => {
    button.dataset.state = ok === null ? '' : ok ? 'copied' : 'failed';
  }));
  return button;
}

function renderSession() {
  const s = state.session;
  if (!state.sessionId || !s) {
    sessionEl.replaceChildren(section(t('usage.session.title'), h('p', { className: 'muted' }, t('usage.session.empty'))));
    return;
  }
  sessionEl.replaceChildren(
    section(
      t('usage.session.title'),
      kv([
        [t('usage.session.id'), idChip(s.id)],
        [t('usage.session.input'), fmtInt(s.input_tokens)],
        [t('usage.session.output'), fmtInt(s.output_tokens)],
        [t('usage.session.cacheRead'), fmtInt(s.cache_read_tokens)],
        [t('usage.session.reasoning'), fmtInt(s.reasoning_tokens)],
        [t('usage.session.apiCalls'), fmtInt(s.api_call_count)],
        [t('usage.session.cost'), s.web_cost ? `${s.web_cost.basis === 'list-price' ? '≈ ' : ''}${fmtMoney(s.web_cost.amount, s.web_cost.currency)}` : '—'],
      ]),
      contextBar(),
    ),
  );
}

export function initUsage() {
  for (const type of ['session:changed', 'models:changed', 'settings:changed', 'usage:changed', 'context:changed']) on(type, renderSession);
  renderSession();
}
