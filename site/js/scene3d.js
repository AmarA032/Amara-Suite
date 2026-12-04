/**
 * Amara Suite — Three.js Cinema Engine ("Studio Monolith" + 3D Horizon)
 * One single physical hero object rendered with ACES Filmic tone mapping,
 * chamfered anodized titanium geometry, optical glass screen crossfade shader,
 * 3D Fresnel Horizon planet limb, and physics-damped scroll Z-axis camera flight.
 */
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const SCREEN_VS = `
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vPosW;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPosW = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SCREEN_FS = `
precision highp float;
uniform sampler2D u_tex0;
uniform sampler2D u_tex1;
uniform sampler2D u_tex2;
uniform float u_mix;      // 0.0 = tex0, 1.0 = tex1, 2.0 = tex2
uniform float u_dim;      // 0..1 dimming behind text-heavy chapter 04
uniform vec3 u_lightDir;

varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vPosW;

vec3 sampleScreen(float idx, vec2 uv) {
  vec3 c0 = texture2D(u_tex0, uv).rgb;
  vec3 c1 = texture2D(u_tex1, uv).rgb;
  vec3 c2 = texture2D(u_tex2, uv).rgb;
  if (idx <= 1.0) {
    float t = smoothstep(0.24, 0.76, idx);
    return mix(c0, c1, t);
  }
  float t = smoothstep(0.24, 0.76, idx - 1.0);
  return mix(c1, c2, t);
}

void main() {
  vec3 col = sampleScreen(clamp(u_mix, 0.0, 2.0), vUv);

  // Optical glass specular sheen + subtle Fresnel rim
  vec3 V = normalize(cameraPosition - vPosW);
  vec3 N = normalize(vNormalW);
  vec3 L = normalize(u_lightDir);
  vec3 H = normalize(V + L);

  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.2);
  float spec = pow(max(dot(N, H), 0.0), 64.0);
  float sweep = smoothstep(0.35, 0.95, dot(vUv - 0.5, normalize(vec2(0.75, 0.45))) + 0.5) * 0.035;

  col = col * (1.0 - 0.48 * u_dim);
  col += vec3(0.95, 0.92, 0.88) * (fresnel * 0.14 + spec * 0.18 + sweep);

  // Subtle corner vignette for physical laminated glass depth
  vec2 edge = abs(vUv - 0.5) * 2.0;
  float vig = 1.0 - smoothstep(0.86, 1.04, max(edge.x, edge.y)) * 0.22;
  col *= vig;

  gl_FragColor = vec4(col, 1.0);
}
`;

const HORIZON_VS = `
varying vec3 vNormalW;
varying vec3 vPosW;
varying vec3 vLocal;
void main() {
  vLocal = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPosW = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const HORIZON_FS = `
precision highp float;
uniform float u_time;
uniform float u_warmShift;

varying vec3 vNormalW;
varying vec3 vPosW;
varying vec3 vLocal;

void main() {
  vec3 V = normalize(cameraPosition - vPosW);
  vec3 N = normalize(vNormalW);
  float ndv = clamp(dot(N, V), 0.0, 1.0);

  // Razor-sharp outer limb + soft deep inner melt (Amara Ufuk signature)
  float rimTight = pow(1.0 - ndv, 7.5);
  float rimWide = pow(1.0 - ndv, 2.8);
  float rimCore = pow(1.0 - ndv, 18.0);

  // Warm amber on one arc -> cool sapphire on the opposite arc
  float side = smoothstep(-0.55, 0.55, vLocal.x + 0.18 * sin(u_time * 0.25) + u_warmShift);
  vec3 cool = vec3(0.26, 0.52, 1.0);
  vec3 warm = vec3(1.0, 0.48, 0.16);
  vec3 warmDeep = vec3(0.88, 0.18, 0.08);
  vec3 whiteHot = vec3(1.0, 0.97, 0.92);

  vec3 limbCol = mix(cool, warm, side);
  vec3 deepCol = mix(vec3(0.08, 0.22, 0.78), warmDeep, side);

  // Keep brightest glow on the upper horizon arc
  float upperMask = smoothstep(-0.15, 0.65, vLocal.y);
  vec3 col = vec3(0.015, 0.016, 0.020);
  col += deepCol * rimWide * 0.48 * upperMask;
  col += limbCol * rimTight * 1.65 * upperMask;
  col += whiteHot * rimCore * 1.45 * upperMask;

  // Soft tone compression so highlight never clips flat
  col = vec3(1.0) - exp(-col * 1.15);
  gl_FragColor = vec4(col, 1.0);
}
`;

function createBrushedTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) {
    const v = 114 + Math.floor(Math.sin(y * 1.7) * 10 + (Math.random() - 0.5) * 26);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(0, y, 256, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

function createBackplateTexture() {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 640;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#0e1015";
  ctx.fillRect(0, 0, 1024, 640);
  ctx.strokeStyle = "rgba(242, 239, 233, 0.09)";
  ctx.lineWidth = 2;
  ctx.strokeRect(42, 42, 940, 556);

  ctx.fillStyle = "rgba(242, 239, 233, 0.45)";
  ctx.font = "600 56px Georgia, serif";
  ctx.textAlign = "center";
  ctx.fillText("AMARA SUITE", 512, 315);

  ctx.fillStyle = "rgba(181, 177, 168, 0.35)";
  ctx.font = "500 20px monospace";
  ctx.fillText("OFFLINE STUDIO  ·  GNU GPL V3.0  ·  3.0.0", 512, 365);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(t) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

// 5-chapter camera & monolith storyboard keyframes (desktop, tablet & portrait-phone adaptive)
function sampleStoryboard(p, isMobile, aspect) {
  const zFit = isMobile ? Math.min(1.62, Math.max(1.0, 0.80 / Math.max(0.42, aspect || 0.75))) : 1.0;
  const yLift = isMobile && aspect < 0.65 ? 0.55 : 0.0;

  const frames = isMobile
    ? [
        // 01 Opening (full monolith + Horizon limb clearly visible above lower text)
        { cam: [0.0, 0.15, 5.45 * zFit], look: [0.0, -0.15, 0.0], pos: [0.0, 0.78 + yLift, 0.0], rot: [0.07, -0.12, 0.0], scr: 0.0, dim: 0.08, warm: 0.12 },
        // 02 Oblique pass (Cut & Trim)
        { cam: [0.42, 0.08, 4.95 * zFit], look: [0.0, -0.12, 0.0], pos: [-0.08, 0.72 + yLift, 0.0], rot: [0.04, 0.24, -0.015], scr: 1.0, dim: 0.08, warm: -0.20 },
        // 03 Opposite edge pass (Magic Eraser)
        { cam: [-0.42, 0.12, 4.90 * zFit], look: [0.0, -0.12, 0.0], pos: [0.08, 0.72 + yLift, 0.0], rot: [0.05, -0.26, 0.015], scr: 2.0, dim: 0.08, warm: 0.30 },
        // 04 Recessed calm behind 27-tool index
        { cam: [0.0, 0.50, 6.8 * zFit], look: [0.0, 0.0, 0.0], pos: [0.0, 0.75, -1.6], rot: [-0.12, 0.06, 0.0], scr: 1.0, dim: 0.76, warm: 0.0 },
        // 05 Symmetrical Finale
        { cam: [0.0, 0.02, 5.35 * zFit], look: [0.0, -0.08, 0.0], pos: [0.0, 0.92 + yLift, 0.0], rot: [0.04, 0.0, 0.0], scr: 0.0, dim: 0.14, warm: 0.14 },
      ]
    : [
        // 01 Opening Wide Shot — Monolith cleanly inside right frame, clear of right chapter rail
        { cam: [0.0, 0.04, 5.45], look: [0.0, 0.0, 0.0], pos: [1.00, 0.02, 0.0], rot: [0.04, -0.25, 0.0], scr: 0.0, dim: 0.0, warm: 0.12 },
        // 02 Z-Axis Oblique Close-Up — Camera dives forward, Monolith sweeps left (Cut & Trim)
        { cam: [0.46, -0.04, 4.25], look: [-0.14, 0.0, 0.0], pos: [-1.14, 0.02, 0.14], rot: [0.03, 0.28, -0.015], scr: 1.0, dim: 0.0, warm: -0.22 },
        // 03 Opposite Macro Edge Pass — Camera arcs left, Monolith glides right (Magic Eraser)
        { cam: [-0.46, 0.08, 4.22], look: [0.14, 0.0, 0.0], pos: [1.10, 0.02, 0.14], rot: [0.05, -0.30, 0.015], scr: 2.0, dim: 0.0, warm: 0.36 },
        // 04 Pulled-Back Overhead Calm — Recessed sculptural silhouette behind 27-tool sheet
        { cam: [0.0, 0.52, 6.45], look: [0.0, -0.10, 0.0], pos: [0.0, 0.28, -1.55], rot: [-0.14, 0.06, 0.0], scr: 1.0, dim: 0.78, warm: 0.0 },
        // 05 Symmetrical Heroic Finale — Monolith hovers above centered finale & Horizon limb
        { cam: [0.0, -0.08, 5.35], look: [0.0, 0.10, 0.0], pos: [0.0, 0.88, -0.20], rot: [0.08, 0.0, 0.0], scr: 0.0, dim: 0.12, warm: 0.16 },
      ];

  const scaled = Math.max(0, Math.min(1, p)) * (frames.length - 1);
  const i0 = Math.min(frames.length - 2, Math.floor(scaled));
  const i1 = i0 + 1;
  const t = smoothstep(scaled - i0);
  const a = frames[i0];
  const b = frames[i1];

  return {
    cam: [lerp(a.cam[0], b.cam[0], t), lerp(a.cam[1], b.cam[1], t), lerp(a.cam[2], b.cam[2], t)],
    look: [lerp(a.look[0], b.look[0], t), lerp(a.look[1], b.look[1], t), lerp(a.look[2], b.look[2], t)],
    pos: [lerp(a.pos[0], b.pos[0], t), lerp(a.pos[1], b.pos[1], t), lerp(a.pos[2], b.pos[2], t)],
    rot: [lerp(a.rot[0], b.rot[0], t), lerp(a.rot[1], b.rot[1], t), lerp(a.rot[2], b.rot[2], t)],
    scr: lerp(a.scr, b.scr, t),
    dim: lerp(a.dim, b.dim, t),
    warm: lerp(a.warm, b.warm, t),
  };
}

export class StudioCinema3D {
  constructor(canvas, onReady) {
    this.canvas = canvas;
    this.onReady = onReady;
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.paused = this.reduced;

    this.scrollTarget = 0;
    this.scrollSmooth = 0;
    this.time = 0;
    this.lastTs = 0;

    // Pointer hover + drag-to-orbit physics inertia
    this.hoverX = 0;
    this.hoverY = 0;
    this.hoverSmoothX = 0;
    this.hoverSmoothY = 0;
    this.dragging = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.dragYaw = 0;
    this.dragPitch = 0;
    this.dragTargetYaw = 0;
    this.dragTargetPitch = 0;

    this.ok = false;
    this.rafId = 0;

    try {
      this._initThree();
      this.ok = true;
      this._bindEvents();
      this.resize();
      this._renderFrame(0.016, true);
      if (!this.paused) this.start();
    } catch (err) {
      console.warn("WebGL 3D unavailable, using static fallback:", err);
      this.canvas.classList.add("webgl-fallback");
    }
    this.onReady?.(this.ok);
  }

  _initThree() {
    const renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x06070a, 1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x06070a, 0.048);
    this.scene = scene;

    // Procedural studio HDRI reflections (zero external HDR download)
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.1, 60);
    camera.position.set(0, 0.06, 4.85);
    this.camera = camera;
    this.camLook = new THREE.Vector3(0, 0, 0);

    // 3-Point Cinema Lighting
    const amb = new THREE.AmbientLight(0xd8dde8, 0.28);
    scene.add(amb);

    this.keyLight = new THREE.DirectionalLight(0xffb57d, 2.35);
    this.keyLight.position.set(4.5, 3.2, 4.2);
    scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x6ea4ff, 1.45);
    this.rimLight.position.set(-4.8, 1.8, -1.5);
    scene.add(this.rimLight);

    this.specPoint = new THREE.PointLight(0xfff1e4, 4.2, 14, 1.8);
    this.specPoint.position.set(1.6, 1.9, 2.8);
    scene.add(this.specPoint);

    // --- HERO OBJECT: Amara Studio Monolith ---
    const monolith = new THREE.Group();
    scene.add(monolith);
    this.monolith = monolith;

    const brushed = createBrushedTexture();
    const chassisGeo = new THREE.ExtrudeGeometry(roundedRectShape(2.74, 1.74, 0.065), {
      depth: 0.064,
      bevelEnabled: true,
      bevelThickness: 0.022,
      bevelSize: 0.022,
      bevelSegments: 5,
      curveSegments: 16,
    });
    chassisGeo.center();

    const chassisMat = new THREE.MeshPhysicalMaterial({
      color: 0x16181f,
      metalness: 0.92,
      roughness: 0.25,
      roughnessMap: brushed,
      bumpMap: brushed,
      bumpScale: 0.0025,
      clearcoat: 0.35,
      clearcoatRoughness: 0.22,
      envMapIntensity: 1.5,
    });
    const chassisMesh = new THREE.Mesh(chassisGeo, chassisMat);
    monolith.add(chassisMesh);

    // Hairline machined warm-titanium chamfer groove around display bezel
    const rimOuter = roundedRectShape(2.626, 1.640, 0.028);
    const rimHole = roundedRectShape(2.606, 1.620, 0.022);
    rimOuter.holes.push(rimHole);
    const rimGeo = new THREE.ShapeGeometry(rimOuter, 12);
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0xa48066,
      metalness: 0.94,
      roughness: 0.24,
      envMapIntensity: 1.6,
    });
    const rimMesh = new THREE.Mesh(rimGeo, rimMat);
    rimMesh.position.z = 0.055;
    monolith.add(rimMesh);

    // Front Optical Display Plane with GPU Crossfade Shader
    const loader = new THREE.TextureLoader();
    const loadTex = (url) => {
      const tx = loader.load(url, () => {
        if (this.paused) this._renderFrame(0.016, true);
      });
      tx.colorSpace = THREE.SRGBColorSpace;
      tx.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      return tx;
    };

    this.screenUniforms = {
      u_tex0: { value: loadTex("assets/shots/01_home.webp") },
      u_tex1: { value: loadTex("assets/shots/05_cut_trim.webp") },
      u_tex2: { value: loadTex("assets/shots/09_magic_eraser.webp") },
      u_mix: { value: 0.0 },
      u_dim: { value: 0.0 },
      u_lightDir: { value: new THREE.Vector3(0.6, 0.5, 0.8) },
    };

    const screenMat = new THREE.ShaderMaterial({
      vertexShader: SCREEN_VS,
      fragmentShader: SCREEN_FS,
      uniforms: this.screenUniforms,
    });
    const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.58, 1.6125), screenMat);
    screenMesh.position.z = 0.0565;
    monolith.add(screenMesh);

    // Rear Anodized Plate (visible when user drags & spins monolith)
    const backMat = new THREE.MeshStandardMaterial({
      map: createBackplateTexture(),
      metalness: 0.72,
      roughness: 0.36,
      envMapIntensity: 1.1,
    });
    const backMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.56, 1.60), backMat);
    backMesh.rotation.y = Math.PI;
    backMesh.position.z = -0.0565;
    monolith.add(backMesh);

    // --- 3D VOLUMETRIC HORIZON PLANET (Amara Ufuk in true Z-depth) ---
    this.horizonUniforms = {
      u_time: { value: 0.0 },
      u_warmShift: { value: 0.12 },
    };
    const horizonMesh = new THREE.Mesh(
      new THREE.SphereGeometry(5.6, 72, 72),
      new THREE.ShaderMaterial({
        vertexShader: HORIZON_VS,
        fragmentShader: HORIZON_FS,
        uniforms: this.horizonUniforms,
      })
    );
    horizonMesh.position.set(0.0, -4.75, -5.2);
    scene.add(horizonMesh);
    this.horizonMesh = horizonMesh;

    // --- 3D DEPTH MICRO-DUST PARTICLES ---
    const dustCount = 110;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      dustPos[i * 3] = (Math.random() - 0.5) * 14;
      dustPos[i * 3 + 1] = (Math.random() - 0.5) * 8;
      dustPos[i * 3 + 2] = -6.5 + Math.random() * 8.5;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
    const dustMat = new THREE.PointsMaterial({
      color: 0xf2efe9,
      size: 0.028,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });
    this.dust = new THREE.Points(dustGeo, dustMat);
    scene.add(this.dust);
  }

  _bindEvents() {
    window.addEventListener("resize", () => {
      this.resize();
      if (this.paused) this._renderFrame(0.016, true);
    }, { passive: true });

    window.addEventListener("pointermove", (e) => {
      const nx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      const ny = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
      this.hoverX = nx;
      this.hoverY = ny;

      if (this.dragging && !this.paused) {
        const dx = (e.clientX - this.dragStartX) / Math.max(240, window.innerWidth * 0.45);
        const dy = (e.clientY - this.dragStartY) / Math.max(240, window.innerHeight * 0.45);
        this.dragTargetYaw = Math.max(-2.6, Math.min(2.6, dx * 2.4));
        this.dragTargetPitch = Math.max(-0.55, Math.min(0.55, dy * 0.9));
      }
    }, { passive: true });

    // Allow grabbing empty background to physically inspect/spin the Monolith!
    window.addEventListener("pointerdown", (e) => {
      if (this.paused) return;
      if (e.target.closest("a, button, input, label, .tools-sheet, header, footer")) return;
      this.dragging = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      document.body.classList.add("is-orbiting");
    });

    const releaseDrag = () => {
      if (!this.dragging) return;
      this.dragging = false;
      this.dragTargetYaw = 0;
      this.dragTargetPitch = 0;
      document.body.classList.remove("is-orbiting");
    };
    window.addEventListener("pointerup", releaseDrag);
    window.addEventListener("pointercancel", releaseDrag);

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.stop();
      else if (!this.paused) this.start();
    });
  }

  setScrollProgress(p) {
    this.scrollTarget = Math.max(0, Math.min(1, p));
    if (this.paused && this.ok) {
      this.scrollSmooth = this.scrollTarget;
      this._renderFrame(0.016, true);
    }
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (this.paused) {
      this.stop();
      this.scrollSmooth = this.scrollTarget;
      this.dragYaw = 0;
      this.dragPitch = 0;
      this._renderFrame(0.016, true);
    } else if (!document.hidden) {
      this.start();
    }
  }

  resize() {
    if (!this.ok) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.isMobile = w < 900;
    this.camera.aspect = w / h;
    this.camera.fov = this.isMobile ? 44 : 36;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  _renderFrame(dt, snap = false) {
    if (!this.ok) return;
    if (!snap) this.time += dt;

    // Physics-like exponential damping (real inertia & weight)
    const kScroll = snap ? 1.0 : 1.0 - Math.exp(-dt * 4.6);
    const kHover = snap ? 1.0 : 1.0 - Math.exp(-dt * 3.8);
    const kDrag = snap ? 1.0 : 1.0 - Math.exp(-dt * (this.dragging ? 9.0 : 3.2));

    this.scrollSmooth += (this.scrollTarget - this.scrollSmooth) * kScroll;
    this.hoverSmoothX += (this.hoverX - this.hoverSmoothX) * kHover;
    this.hoverSmoothY += (this.hoverY - this.hoverSmoothY) * kHover;
    this.dragYaw += (this.dragTargetYaw - this.dragYaw) * kDrag;
    this.dragPitch += (this.dragTargetPitch - this.dragPitch) * kDrag;

    const st = sampleStoryboard(this.scrollSmooth, this.isMobile, this.camera.aspect);

    // Camera flight through true Z-axis depth + subtle cursor parallax
    const parX = this.paused ? 0 : this.hoverSmoothX * 0.14;
    const parY = this.paused ? 0 : -this.hoverSmoothY * 0.08;
    this.camera.position.set(st.cam[0] + parX, st.cam[1] + parY, st.cam[2]);
    this.camLook.set(st.look[0], st.look[1], st.look[2]);
    this.camera.lookAt(this.camLook);

    // Monolith buoyant zero-G float + hover inertia + interactive drag orbit
    const bob = this.paused ? 0 : Math.sin(this.time * 0.85) * 0.032;
    this.monolith.position.set(st.pos[0], st.pos[1] + bob, st.pos[2]);

    const hoverYaw = this.paused ? 0 : this.hoverSmoothX * 0.10;
    const hoverPitch = this.paused ? 0 : this.hoverSmoothY * 0.06;
    this.monolith.rotation.set(
      st.rot[0] + hoverPitch + this.dragPitch,
      st.rot[1] + hoverYaw + this.dragYaw,
      st.rot[2]
    );

    // Light sweeps smoothly across the beveled edge as chapters progress
    const lightAng = this.scrollSmooth * Math.PI * 1.4 + this.hoverSmoothX * 0.5;
    this.specPoint.position.set(
      Math.cos(lightAng) * 2.6,
      1.6 + Math.sin(this.time * 0.4) * 0.3,
      2.6
    );
    this.screenUniforms.u_lightDir.value.copy(this.specPoint.position).normalize();
    this.screenUniforms.u_mix.value = st.scr;
    this.screenUniforms.u_dim.value = st.dim;

    // 3D Horizon sphere subtle parallax & warm shift (elevated slightly on portrait mobile)
    const portraitLift = this.isMobile && this.camera.aspect < 0.65 ? 1.05 : 0.0;
    this.horizonUniforms.u_time.value = this.time;
    this.horizonUniforms.u_warmShift.value = st.warm + this.hoverSmoothX * 0.12;
    this.horizonMesh.position.x = -this.hoverSmoothX * 0.25;
    this.horizonMesh.position.y = -4.75 + portraitLift - this.scrollSmooth * 0.35;

    // Subtle dust drift
    if (!this.paused) {
      this.dust.rotation.y = this.time * 0.012 + this.scrollSmooth * 0.35;
      this.dust.position.y = this.scrollSmooth * 0.6;
    }

    this.renderer.render(this.scene, this.camera);
  }

  start() {
    if (this.rafId || !this.ok || this.paused) return;
    this.lastTs = performance.now();
    const tick = (now) => {
      this.rafId = 0;
      if (this.paused || document.hidden) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
      this.lastTs = now;
      this._renderFrame(dt, false);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }
}
