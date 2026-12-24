import { buildEyes, centers } from './workshop-gaze';

export function watch(stage) {
  const canvas = stage.querySelector('.workshopGL');
  const picture = stage.querySelector('img');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = motion.matches;
  const target = { x: 808, y: 708, hover: -1, blink: -Infinity };
  const cancel = new AbortController();
  const options = { passive: true, signal: cancel.signal };
  let scene, eyes, pointer, frame, blinkTimer, resetTimer;
  let visible = null,
    disposed = false,
    started = false,
    lost = false;

  function active() {
    return visible && !disposed && !document.hidden && !reduced;
  }
  function draw(now) {
    frame = null;
    if (!active()) return;
    if (pointer) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      target.x = ((pointer.x - rect.left) * 1536) / rect.width;
      target.y = ((pointer.y - rect.top) * 1024) / rect.height;
      target.hover = centers.findIndex(
        ([x, y]) => Math.hypot((target.x - x) / 198, (target.y - y) / 159) < 1,
      );
    }
    const useGL = scene && !lost;
    const view = useGL ? scene : eyes;
    if (!view) return;
    if (view.render(now, target)) request();
    const renderer = useGL ? 'webgl' : 'eyes';
    if (stage.dataset.renderer !== renderer) stage.dataset.renderer = renderer;
  }
  function request() {
    if (active() && !frame) frame = requestAnimationFrame(draw);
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
    pointer = null;
    target.x = 808;
    target.y = 708;
    target.hover = -1;
    request();
  }
  async function prepare() {
    started = true;
    try {
      await picture.decode();
      if (!active()) {
        started = false;
        return;
      }
      // A canvas cannot switch from WebGL to 2D after a successful getContext.
      // Keep eyes responsive even while Three.js is downloading or the GPU is lost.
      eyes = buildEyes(stage.querySelector('.workshopEyes'));
      request();
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        antialias: true,
        powerPreference: 'low-power',
        failIfMajorPerformanceCaveat: true,
      });
      if (!gl) return;
      const { buildScene } = await import('./workshop-scene');
      if (disposed) return;
      scene = buildScene(canvas, gl, picture);
      request();
    } catch {
      // The software eyes remain active if WebGL or its optional bundle fails.
    }
  }
  function sync() {
    stopMotion();
    if (!active()) {
      delete stage.dataset.renderer;
      reset();
      return;
    }
    if (!started) void prepare();
    request();
    blinkTimer = setTimeout(blink, 3300);
  }
  function follow(e) {
    if (disposed || reduced || document.hidden) return;
    if (e.pointerType === 'touch' && (e.type !== 'pointerdown' || !stage.contains(e.target))) return;
    if (visible === false) return;
    pointer = { x: e.clientX, y: e.clientY };
    clearTimeout(resetTimer);
    if (e.pointerType === 'touch') resetTimer = setTimeout(reset, 1800);
    request();
  }
  const inView = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  });
  const resize = new ResizeObserver(request);
  window.addEventListener('pointermove', follow, options);
  stage.addEventListener('pointerdown', follow, options);
  document.documentElement.addEventListener(
    'pointerleave',
    (e) => {
      if (e.pointerType !== 'touch') reset();
    },
    options,
  );
  window.addEventListener('blur', reset, options);
  window.addEventListener('scroll', request, options);
  motion.addEventListener(
    'change',
    (e) => {
      reduced = e.matches;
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
      request();
    },
    { signal: cancel.signal },
  );
  canvas.addEventListener(
    'webglcontextrestored',
    () => {
      lost = false;
      request();
    },
    options,
  );
  resize.observe(canvas);
  inView.observe(stage);
  return {
    stop() {
      disposed = true;
      stopMotion();
      inView.disconnect();
      resize.disconnect();
      cancel.abort();
      scene?.dispose();
    },
  };
}
