// The still is also the texture atlas. The browser decodes it only once.
// Nothing here is needed for the controls or the accessible, motion-free view.
export function watch(stage) {
  const canvas = stage.querySelector('canvas');
  const picture = stage.querySelector('img');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  // Read once, then use the change event. Polling .matches in the draw loop
  // can observe the updated value before the browser delivers the transition.
  let reduced = motion.matches;
  const target = { x: 810, y: 712, role: -1, hover: -1, blink: -Infinity };
  const cancel = new AbortController();
  const options = { passive: true, signal: cancel.signal };
  let view,
    node = null,
    frame,
    blinkTimer,
    resetTimer;
  let visible = false,
    disposed = false,
    pending = false,
    lost = false;

  function active() {
    return visible && !disposed && !lost && !document.hidden && !reduced;
  }
  function draw(now) {
    frame = null;
    if (!active()) return;
    if (view.render(now, target)) request();
    stage.dataset.live = 'true';
  }
  function request() {
    if (active() && view && !frame) frame = requestAnimationFrame(draw);
  }
  function blink() {
    if (!active()) return;
    target.blink = performance.now();
    request();
    blinkTimer = setTimeout(blink, 4600);
  }
  function stopMotion() {
    clearTimeout(blinkTimer);
    clearTimeout(resetTimer);
    cancelAnimationFrame(frame);
    frame = null;
  }
  function reset() {
    clearTimeout(resetTimer);
    target.x = [512, 808, 1112][node ?? 1];
    target.y = 708;
    request();
  }
  async function sync() {
    stopMotion();
    if (!active()) {
      if (reduced || lost) delete stage.dataset.live;
      return;
    }
    if (pending) return;
    if (!view) {
      pending = true;
      try {
        await picture.decode();
        if (!active()) return;
        const gl = canvas.getContext('webgl2', {
          alpha: true,
          antialias: true,
          powerPreference: 'low-power',
          failIfMajorPerformanceCaveat: true,
        });
        if (!gl) return;
        const { buildScene } = await import('./workshop-scene');
        if (!active()) return;
        view = buildScene(canvas, gl, picture);
      } catch {
        // A disabled GPU or an unavailable optional chunk leaves the complete still.
        return;
      } finally {
        pending = false;
      }
    }
    reset();
    blinkTimer = setTimeout(blink, 3300);
  }
  function follow(e) {
    if (!active() || (e.type === 'pointermove' && e.pointerType === 'touch')) return;
    const rect = canvas.getBoundingClientRect();
    target.x = ((e.clientX - rect.x) * 1536) / rect.width;
    target.y = ((e.clientY - rect.top) * 1024) / rect.height;
    clearTimeout(resetTimer);
    resetTimer = setTimeout(reset, 1800);
    request();
  }
  const inView = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  });
  const resize = new ResizeObserver(request);
  stage.addEventListener('pointermove', follow, options);
  stage.addEventListener('pointerdown', follow, options);
  stage.addEventListener('pointerleave', reset, options);
  motion.addEventListener(
    'change',
    (event) => {
      reduced = event.matches;
      sync();
    },
    options,
  );
  document.addEventListener('visibilitychange', sync, options);
  canvas.addEventListener(
    'webglcontextlost',
    (event) => {
      event.preventDefault();
      lost = true;
      sync();
    },
    { signal: cancel.signal },
  );
  canvas.addEventListener(
    'webglcontextrestored',
    () => {
      lost = false;
      sync();
    },
    options,
  );
  resize.observe(canvas);
  inView.observe(stage);
  return {
    highlight(role) {
      target.hover = role;
      request();
    },
    lookAt(next, role) {
      node = next;
      target.role = role;
      reset();
    },
    stop() {
      disposed = true;
      stopMotion();
      inView.disconnect();
      resize.disconnect();
      cancel.abort();
      view?.dispose();
    },
  };
}
