// P1-04 · CICLO DE ANIMACIÓN: RAF + watchdog solo mientras la oficina está viva.
export function createLifecycle({ state, draw, advance }) {
  function canAnimate() {
    return state.running && !state.paused && !document.hidden;
  }

  function clearTimers() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
    if (state.watchdog) clearInterval(state.watchdog);
    state.watchdog = 0;
  }

  function loop(ts) {
    state.raf = 0;
    if (!canAnimate()) {
      clearTimers();
      return;
    }
    const dt = Math.min(0.25, Math.max(0, (ts - state.lastTs) / 1000));
    state.lastTs = ts;
    state.lastFrameAt = performance.now();
    advance(dt, true);
    if (canAnimate()) state.raf = requestAnimationFrame(loop);
    else clearTimers();
  }

  function watchdog() {
    if (!canAnimate()) return;
    const now = performance.now();
    if (now - state.lastFrameAt < 250) return;
    const dt = Math.min(0.25, Math.max(0, (now - state.lastTs) / 1000));
    state.lastTs = now;
    advance(dt, true);
  }

  function restart() {
    clearTimers();
    if (!canAnimate()) return;
    state.lastTs = performance.now();
    state.lastFrameAt = state.lastTs;
    state.raf = requestAnimationFrame(loop);
    state.watchdog = setInterval(watchdog, 120);
  }

  function requestDraw() {
    state.dirty = true;
    if (state.running && state.paused && !document.hidden) draw();
  }

  function onVisibility() {
    if (document.hidden) {
      clearTimers();
      return;
    }
    if (!state.running) return;
    if (state.paused) {
      if (state.dirty) draw();
      return;
    }
    restart();
  }

  function setPaused(value) {
    const next = Boolean(value);
    if (state.paused === next) return state.paused;
    state.paused = next;
    state.dirty = true;
    if (next) clearTimers();
    else restart();
    return state.paused;
  }

  document.addEventListener('visibilitychange', onVisibility);

  return {
    start() {
      state.running = true;
      restart();
      if (state.paused && state.dirty && !document.hidden) draw();
    },
    stop() {
      state.running = false;
      clearTimers();
    },
    setPaused,
    togglePause() {
      return setPaused(!state.paused);
    },
    isPaused() {
      return state.paused;
    },
    requestDraw,
  };
}
