// Eye sockets in the neutral pose. The last coordinate is the roll of the
// individual socket, so two eyes can converge while the head is tilted.
export const sockets = [
  [
    [717, 356, 49, 37, 0.61],
    [844, 391, 44, 31, -0.52],
  ],
  [
    [323, 407, 42, 39, 0],
    [444, 365, 24.5, 42, -0.15],
  ],
  [
    [1137, 362, 25, 47, 0.23],
    [1247, 472, 55, 48, 0.63],
  ],
];

export const centers = [
  [759, 360],
  [315, 387],
  [1221, 410],
];

export function eyelid(now, start, i) {
  const elapsed = now - start - [0, 480, 1080][i];
  return Math.max(0, 1 - Math.abs(elapsed - 105) / 105);
}

// Transform the cursor into a unit vector in the tilted eye's coordinate system.
export function gazeVector(gaze, x, y, angle) {
  const dx = (gaze.x - x) / Math.hypot(gaze.x - x, 360);
  const dy = (y - gaze.y) / Math.hypot(gaze.y - y, 390);
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const u = (dx * c - dy * s) * 0.91,
    v = (dx * s + dy * c) * 0.92;
  const length = Math.hypot(u, v, 1);
  return [u / length, v / length, 1 / length];
}

// Keep the still and table fixed. A software renderer draws just six small
// spheres, using the same eye positions, pupil projection and blink as WebGL.
export function buildEyes(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const gaze = { x: 810, y: 712 };
  let previous = 0;
  // Cache the light and felt grain on the eye surface at twice its native size.
  const sphere = document.createElement('canvas');
  sphere.width = sphere.height = 224;
  const paint = sphere.getContext('2d');
  if (!paint) return;
  const pixels = paint.createImageData(224, 224);
  for (let i = 0; i < 224 * 224; i++) {
    const x = ((i % 224) - 112) / 112,
      y = (Math.floor(i / 224) - 112) / 112;
    const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
    const shade = (0.58 + 0.46 * z - 0.08 * x - 0.08 * y) * (0.93 + 0.14 * Math.random());
    pixels.data.set([255 * shade, 207 * shade, 159 * shade, 255], i * 4);
  }
  paint.putImageData(pixels, 0, 0);
  function paintEye([x, y, rx, ry, angle], blink, role) {
    const [u, v, z] = gazeVector(gaze, x, y, angle);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(rx, ry);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = ['#b1521c', '#985f64', '#827850'][role];
    ctx.fillRect(-1, -1, 2, 2);
    if (blink > 0) {
      ctx.beginPath();
      ctx.rect(-1, -1 + blink, 2, 2 * (1 - blink));
      ctx.clip();
    }
    ctx.drawImage(sphere, -1, -1, 2, 2);
    // Orthographic projection of a circular pupil on the sphere.
    ctx.translate(0.84 * u, -0.84 * v);
    ctx.beginPath();
    ctx.ellipse(0, 0, 0.535 * z, 0.535, Math.atan2(-v, u), 0, Math.PI * 2);
    ctx.clip();
    const gloss = ctx.createRadialGradient(0.1, -0.2, 0, 0.1, -0.2, 0.56);
    gloss.addColorStop(0, '#bc9180');
    gloss.addColorStop(0.15, '#654437');
    gloss.addColorStop(0.33, '#321c11');
    gloss.addColorStop(1, '#130907');
    ctx.fillStyle = gloss;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  return {
    render(now, target) {
      const blend = 1 - Math.exp(-Math.min(55, now - previous) * 0.02);
      previous = now;
      gaze.x += (target.x - gaze.x) * blend;
      gaze.y += (target.y - gaze.y) * blend;
      const scale = Math.min(1.75, devicePixelRatio, 1720 / canvas.clientWidth);
      const w = Math.round(canvas.clientWidth * scale),
        h = Math.round(canvas.clientHeight * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(w / 1536, 0, 0, h / 1024, 0, 0);
      ctx.clearRect(0, 0, 1536, 1024);
      sockets.forEach((pair, role) => {
        const blink = eyelid(now, target.blink, role);
        pair.forEach((eye) => paintEye(eye, blink, role));
      });
      return Math.hypot(target.x - gaze.x, target.y - gaze.y) > 0.25 || now - target.blink < 1300;
    },
  };
}
