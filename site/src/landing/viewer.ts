// The 3D model of the collar (system-site.md 2.3). Loaded only after the visitor presses "Открыть 3D-модель": three.js and qamqor.glb are
// separate chunks and are never requested otherwise. The model turns by dragging or with the arrow keys; it is static under reduced motion.
// All three.js types are `any` (no @types/three).
import {
  ACESFilmicToneMapping, BoxGeometry, BufferGeometry, CanvasTexture, Color, DirectionalLight, Float32BufferAttribute,
  Group, HemisphereLight, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PMREMGenerator,
  RepeatWrapping, Scene, SRGBColorSpace, WebGLRenderer,
} from 'three';
import { createStrap } from './strap';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const DEG = Math.PI / 180;
export interface ViewerApi { dispose(): void; rotate(dYaw: number, dPitch: number): void }
export interface ViewerOptions { canvas: HTMLCanvasElement; glb: Promise<ArrayBuffer>; onFirstFrame(): void; onLost(): void; }

function panelTexture(): any {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#0B1B2E';
  g.fillRect(0, 0, 512, 512);
  g.strokeStyle = '#2A4A6A';
  g.lineWidth = 3;
  const n = 6; // decorative cell count
  for (let i = 0; i <= n; i++) {
    const p = 12 + (i * (512 - 24)) / n;
    g.beginPath(); g.moveTo(p, 12); g.lineTo(p, 500); g.stroke();
    g.beginPath(); g.moveTo(12, p); g.lineTo(500, p); g.stroke();
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

function shadowTexture(): any {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(0,0,0,1)');
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  return new CanvasTexture(c);
}


function noiseValues(size: number): Float32Array {
  let s = 0xc0ffee;
  const rnd = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const oct = [8, 16, 32, 64].map((n) => ({ n, g: Float32Array.from({ length: n * n }, rnd) }));
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let v = 0, a = 0.5, norm = 0;
    for (const { n, g } of oct) {
      const fx = (x * n) / size, fy = (y * n) / size, x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const i0 = (y0 % n) * n, i1 = ((y0 + 1) % n) * n, xa = x0 % n, xb = (x0 + 1) % n;
      const top = g[i0 + xa] + (g[i0 + xb] - g[i0 + xa]) * sx, bot = g[i1 + xa] + (g[i1 + xb] - g[i1 + xa]) * sx;
      v += (top + (bot - top) * sy) * a; norm += a; a *= 0.5;
    }
    out[y * size + x] = v / norm;
  }
  return out;
}

/** Grey canvas texture from noise values mapped to [lo, hi] (0..255). */
function noiseTexture(vals: Float32Array, size: number, lo: number, hi: number): any {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const img = g.createImageData(size, size);
  // fBm of 4 octaves clusters around 0.5: stretch to the full range first
  let mn = 1, mx = 0;
  for (const v of vals) { if (v < mn) mn = v; if (v > mx) mx = v; }
  for (let i = 0; i < vals.length; i++) {
    const n = Math.round(lo + ((vals[i] - mn) / (mx - mn || 1)) * (hi - lo));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = n; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** Box-projection UVs: each triangle takes the two axes orthogonal to its dominant normal axis; one tile = 40 mm. */
function boxUV(g: any): void {
  const p = g.attributes.position.array as Float32Array;
  g.computeBoundingBox();
  const unit = g.boundingBox.max.x - g.boundingBox.min.x > 50 ? 1 : 100; // mm per geometry unit (GLB may hold mm or 100 mm units)
  const k = unit / 40;
  const uv = new Float32Array((p.length / 3) * 2);
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    const nx = Math.abs(uy * vz - uz * vy), ny = Math.abs(uz * vx - ux * vz), nz = Math.abs(ux * vy - uy * vx);
    const ax = nx >= ny && nx >= nz ? [1, 2] : ny >= nz ? [0, 2] : [0, 1];
    for (let v = 0; v < 3; v++) { uv[(i / 3 + v) * 2] = p[i + v * 3 + ax[0]] * k; uv[(i / 3 + v) * 2 + 1] = p[i + v * 3 + ax[1]] * k; }
  }
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
}


export async function createViewer(opts: ViewerOptions): Promise<ViewerApi> {
  const { canvas } = opts;
  const renderer = new WebGLRenderer({ canvas, antialias: (window.devicePixelRatio || 1) < 2, alpha: true });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  const scene = new Scene();
  const camera = new PerspectiveCamera(28, 1, 0.1, 40);
  const pmrem = new PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  const envRT = pmrem.fromScene(roomEnv, 0.04);
  roomEnv.dispose();
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.9;
  const key = new DirectionalLight(0xfff4e5, 1.6); key.position.set(-3, 4, 4);
  const fill = new HemisphereLight(0xdfe9e2, 0x8a948c, 0.6);
  scene.add(key, fill);

  const gltf: any = await new GLTFLoader().parseAsync(await opts.glb, '');
  const pivot = new Group();
  const modelRoot: any = gltf.scene;
  pivot.add(modelRoot);
  const noise = noiseValues(256);
  const roughTex = noiseTexture(noise, 256, 158, 209);
  const bumpTex = noiseTexture(noise, 256, 0, 255);
  const bodyMat: any = new MeshPhysicalMaterial({
    color: '#222925', roughness: 1, roughnessMap: roughTex, metalness: 0, clearcoat: 0,
    sheen: 0.35, sheenRoughness: 0.6, sheenColor: new Color('#9DB5A3'), specularIntensity: 0.6, ior: 1.45, bumpMap: bumpTex, bumpScale: 0.25,
  });
  const geoms: any[] = [];
  modelRoot.traverse((o: any) => {
    if (!o.isMesh) return;
    // positions are Int16 (KHR_mesh_quantization): copy to Float32, then creased normals (30 deg)
    const src = o.geometry.attributes.position;
    const arr = new Float32Array(src.count * 3);
    for (let i = 0; i < src.count; i++) { arr[i * 3] = src.getX(i); arr[i * 3 + 1] = src.getY(i); arr[i * 3 + 2] = src.getZ(i); }
    let g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(arr, 3));
    g.setIndex(o.geometry.index);
    g = toCreasedNormals(g, 0.52);
    boxUV(g);
    o.geometry.dispose();
    o.geometry = g;
    o.material = bodyMat;
    geoms.push(g);
  });
  const panelTex = panelTexture();
  const panelSide = new MeshStandardMaterial({ color: '#0B1B2E', roughness: 0.35, metalness: 0.4 });
  const panelTop = new MeshStandardMaterial({ color: '#ffffff', map: panelTex, roughness: 0.35, metalness: 0.4 });
  const panel = new Mesh(new BoxGeometry(0.55, 0.03, 0.55), [panelSide, panelSide, panelTop, panelSide, panelSide, panelSide]);
  const y0 = (88 - 45) * 0.01;
  panel.position.set(-0.2, y0, 0);
  const gps = new Mesh(new PlaneGeometry(0.25, 0.25), new MeshBasicMaterial({ color: '#05100A' }));
  gps.rotation.x = -Math.PI / 2;
  gps.position.set(0.3, y0, 0);
  pivot.add(panel, gps);
  const strap = createStrap(renderer.capabilities.getMaxAnisotropy());
  pivot.add(strap.group);
  scene.add(pivot);
  const shadow = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map: shadowTexture(), transparent: true, opacity: 0.3, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -1.9;
  shadow.scale.set(3.2, 1.4, 1);
  scene.add(shadow);

  let yaw = -28, pitch = 32, W = 0, H = 0, disposed = false, raf = 0, first = true;
  const fit = (): void => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (w === W && h === H) return;
    W = w; H = h;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // the housing is 2.1 wide: fit it with a margin on any aspect
    const half = 2.35, fov = camera.fov * DEG, dist = Math.max(half / Math.tan(fov / 2) / Math.min(1, camera.aspect), half / Math.tan(fov / 2) * 0.9);
    camera.position.set(0, 0, dist + 1);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  };
  const draw = (): void => {
    raf = 0;
    if (disposed) return;
    fit();
    pivot.rotation.set(pitch * DEG, yaw * DEG, 0, 'YXZ');
    pivot.position.y = 1.0;
    renderer.render(scene, camera);
    if (first) { first = false; opts.onFirstFrame(); }
  };
  const want = (): void => { if (!raf && !disposed) raf = requestAnimationFrame(draw); };
  const rotate = (dy: number, dp: number): void => { yaw += dy; pitch = Math.max(-80, Math.min(80, pitch + dp)); want(); };
  // drag to turn (pointer events cover mouse, touch and pen); arrow keys turn it for keyboard users
  let drag: { x: number; y: number } | null = null;
  const down = (e: PointerEvent): void => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); };
  const move = (e: PointerEvent): void => { if (!drag) return; rotate((e.clientX - drag.x) * 0.5, (e.clientY - drag.y) * 0.4); drag = { x: e.clientX, y: e.clientY }; };
  const up = (): void => { drag = null; };
  const key2 = (e: KeyboardEvent): void => {
    const s = e.shiftKey ? 15 : 5;
    const m: Record<string, [number, number]> = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] };
    if (!m[e.key]) return;
    e.preventDefault(); rotate(m[e.key][0], m[e.key][1]);
  };
  canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('keydown', key2);
  const onLost = (e: Event): void => { e.preventDefault(); opts.onLost(); };
  canvas.addEventListener('webglcontextlost', onLost);
  const ro = new ResizeObserver(want); ro.observe(canvas);
  want();
  return {
    rotate,
    dispose(): void {
      disposed = true; cancelAnimationFrame(raf); ro.disconnect();
      canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('keydown', key2); canvas.removeEventListener('webglcontextlost', onLost);
      geoms.forEach((g) => g.dispose()); strap.dispose(); envRT.dispose(); pmrem.dispose(); renderer.dispose();
    },
  };
}
