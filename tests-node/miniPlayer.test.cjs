'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { MINI_CONTENT_HEIGHT, MINI_CONTENT_WIDTH, createMiniPlayerController } = require('../electron/miniPlayer.cjs');

const TITLE_BAR = 28;

function createFakeWindow({ bounds = { x: 100, y: 80, width: 1280, height: 800 }, maximized = false, fullScreen = false } = {}) {
  const window = new EventEmitter();
  let current = { ...bounds };
  let minimumSize = [1024, 600];
  let onTop = false;
  window.aspectRatio = 0;
  window.isDestroyed = () => false;
  window.isFullScreen = () => fullScreen;
  window.setFullScreen = (value) => {
    fullScreen = value;
    setImmediate(() => window.emit('leave-full-screen'));
  };
  window.isMaximized = () => maximized;
  window.unmaximize = () => { maximized = false; };
  window.maximize = () => { maximized = true; };
  window.getBounds = () => ({ ...current });
  window.setBounds = (next) => { current = { ...next }; };
  window.getContentBounds = () => ({ x: current.x, y: current.y + TITLE_BAR, width: current.width, height: current.height - TITLE_BAR });
  window.setContentSize = (width, height) => {
    assert.ok(width >= minimumSize[0] && height + TITLE_BAR >= minimumSize[1], 'content size respects the minimum size');
    current = { ...current, width, height: height + TITLE_BAR };
  };
  window.setPosition = (x, y) => { current = { ...current, x, y }; };
  window.getMinimumSize = () => [...minimumSize];
  window.setMinimumSize = (width, height) => { minimumSize = [width, height]; };
  window.setAspectRatio = (ratio) => { window.aspectRatio = ratio; };
  window.setAlwaysOnTop = (value) => { onTop = value; };
  window.isAlwaysOnTop = () => onTop;
  return window;
}

const display = { workArea: { x: 0, y: 25, width: 1920, height: 1055 } };

test('shrinks to a 16:9 mini player in the display corner and restores the previous bounds', async () => {
  const window = createFakeWindow();
  const controller = createMiniPlayerController({ getWindow: () => window, getDisplayMatching: () => display });

  assert.equal(await controller.setEnabled(true), true);
  const mini = window.getContentBounds();
  assert.equal(mini.width, MINI_CONTENT_WIDTH);
  assert.equal(mini.height, MINI_CONTENT_HEIGHT);
  assert.equal(window.aspectRatio, 16 / 9);
  const frame = window.getBounds();
  assert.equal(frame.x + frame.width, 1920 - 24);
  assert.equal(frame.y + frame.height, 25 + 1055 - 24);
  assert.ok(controller.isMini());

  // A repeated enable keeps the original bounds to restore.
  assert.equal(await controller.setEnabled(true), true);

  assert.equal(await controller.setEnabled(false), false);
  assert.deepEqual(window.getBounds(), { x: 100, y: 80, width: 1280, height: 800 });
  assert.deepEqual(window.getMinimumSize(), [1024, 600]);
  assert.equal(window.aspectRatio, 0);
  assert.equal(controller.isMini(), false);
});

test('leaves fullscreen and re-maximises on restore', async () => {
  const window = createFakeWindow({ maximized: true, fullScreen: true });
  const controller = createMiniPlayerController({ getWindow: () => window, getDisplayMatching: () => display });
  await controller.setEnabled(true);
  assert.equal(window.isFullScreen(), false);
  assert.equal(window.isMaximized(), false);
  await controller.setEnabled(false);
  assert.equal(window.isMaximized(), true);
});

test('rejects non-boolean input and reports false without a window', async () => {
  const controller = createMiniPlayerController({ getWindow: () => null, getDisplayMatching: () => display });
  await assert.rejects(controller.setEnabled('yes'), TypeError);
  assert.equal(await controller.setEnabled(true), false);
});
