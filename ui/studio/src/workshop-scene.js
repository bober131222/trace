// Loaded only while the public workshop is on screen. Dimensions are in stage units.
import {
  WebGLRenderer,
  Scene,
  OrthographicCamera,
  Group,
  Mesh,
  MeshPhongMaterial,
  MeshBasicMaterial,
  BufferGeometry,
  Float32BufferAttribute,
  Vector3,
  ShaderMaterial,
  Color,
  DoubleSide,
  SphereGeometry,
  CylinderGeometry,
  TorusGeometry,
  CatmullRomCurve3,
  TubeGeometry,
  DirectionalLight,
  HemisphereLight,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

function part(parent, object, x = 0, y = 0, z = 0) {
  parent.add(object);
  object.position.set(x, y, z);
  return object;
}
function solid(color, shine = 22) {
  return new MeshPhongMaterial({ color, shininess: shine, specular: 0x49332b });
}
function shape(parent, geometry, mat, ...pos) {
  return part(parent, new Mesh(geometry, mat), ...pos);
}
function sphere(parent, mat, [a, b, c], ...pos) {
  const mesh = shape(parent, new SphereGeometry(1, 28, 18), mat, ...pos);
  mesh.scale.set(a, b, c);
  return mesh;
}
function curve(parent, mat, radius, ...points) {
  const path = new CatmullRomCurve3(points.map(([x, y, z]) => new Vector3(x, y, z)));
  return shape(parent, new TubeGeometry(path, 16, radius, 8), mat);
}

// The body and its short, individually angled wool fibres share a lighting model.
// Light and fibre colour vary across the surface even when the scene is stationary.
function wool(tint, sun) {
  return new ShaderMaterial({
    uniforms: { tint: { value: new Color(tint) }, sun: { value: sun } },
    side: DoubleSide,
    vertexShader: `
    varying vec3 n;
    varying vec3 point;
    void main(){
      n=normalMatrix*normal;
      point=position;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    }`,
    fragmentShader: `
    uniform vec3 tint,sun;
    varying vec3 n,point;
    float hash(vec3 p){
      vec3 a=fract(p*vec3(.1031,.1030,.0973));
      a+=dot(a,a.yxz+33.33);
      return fract((a.x+a.y)*a.z);
    }
    void main(){
      vec3 N=normalize(n);
      float rim=pow(1.-abs(N.z),2.5);
      float diffuse=max(0.,dot(N,normalize(sun)));
      float fleck=.77+.50*hash(floor(point*171.));
      vec3 bounce=vec3(.29,.215,.21)+N.y*.16;
      vec3 lit=tint*(bounce+vec3(1.,.91,.81)*diffuse*.92);
      lit+=rim*(vec3(1.,.76,.49)*smoothstep(-.4,.95,N.x+N.y)*1.45+tint*.38);
      lit+=pow(max(0.,dot(N,normalize(vec3(-.72,.8,.25)))),4.)*.2;
      gl_FragColor=vec4(lit*fleck,1.);
      #include <colorspace_fragment>
    }`,
  });
}

// Sample the actual triangles, so the tuft roots stay attached to rounded corners.
function fuzz(body, count, seed) {
  const g = body.geometry,
    v = g.attributes.position,
    n = g.attributes.normal;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const position = [],
    normal = [];
  const point = new Vector3(),
    dir = new Vector3(),
    tmp = new Vector3();
  for (let i = 0; i < count; i++) {
    const face = Math.floor((rand() * (g.index?.count ?? v.count)) / 3) * 3;
    const a = Math.sqrt(rand()),
      b = rand();
    point.set(0, 0, 0);
    dir.set(0, 0, 0);
    for (let k = 0; k < 3; k++) {
      const index = g.index ? g.index.getX(face + k) : face + k;
      const weight = k === 0 ? 1 - a : k === 1 ? a * (1 - b) : a * b;
      point.addScaledVector(tmp.fromBufferAttribute(v, index), weight);
      dir.addScaledVector(tmp.fromBufferAttribute(n, index), weight);
    }
    if (dir.z < -0.5) continue;
    dir.normalize();
    const length = 0.018 + rand() * 0.051;
    const tip = tmp.copy(point).addScaledVector(dir, length);
    tip.x += rand() * 0.062 - 0.031;
    tip.y += rand() * 0.049 - 0.035;
    const dx = 0.007 + rand() * 0.008;
    position.push(
      point.x - dx,
      point.y + dx,
      point.z,
      point.x + dx,
      point.y - dx,
      point.z,
      tip.x,
      tip.y,
      tip.z,
    );
    for (let j = 0; j < 3; j++) normal.push(dir.x, dir.y, dir.z);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(position, 3));
  geo.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  shape(body, geo, body.material);
}

const orange = 0xff713b,
  mint = 0x75d5ba,
  lavender = 0xb9a0ee;
function character(scene, index, sun) {
  const architect = index === 0,
    dev = index === 1;
  const root = part(scene, new Group(), [0, -2.62, 2.63][index], 0, architect ? 1 : 0);
  const head = part(root, new Group());
  const coat = wool([orange, lavender, mint][index], sun);
  const black = solid(0x291822, 55),
    glint = new MeshBasicMaterial({ color: 0xfff9ea });
  const body = dev
    ? shape(head, new RoundedBoxGeometry(2.26, 2.14, 1.8, 6, 0.49), coat)
    : sphere(head, coat, architect ? [1.32, 1.21, 1.11] : [1.2, 1.08, 1.05], 0, 0, 0);
  fuzz(body, 9500, 447 + index);
  const eyes = [];
  for (const sign of [-1, 1]) {
    sphere(head, coat, [0.265, 0.23, 0.33], sign * 0.58, architect ? -1.15 : -1.04, 0.21);
    const eye = part(head, new Group(), sign * 0.405, 0.105, dev ? 0.905 : architect ? 1.06 : 1);
    sphere(eye, black, [0.112, 0.167, 0.09], 0, 0, 0);
    sphere(eye, glint, [0.029, 0.035, 0.02], -0.03, 0.073, 0.075);
    eyes.push(eye);
    if (dev) {
      shape(head, new TorusGeometry(0.334, 0.032, 10, 48), black, sign * 0.445, 0.102, 1.06);
      curve(
        head,
        black,
        0.03,
        [sign * 0.77, 0.125, 1.05],
        [sign * 1.12, 0.14, 0.82],
        [sign * 1.155, 0.1, 0.01],
      );
    } else if (architect) {
      const ear = sphere(head, coat, [0.3, 0.42, 0.29], sign * 0.827, 0.84, 0.04);
      ear.rotation.z = -sign * 0.51;
      sphere(ear, wool(0xdb512b, sun), [0.58, 0.6, 0.24], 0, 0.04, 0.77);
    } else {
      const ear = sphere(head, coat, [0.295, 0.685, 0.34], sign * 1.06, 0.36, 0.33);
      ear.rotation.z = sign * 0.54;
      fuzz(ear, 1100, 24 + sign);
    }
  }
  if (dev) curve(head, black, 0.035, [-0.12, 0.14, 1.06], [0, 0.175, 1.075], [0.12, 0.14, 1.06]);
  if (architect) {
    for (let j = 0; j < 3; j++) {
      curve(
        head,
        coat,
        0.096 - j * 0.012,
        [-0.33 + j * 0.12, 1.12, 0.22],
        [0.06 + j * 0.105, 1.43 - j * 0.04, 0.17],
        [0.36 + j * 0.1, 1.32 - j * 0.04, 0.2],
        [0.41 + j * 0.095, 1.14, 0.2],
      );
    }
  }
  const tool = part(root, new Group(), dev ? -0.07 : architect ? 1.03 : 0.7, -0.91, 2.37);
  const metal = solid(0xe69449, 52),
    ivory = solid(0xffedc9);
  if (architect) {
    tool.rotation.z = -0.49;
    shape(tool, new CylinderGeometry(0.085, 0.085, 1.25, 8), solid(0xffb637), 0, 0.28, 0);
    shape(tool, new CylinderGeometry(0.09, 0.09, 0.13, 20), ivory, 0, 0.922, 0);
    shape(tool, new CylinderGeometry(0.086, 0.086, 0.16, 20), solid(0xf18179), 0, 1.046, 0);
    shape(tool, new CylinderGeometry(0.082, 0.012, 0.245, 10), ivory, 0, -0.46, 0);
    shape(tool, new CylinderGeometry(0.036, 0, 0.103, 12), black, 0, -0.563, 0);
    sphere(tool, coat, [0.22, 0.19, 0.19], -0.135, 0.25, 0.07);
    const blocks = part(root, new Group(), -1.11, -1, 1.88);
    blocks.rotation.set(0.3, 0.52, 0);
    for (const [x, y, t] of [
      [0, 0, 0xf5daac],
      [-0.48, 0, 0xa992ee],
      [0, 0.475, 0x88d9bb],
    ])
      shape(blocks, new RoundedBoxGeometry(0.45, 0.45, 0.45, 2, 0.07), solid(t), x, y, 0);
  } else if (dev) {
    tool.rotation.set(0.18, -0.34, 0.04);
    shape(tool, new RoundedBoxGeometry(1.47, 0.84, 0.13, 3, 0.09), solid(0x564f68));
    shape(tool, new RoundedBoxGeometry(1.52, 0.102, 0.83, 2, 0.045), solid(0xc3b9c9), 0, -0.42, -0.33);
    sphere(tool, ivory, [0.103, 0.103, 0.015], 0, 0, 0.071);
    sphere(root, coat, [0.193, 0.207, 0.19], -1, -0.715, 0.86);
  } else {
    shape(tool, new TorusGeometry(0.404, 0.058, 12, 52), metal, 0, 0.39, 0);
    shape(tool, new CylinderGeometry(0.068, 0.095, 0.64, 10), solid(0x563526), 0, -0.325, 0);
    const glass = solid(0xaddee5, 75);
    glass.transparent = true;
    glass.opacity = 0.18;
    sphere(tool, glass, [0.4, 0.4, 0.06], 0, 0.39, 0);
    curve(tool, glint, 0.021, [-0.305, 0.48, 0.05], [-0.246, 0.58, 0.05], [-0.17, 0.636, 0.05]);
    sphere(tool, coat, [0.207, 0.185, 0.16], 0.087, -0.32, 0.08);
  }
  let lift = 0;
  return function pose(x, y, focus, dt, blink) {
    const goal = focus === index ? 1 : 0;
    lift += (goal - lift) * (1 - Math.exp(-dt * 13));
    root.position.y = (architect ? -0.072 : -0.19) + 0.2 * lift;
    root.scale.setScalar((architect ? 1 : 0.957) + lift * 0.066);
    head.rotation.set(
      -y * 0.16 + lift * 0.07,
      x * 0.21 + (dev ? 0.135 : architect ? 0 : -0.13),
      [0.035, 0.13, -0.101][index] + x * 0.055 + lift * (dev ? -0.18 : 0.108),
    );
    for (const eye of eyes) eye.scale.y = 1 - blink * 0.965;
    if (dev) tool.rotation.y = -0.34 + x * 0.18 + lift * 0.27;
    else if (architect) tool.rotation.z = -0.49 + x * 0.12 + lift * 0.4;
    else {
      tool.position.x = 0.72 - lift * 0.34 + x * 0.145;
      tool.position.y = -0.86 + lift * 0.78 + y * 0.1;
      tool.rotation.z = -0.56 + lift * 0.54;
    }
    return Math.abs(lift - goal) > 0.002;
  };
}

export function buildScene(canvas, gl) {
  const renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true });
  const scene = new Scene();
  const camera = new OrthographicCamera(-4.8, 4.8, 1.88, -1.88, 0.1, 30);
  camera.position.set(0, 0, 10);
  const sun = new Vector3(-0.4, 0.75, 0.9);
  const key = part(scene, new DirectionalLight(0xfff6e5, 2.45), -3, 5, 4);
  scene.add(new HemisphereLight(0xfff6fa, 0xd19388, 1.55));
  const pose = [0, 1, 2].map((i) => character(scene, i, sun));
  let x = 0,
    y = 0,
    time = 0;
  return {
    draw(now, target) {
      const dt = Math.max(0.012, Math.min(0.06, (now - time) / 1000));
      time = now;
      const follow = 1 - Math.exp(-dt * 11);
      x += (target.x - x) * follow;
      y += (target.y - y) * follow;
      key.position.x = -3 + x * 4;
      sun.x = -0.42 + x * 0.85;
      sun.y = 0.75 + y * 0.45;
      let moving = Math.abs(target.x - x) + Math.abs(target.y - y) > 0.004;
      pose.forEach((act, i) => {
        const blink = Math.max(0, 1 - Math.abs(now - target.blink - i * 70 - 90) / 90);
        moving = act(x, y, target.focus, dt, blink) || moving;
      });
      const { width, height } = canvas.getBoundingClientRect();
      const resolution = Math.min(devicePixelRatio, 1.8, 1120 / width);
      const w = Math.round(width * resolution),
        h = Math.round(height * resolution);
      if (w && h && (canvas.width !== w || canvas.height !== h)) renderer.setSize(w, h, false);
      renderer.render(scene, camera);
      return moving || now - target.blink < 350;
    },
    dispose() {
      scene.traverse((o) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
      renderer.dispose();
    },
  };
}
