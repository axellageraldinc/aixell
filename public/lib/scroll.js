// Thread scrolling, AI-chat style: sending a message starts following the reply as it streams. The first scroll gesture of
// the user (up or down) ends the following for good; it starts again only on the next send, when a chat is opened, or with
// "Jump to latest".
import { $ } from './dom.js';

const NEAR_BOTTOM_PX = 48;
const TOUCH_DRAG_PX = 6;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);
const scroller = $('#thread');
const jump = $('#jump-to-latest');

export const threadScroller = scroller;

let follow = false;
let touching = false;
let touchStart = null;
let lastPinnedTop = 0;

export const isFollowing = () => follow;

const selecting = () => {
  const selection = getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.anchorNode && scroller.contains(selection.anchorNode));
};

const gapToBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

export function initScroll() {
  const sync = () => { jump.hidden = gapToBottom() < NEAR_BOTTOM_PX; };
  const stop = () => { follow = false; sync(); };
  // The reply grows without any scroll event: keep its end in view while following, unless the user's finger is down.
  const pin = () => {
    if (follow && !touching && !selecting()) {
      scroller.scrollTop = scroller.scrollHeight;
      lastPinnedTop = scroller.scrollTop;
    }
    sync();
  };
  scroller.addEventListener('scroll', () => {
    if (follow && !touching) {
      // Catch scroll changes that didn't come through wheel/touch/key (e.g. scrollbar thumb, momentum, assistive scroll).
      if (scroller.scrollTop < lastPinnedTop - 2 && gapToBottom() > 4) follow = false;
      else if (gapToBottom() <= 4) lastPinnedTop = scroller.scrollTop;
    }
    sync();
  }, { passive: true });
  scroller.addEventListener('wheel', (event) => { if (event.deltaY !== 0) stop(); }, { passive: true });
  scroller.addEventListener('pointerdown', (event) => { if (event.target === scroller) stop(); }); // dragging the scrollbar
  scroller.addEventListener('touchstart', (event) => {
    touching = true;
    const t = event.touches[0];
    touchStart = t ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  scroller.addEventListener('touchmove', (event) => {
    if (!touchStart) return;
    const t = event.touches[0];
    if (!t) return;
    const dy = Math.abs(t.clientY - touchStart.y);
    const dx = Math.abs(t.clientX - touchStart.x);
    if (dy > TOUCH_DRAG_PX && dy >= dx) stop();
  }, { passive: true });
  const endTouch = (event) => {
    if (event.type === 'touchend' && event.touches.length > 0) return;
    touching = false;
    touchStart = null;
    if (follow) pin();
  };
  scroller.addEventListener('touchend', endTouch, { passive: true });
  scroller.addEventListener('touchcancel', endTouch, { passive: true });
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (SCROLL_KEYS.has(event.key) && !event.target.closest?.('textarea, input, [contenteditable]')) stop();
  });
  document.addEventListener('selectionchange', () => { if (follow && selecting()) stop(); });
  const ro = new ResizeObserver(pin);
  ro.observe($('#message-list'));
  ro.observe(scroller);
  // The on-screen keyboard shrinks the visual viewport: keep the end in view while following.
  window.visualViewport?.addEventListener('resize', () => { pin(); setTimeout(pin, 150); });
  jump.addEventListener('click', () => {
    scrollToEnd();
    if (!matchMedia('(pointer: coarse)').matches) $('#composer-input').focus(); // no keyboard pop-up on a phone
  });
}

// Puts the cursor in `el` without scrolling the page or the thread.
export function focusQuietly(el) {
  el.focus({ preventScroll: true });
}

export function scrollToEnd() {
  follow = true;
  scroller.scrollTop = scroller.scrollHeight;
  lastPinnedTop = scroller.scrollTop;
  jump.hidden = true;
}

// For a view that puts the thread somewhere other than the bottom on purpose (the Feed opens a chat on its last page).
export function releaseFollow() {
  follow = false;
}
