// The workshop has a fixed camera. Sculpt the heads, paws and tools as volumes
// in the camera's coordinate system (1536 × 1024). Project the illustrated felt
// onto their skins once, in the bind pose. During playback only joints rotate.
// The table, shoulders and contact shadows stay put on the matching backplate.
import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  OrthographicCamera,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';

const width = 1536,
  height = 1024;

// Horizontal cross sections of the puppet sculpts, in [row, left, right, depth].
// Positive z points towards the viewer. The rows wrap around the back of each head.
const faces = [
  [
    [154, 741, 912, 0],
    [191, 669, 946, 68],
    [247, 621, 915, 113],
    [302, 591, 929, 145],
    [354, 599, 925, 158],
    [391, 618, 912, 146],
    [418, 641, 880, 128],
    [448, 676, 845, 93],
    [472, 734, 813, 0],
  ],
  [
    [224, 285, 434, 0],
    [248, 177, 456, 58],
    [298, 128, 476, 113],
    [343, 113, 502, 137],
    [390, 142, 498, 144],
    [438, 171, 484, 135],
    [474, 211, 418, 100],
    [505, 260, 385, 60],
    [522, 303, 353, 0],
  ],
  [
    [218, 1188, 1268, 0],
    [264, 1128, 1326, 90],
    [316, 1104, 1379, 127],
    [362, 1076, 1387, 147],
    [398, 1040, 1395, 151],
    [448, 1009, 1374, 142],
    [505, 990, 1320, 118],
    [535, 984, 1196, 68],
    [559, 999, 1060, 0],
  ],
];

// Eye sockets in the neutral pose. The last coordinate is the roll of the
// individual socket, so two eyes can converge while the head is tilted.
const sockets = [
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

function shell(rows, anchor, atlas, soft, lens) {
  const position = [],
    uv = [],
    edges = [],
    indices = [];
  const slices = 56;
  for (let j = 0; j < rows.length; j++) {
    const [y, left, right, depth] = rows[j];
    for (let i = 0; i <= slices; i++) {
      const t = (i / slices) * Math.PI * 2;
      const x = (left + right) / 2 + (right - left) * 0.5 * Math.cos(t);
      position.push(x - anchor.x, -y - anchor.y, depth * Math.sin(t));
      uv.push(x / width, 1 - y / height);
      // A soft fabric seam where the moving part tucks into its fixed backing.
      edges.push(Math.min(y - rows[0][0], rows.at(-1)[0] - y, x - left, right - x));
      if (j && i) {
        const a = j * (slices + 1) + i;
        indices.push(a - slices - 2, a, a - 1, a, a - slices - 2, a - slices - 1);
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(position, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.setAttribute('edge', new Float32BufferAttribute(edges, 1));
  geo.setIndex(indices);
  const surface = new ShaderMaterial({
    defines: lens ? { LENS: 1 } : {},
    uniforms: { atlas: { value: atlas }, feather: { value: soft } },
    transparent: true,
    vertexShader: `
      attribute float edge;
      varying vec2 coord;
      varying float seam;
      void main() {
        coord = uv;
        seam = edge;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec2 coord;
      varying float seam;
      uniform float feather;
      uniform sampler2D atlas;
      void main() {
        #ifdef LENS
          // The eye stays visible through the glass as the brass rim tilts.
          if (length((coord-vec2(1222./1536.,1.-460./1024.))*vec2(1536.,1075.)) < 78.) discard;
        #endif
        gl_FragColor = vec4(texture2D(atlas,coord).rgb, smoothstep(0.,feather,seam));
        #include <colorspace_fragment>
      }`,
  });
  return new Mesh(geo, surface);
}

// A glass pupil on a felt eyeball. The gaze is a direction in each socket's
// local coordinate frame. Spherical clipping keeps pupils inside the rim,
// including the foreshortened eyes seen through the glasses and loupe.
function eye([x, y, rx, ry, angle], head, atlas, role) {
  const direction = new Vector3(0, 0, 1);
  const lid = { value: 0 };
  const fabric = [
    [650, 344],
    [242, 356],
    [1230, 285],
  ][role];
  const material = new ShaderMaterial({
    uniforms: {
      direction: { value: direction },
      lid,
      atlas: { value: atlas },
      cloth: { value: new Vector2(fabric[0] / width, 1 - fabric[1] / height) },
      shade: { value: x > 1200 ? 0.68 : x < 500 ? 0.81 : 1 },
    },
    vertexShader: `
      varying vec3 local;
      void main(){
        local = normal;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec3 local;
      uniform vec3 direction;
      uniform float lid, shade;
      uniform sampler2D atlas;
      uniform vec2 cloth;
      void main(){
        vec3 n = normalize(local);
        vec2 point = n.xy;
        vec3 fiber = texture2D(atlas, cloth + point*vec2(.016,.022)).rgb;
        float grain = (.87 + .26 * fract(sin(dot(floor(point*100.), vec2(41.47,87.29)))*917.5));
        float light = clamp(.64 + .14*n.y - .19*n.x + .3*n.z, .18, 1.24);
        float socket = smoothstep(0.,.74,n.z);
        vec3 white = vec3(.99,.605,.334) * grain * light * (.38 + .62*socket) * shade;
        float eye = dot(n,direction);
        float iris = smoothstep(.837,.858,eye);
        float gleam = pow(max(0.,dot(n,normalize(direction+vec3(.14,.28,.05)))),385.);
        vec3 pupil = (vec3(.008,.003,.002) + vec3(.017,.009,.006)*max(.0,n.y+.16))*grain;
        pupil += vec3(.16,.109,.075)*gleam*grain;
        float fold = -.15+.18*point.x*point.x;
        float shut = smoothstep(.0,.055,abs(point.y-fold)-(1.2*(1.-lid)));
        vec3 felt = fiber*(.66+.3*socket)*smoothstep(0.,.13,abs(point.y-fold));
        gl_FragColor=vec4(mix(mix(white,pupil,iris),felt,shut),1.);
        #include <colorspace_fragment>
      }`,
  });
  const ball = new Mesh(new SphereGeometry(1, 48, 32), material);
  ball.position.set(x - head.position.x, -y - head.position.y, 164);
  ball.rotation.z = -angle;
  ball.scale.set(rx, ry, 23);
  head.add(ball);
  return (gaze, blink) => {
    // Limit angular excursion to keep both pupils inside their sockets.
    const dx = (gaze.x - x) / Math.hypot(gaze.x - x, 360);
    const dy = (y - gaze.y) / Math.hypot(gaze.y - y, 390);
    const c = Math.cos(angle),
      s = Math.sin(angle);
    direction.set((dx * c - dy * s) * 0.91, (dx * s + dy * c) * 0.92, 1).normalize();
    lid.value = blink;
  };
}

function joint(scene, atlas, rows, x, y, z, feather, lens = false) {
  const part = new Group();
  part.position.set(x, -y, z);
  part.add(shell(rows, part.position, atlas, feather, lens));
  scene.add(part);
  return part;
}

function puppet(scene, atlas, i) {
  const [x, y] = [
    [759, 360],
    [315, 387],
    [1221, 410],
  ][i];
  const head = joint(scene, atlas, faces[i], x, y, 0, 46);
  const eyes = sockets[i].map((data) => eye(data, head, atlas, i));
  let attention = 0;
  return (gaze, pose, dt, now, target) => {
    const selected = (target.hover >= 0 ? target.hover : target.role) === i;
    const change = Number(selected) - attention;
    attention += change * (1 - Math.exp(-dt * 8));
    const dx = (pose.x - x) / Math.hypot(pose.x - x, 460);
    const dy = (pose.y - y) / Math.hypot(pose.y - y, 480);
    // Each face turns independently. The seated bodies are supported by the desk.
    head.rotation.set(0.041 * dy, 0.057 * dx, (i === 1 ? 1 : -1) * 0.025 * attention);
    head.position.y = -y + attention * 3.6;
    const elapsed = now - target.blink - [0, 480, 1080][i];
    const blink = Math.max(0, 1 - Math.abs(elapsed - 105) / 105);
    eyes.forEach((look) => look(gaze, blink));
    return Math.abs(change) > 0.004;
  };
}

export function buildScene(canvas, gl, picture) {
  const renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true });
  const scene = new Scene();
  const camera = new OrthographicCamera(0, width, 0, -height, 0.1, 1800);
  camera.position.z = 900;
  const atlas = new Texture(picture);
  atlas.colorSpace = SRGBColorSpace;
  atlas.needsUpdate = true;
  const puppets = [0, 1, 2].map((i) => puppet(scene, atlas, i));
  const pencil = joint(
    scene,
    atlas,
    [
      [450, 585, 613, 0],
      [475, 569, 633, 18],
      [513, 589, 659, 26],
      [542, 567, 681, 41],
      [583, 539, 710, 59],
      [624, 530, 721, 58],
      [660, 543, 735, 32],
      [689, 697, 744, 0],
    ],
    722,
    687,
    210,
    22,
  );
  const loupe = joint(
    scene,
    atlas,
    [
      [355, 1175, 1269, 0],
      [374, 1147, 1282, 19],
      [427, 1110, 1331, 35],
      [484, 1112, 1332, 37],
      [531, 1134, 1327, 26],
      [567, 1225, 1344, 0],
    ],
    1312,
    556,
    206,
    16,
    true,
  );
  const gaze = new Vector2(810, 712),
    pose = gaze.clone();
  let time = 0;
  return {
    render(now, target) {
      const dt = Math.max(0.008, Math.min(0.055, (now - time) / 1000));
      time = now;
      gaze.lerp(target, 1 - Math.exp(-dt * 20));
      pose.lerp(gaze, 1 - Math.exp(-dt * 7));
      let moving = pose.distanceToSquared(target) > 0.3;
      for (const act of puppets) moving = act(gaze, pose, dt, now, target) || moving;
      pencil.rotation.z = 0.014 * Math.tanh((pose.x - 750) / 430);
      loupe.rotation.z = -0.009 * Math.tanh((pose.y - 510) / 340);
      const resolution = Math.min(1.75, devicePixelRatio, 1720 / canvas.clientWidth);
      const w = Math.round(canvas.clientWidth * resolution),
        h = Math.round(canvas.clientHeight * resolution);
      if (w && h && (canvas.width !== w || canvas.height !== h)) renderer.setSize(w, h, false);
      renderer.render(scene, camera);
      return moving || now - target.blink < 1300;
    },
    dispose() {
      scene.traverse((obj) => {
        obj.geometry?.dispose();
        obj.material?.dispose();
      });
      atlas.dispose();
      renderer.dispose();
    },
  };
}
