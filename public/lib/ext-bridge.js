// When the app is shown inside the aixell browser extension's side panel, the extension can put text (a page the user chose to
// attach) into the message box. Only the parent window, and only from an extension origin the server lists, is listened to.
// The text lands in the box for the user to read and send; nothing is sent by itself.
import { api } from './api.js';
import { emit, on, state } from './state.js';
import { setExtensionSession } from './ext-context.js';
import { setTheme } from './theme.js';

export async function initExtensionBridge() {
  if (window.parent === window) return;
  let origins = [];
  try { origins = (await api('/api/browser/status')).extensionOrigins ?? []; } catch { return; }
  if (!origins.length) return;
  const target = origins[0];
  document.documentElement.dataset.extPanel = '1';
  const notifyChat = () => {
    const cur = state.session?.id === state.sessionId ? state.session : state.sessions?.find((s) => s.id === state.sessionId);
    window.parent.postMessage({ type: 'aixell-chrome:chat', sessionId: state.sessionId ?? null, extBinding: cur?.ext_binding ?? null }, target);
  };
  on('session:select', () => setTimeout(notifyChat, 50));
  on('session:changed', notifyChat);
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || !origins.includes(event.origin)) return;
    const data = event.data;
    if (data?.type === 'aixell-chrome:theme') { setTheme(data.mode); return; } // the extension's appearance choice drives the app inside it
    if (data?.type === 'aixell-chrome:context') { setExtensionSession(data.session); return; } // which extension session is selected
    if (data?.type === 'aixell-chrome:new-chat') { emit('session:select', null); return; } // the same as "New chat" in the app
    if (!data || data.type !== 'aixell-chrome:insert' || typeof data.text !== 'string') return;
    window.dispatchEvent(new CustomEvent('hermes:shared', { detail: { text: data.text.slice(0, 60000), append: true } }));
  });
  window.parent.postMessage({ type: 'aixell-chrome:ready' }, target);
  notifyChat();
}
