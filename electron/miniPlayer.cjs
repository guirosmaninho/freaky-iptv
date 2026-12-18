'use strict';

// Always-on-top mini player: pins the window above others, shrinks it to a
// 16:9 mini size in the corner of its display, and restores the previous
// bounds, maximised state and minimum size when turned off.

const MINI_CONTENT_WIDTH = 480;
const MINI_CONTENT_HEIGHT = 270;
const MINI_MIN_CONTENT_WIDTH = 320;
const MINI_MIN_CONTENT_HEIGHT = 180;
const MINI_MARGIN = 24;
const FULLSCREEN_EXIT_TIMEOUT_MS = 2_000;

function createMiniPlayerController({ getWindow, getDisplayMatching, fullScreenExitTimeoutMs = FULLSCREEN_EXIT_TIMEOUT_MS }) {
  let saved = null;
  let savedWindow = null;

  function usableWindow() {
    const window = getWindow();
    return window && !window.isDestroyed() ? window : null;
  }

  function leaveFullScreen(window) {
    if (!window.isFullScreen()) return Promise.resolve();
    return new Promise(resolve => {
      const timer = setTimeout(done, fullScreenExitTimeoutMs);
      function done() {
        clearTimeout(timer);
        window.removeListener('leave-full-screen', done);
        resolve();
      }
      window.once('leave-full-screen', done);
      window.setFullScreen(false);
    });
  }

  function placeInCorner(window) {
    window.setContentSize(MINI_CONTENT_WIDTH, MINI_CONTENT_HEIGHT);
    const bounds = window.getBounds();
    const workArea = getDisplayMatching(bounds)?.workArea;
    if (!workArea) return;
    window.setPosition(
      Math.round(workArea.x + workArea.width - bounds.width - MINI_MARGIN),
      Math.round(workArea.y + workArea.height - bounds.height - MINI_MARGIN)
    );
  }

  async function enable(window) {
    if (!saved || savedWindow !== window) {
      await leaveFullScreen(window);
      const wasMaximized = window.isMaximized();
      if (wasMaximized) window.unmaximize();
      saved = {
        bounds: window.getBounds(),
        minimumSize: window.getMinimumSize(),
        wasMaximized
      };
      savedWindow = window;
      // Minimum sizes are window sizes; allow the frame on top of the mini content.
      const frame = window.getBounds();
      const content = window.getContentBounds();
      window.setMinimumSize(
        MINI_MIN_CONTENT_WIDTH + Math.max(0, frame.width - content.width),
        MINI_MIN_CONTENT_HEIGHT + Math.max(0, frame.height - content.height)
      );
      placeInCorner(window);
      window.setAspectRatio(16 / 9);
    }
    window.setAlwaysOnTop(true, 'floating');
  }

  function disable(window) {
    window.setAlwaysOnTop(false);
    if (!saved || savedWindow !== window) {
      saved = null;
      savedWindow = null;
      return;
    }
    const restore = saved;
    saved = null;
    savedWindow = null;
    window.setAspectRatio(0);
    window.setMinimumSize(restore.minimumSize[0], restore.minimumSize[1]);
    window.setBounds(restore.bounds);
    if (restore.wasMaximized) window.maximize();
  }

  async function setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Always-on-top state must be a boolean.');
    const window = usableWindow();
    if (!window) return false;
    if (enabled) await enable(window);
    else disable(window);
    return window.isAlwaysOnTop();
  }

  return {
    isMini: () => Boolean(saved && savedWindow === usableWindow()),
    // Forget saved bounds when the window goes away.
    reset() {
      saved = null;
      savedWindow = null;
    },
    setEnabled
  };
}

module.exports = {
  MINI_CONTENT_HEIGHT,
  MINI_CONTENT_WIDTH,
  createMiniPlayerController
};
