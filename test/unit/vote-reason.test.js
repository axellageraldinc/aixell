import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { computeVoteReasonPosition } from '../../public/lib/vote-reason.js';

describe('computeVoteReasonPosition', () => {
  const panel = { width: 300, height: 120 };

  test('places below anchor when there is room', () => {
    const pos = computeVoteReasonPosition(
      { top: 100, bottom: 138, right: 360 },
      panel,
      { top: 0, left: 0, width: 1280, height: 860 },
    );
    assert.deepEqual(pos, { left: 60, top: 144 });
  });

  test('flips above anchor near bottom of desktop viewport', () => {
    const pos = computeVoteReasonPosition(
      { top: 780, bottom: 818, right: 360 },
      panel,
      { top: 0, left: 0, width: 1280, height: 860 },
    );
    assert.deepEqual(pos, { left: 60, top: 654 });
  });

  test('clamps above on-screen keyboard when anchor sits behind keyboard', () => {
    const pos = computeVoteReasonPosition(
      { top: 650, bottom: 684, right: 340 },
      panel,
      { top: 0, left: 0, width: 390, height: 420 },
    );
    assert.equal(pos.top, 292);
    assert.ok(pos.top + panel.height <= 420 - 8);
    assert.ok(pos.left >= 8 && pos.left + panel.width <= 390 - 8);
  });

  test('respects visualViewport offsetTop when mobile browser pans for keyboard', () => {
    const pos = computeVoteReasonPosition(
      { top: 650, bottom: 684, right: 340 },
      panel,
      { top: 180, left: 0, width: 390, height: 420 },
    );
    assert.equal(pos.top, 472);
    assert.ok(pos.top >= 180 + 8);
    assert.ok(pos.top + panel.height <= 180 + 420 - 8);
  });

  test('clamps to top margin when anchor is scrolled above viewport or viewport is very short', () => {
    const offTop = computeVoteReasonPosition(
      { top: -60, bottom: -26, right: 340 },
      panel,
      { top: 0, left: 0, width: 390, height: 420 },
    );
    assert.equal(offTop.top, 8);

    const tiny = computeVoteReasonPosition(
      { top: 500, bottom: 534, right: 340 },
      panel,
      { top: 40, left: 0, width: 390, height: 100 },
    );
    assert.equal(tiny.top, 48);
  });
});
