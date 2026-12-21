"use strict";
(() => {
  const el = id => document.getElementById(id);
  const stage = el("stage");
  const canvas = el("universe");
  const overlay = el("overlay");
  const octx = overlay.getContext("2d");
  const memCanvas = el("memory-canvas");
  const mctx = memCanvas.getContext("2d");

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const mix = (a, b, p) => a + (b - a) * p;
  const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  const easeOut = p => 1 - Math.pow(1 - clamp(p, 0, 1), 3);

  const STORAGE_KEY = "zju_star_tower_notes_v1";
  const TOWER_CENTER_Y = 0.25;
  const SPHERE_R = 1.05;
  const MIN_DIST = 1.95;
  const DEFAULT_DIST = 9.6;
  const MAX_DIST = 15.6;

  // Deterministic PRNG for consistent cosmic layout
  let seed = 18970521;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  // =========================================================================
  // 1. 浙大灿若星辰塔 3D 几何构建（162 节点 / 480 晶格杆件 + 锥形塔身 + 塔尖）
  // =========================================================================
  function buildGeodesicSphere(subdivisions) {
    const phi = (1 + Math.sqrt(5)) / 2;
    let verts = [
      [-1,  phi, 0], [ 1,  phi, 0], [-1, -phi, 0], [ 1, -phi, 0],
      [ 0, -1,  phi], [ 0,  1,  phi], [ 0, -1, -phi], [ 0,  1, -phi],
      [ phi, 0, -1], [ phi, 0,  1], [-phi, 0, -1], [-phi, 0,  1]
    ].map(([x, y, z]) => {
      const l = Math.hypot(x, y, z);
      return [x / l, y / l, z / l];
    });
    let faces = [
      [0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],
      [1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],
      [3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],
      [4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1]
    ];
    for (let s = 0; s < subdivisions; s++) {
      const midCache = new Map();
      const getMid = (a, b) => {
        const key = a < b ? a + "_" + b : b + "_" + a;
        if (midCache.has(key)) return midCache.get(key);
        const va = verts[a], vb = verts[b];
        const mx = (va[0] + vb[0]) * .5, my = (va[1] + vb[1]) * .5, mz = (va[2] + vb[2]) * .5;
        const l = Math.hypot(mx, my, mz);
        const idx = verts.length;
        verts.push([mx / l, my / l, mz / l]);
        midCache.set(key, idx);
        return idx;
      };
      const next = [];
      for (const [a, b, c] of faces) {
        const ab = getMid(a, b), bc = getMid(b, c), ca = getMid(c, a);
        next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
      }
      faces = next;
    }
    const edgeSet = new Set();
    const edges = [];
    for (const [a, b, c] of faces) {
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const key = u < v ? u + "_" + v : v + "_" + u;
        if (!edgeSet.has(key)) { edgeSet.add(key); edges.push([u, v]); }
      }
    }
    return { verts, edges };
  }

  const geo = buildGeodesicSphere(2); // 162 geodesic star vertices, 480 triangular struts
  const starNodes = geo.verts.map(([x, y, z], id) => {
    const az = Math.atan2(x, z);
    const elA = Math.asin(clamp(y, -1, 1));
    // Subtle multi-layer harmonic ripple during Iron Man 2 bloom
    const layer = 2.08 + 0.22 * Math.sin(az * 3 + elA * 2) + (id % 3) * 0.08;
    return {
      id,
      dir: [x, y, z],
      phase: rand() * Math.PI * 2,
      layer,
      twist: ((id % 2 === 0 ? 1 : -1) * 0.14) * (1 - Math.abs(y) * 0.5),
      world: [x * SPHERE_R, TOWER_CENTER_Y + y * SPHERE_R, z * SPHERE_R],
      screen: null
    };
  });
  const geoEdges = geo.edges;

  // 塔身粒子（下部锥形塔柱 + 球内中轴柱 + 顶部细长塔尖）
  const towerParticles = [];
  // Lower tapered shaft: y from -2.28 to -0.68 (clears bottom gesture HUD cleanly)
  for (let i = 0; i < 1550; i++) {
    const f = rand();
    const y = mix(-2.28, -0.68, f);
    const r = mix(0.235, 0.132, f);
    const angle = i < 420 ? (Math.floor(rand() * 14) / 14) * Math.PI * 2 + (rand() - .5) * .04 : rand() * Math.PI * 2;
    const baseFade = smoothstep(-2.28, -1.68, y);
    towerParticles.push({
      x: Math.cos(angle) * r, y, z: Math.sin(angle) * r,
      nx: Math.cos(angle), ny: (rand() - .35) * .6, nz: Math.sin(angle),
      size: 0.7 + rand() * 0.95, alpha: (0.28 + rand() * 0.45) * baseFade,
      warmth: rand() * .25, phase: rand() * 6.28, part: 0
    });
  }
  // Internal axis column passing through the sphere: y from -0.68 to +1.18
  for (let i = 0; i < 460; i++) {
    const f = rand();
    const y = mix(-0.68, 1.18, f);
    const r = mix(0.132, 0.082, f);
    const angle = rand() * Math.PI * 2;
    towerParticles.push({
      x: Math.cos(angle) * r, y, z: Math.sin(angle) * r,
      nx: Math.cos(angle) * .5, ny: 0, nz: Math.sin(angle) * .5,
      size: 0.65 + rand() * 0.75, alpha: 0.22 + rand() * 0.34,
      warmth: .15 + rand() * .2, phase: rand() * 6.28, part: 1
    });
  }
  // Upper sharp spire needle: y from +1.18 to +2.60
  for (let i = 0; i < 620; i++) {
    const f = rand();
    const y = mix(1.18, 2.60, f);
    const r = mix(0.082, 0.008, Math.pow(f, 0.85));
    const angle = rand() * Math.PI * 2;
    towerParticles.push({
      x: Math.cos(angle) * r, y, z: Math.sin(angle) * r,
      nx: Math.cos(angle), ny: 0.7, nz: Math.sin(angle),
      size: 0.7 + rand() * 0.85, alpha: 0.38 + rand() * 0.48,
      warmth: .2 + rand() * .3, phase: rand() * 6.28, part: 2
    });
  }
  // Bottom V-truss collar & vertical architectural wirelines (visible in photo!)
  const towerWireSegments = [];
  const collarCount = 18;
  for (let i = 0; i < collarCount; i++) {
    const a0 = (i / collarCount) * Math.PI * 2;
    const a1 = ((i + 0.5) / collarCount) * Math.PI * 2;
    const a2 = ((i + 1) / collarCount) * Math.PI * 2;
    const rBot = 0.145, yBot = -0.82, rTop = 0.48, yTop = -0.66;
    towerWireSegments.push(
      [[Math.cos(a0) * rBot, yBot, Math.sin(a0) * rBot], [Math.cos(a1) * rTop, yTop, Math.sin(a1) * rTop]],
      [[Math.cos(a2) * rBot, yBot, Math.sin(a2) * rBot], [Math.cos(a1) * rTop, yTop, Math.sin(a1) * rTop]]
    );
  }
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    towerWireSegments.push(
      [[Math.cos(a) * 0.225, -2.18, Math.sin(a) * 0.225], [Math.cos(a) * 0.132, -0.68, Math.sin(a) * 0.132]],
      [[Math.cos(a) * 0.08, 1.18, Math.sin(a) * 0.08], [Math.cos(a) * 0.01, 2.58, Math.sin(a) * 0.01]]
    );
  }

  // GesturePlanet 风格的优雅双层倾斜星尘光环（环绕星辰塔）
  const ringParticles = [];
  const ringTiltX = 0.22, ringTiltZ = -0.16;
  const cxR = Math.cos(ringTiltX), sxR = Math.sin(ringTiltX);
  const czR = Math.cos(ringTiltZ), szR = Math.sin(ringTiltZ);
  for (let i = 0; i < 2200; i++) {
    const outer = i >= 1200;
    const baseR = outer ? mix(2.20, 2.75, rand()) : mix(1.52, 1.98, rand());
    const angle = rand() * Math.PI * 2;
    const thickness = (rand() - .5) * 0.06;
    ringParticles.push({
      baseR, angle, yOff: thickness,
      speed: (outer ? 0.045 : 0.072) * (0.8 + rand() * 0.4),
      size: 0.58 + rand() * 0.95,
      alpha: ((outer ? 0.20 : 0.28) + rand() * 0.28) * 0.85,
      warm: rand() < 0.26
    });
  }

  // Iron Man 2 星辰绽放时的内部全息核星粒子与浮动星光火花
  const bloomSparks = [];
  for (let i = 0; i < 950; i++) {
    const u = rand() * 2 - 1, th = rand() * Math.PI * 2;
    const sr = Math.sqrt(1 - u * u);
    const core = i < 350;
    bloomSparks.push({
      dx: sr * Math.cos(th), dy: u, dz: sr * Math.sin(th),
      rMin: core ? 0.04 + rand() * 0.38 : 0.75 + rand() * 2.4,
      speed: 0.15 + rand() * 0.45,
      phase: rand() * 6.28,
      size: core ? 1.0 + rand() * 1.6 : 0.9 + rand() * 1.5,
      cyan: !core && rand() < 0.56
    });
  }

  // 深空宇宙背景恒星群
  const bgStars = [];
  for (let i = 0; i < 1100; i++) {
    const u = rand() * 2 - 1, th = rand() * Math.PI * 2;
    const sr = Math.sqrt(1 - u * u);
    const dist = 26 + rand() * 26;
    bgStars.push({
      x: sr * Math.cos(th) * dist,
      y: u * dist,
      z: sr * Math.sin(th) * dist,
      size: 0.55 + rand() * 1.35,
      alpha: 0.20 + rand() * 0.55,
      phase: rand() * 6.28,
      tint: i % 6 === 0 ? [1.0, 0.85, 0.65] : i % 5 === 0 ? [0.74, 0.88, 1.0] : [0.90, 0.93, 0.98]
    });
  }

  // =========================================================================
  // 2. 笔记与签名持久化存储（融入灿若星辰塔恒星节点）
  // =========================================================================
  const sampleSeeds = [
    [[[-.42,.12],[-.28,-.20],[-.14,.12],[-.20,-.03],[-.38,.02]],[[-.08,.08],[.00,-.09],[.06,.08],[.14,-.08],[.18,.07],[.28,-.05],[.40,-.01]]],
    [[[-.40,.14],[-.30,-.16],[-.16,-.10],[-.32,.02],[-.12,-.03]],[[-.06,-.16],[-.08,.10],[.08,.04],[.16,-.09],[.10,-.10],[.09,.06],[.30,.00],[.40,-.10]]],
    [[[-.38,-.06],[-.22,-.16],[-.18,.14],[-.34,.08],[-.10,.02]],[[.02,-.14],[.14,-.04],[.06,.12],[.24,.06],[.36,-.10]]]
  ];
  const makeSampleStrokes = i => sampleSeeds[i % sampleSeeds.length].map(l => l.map(([x, y]) => ({ x: .5 + x * .38, y: .46 + y * .36 })));
  const sampleCaptions = [
    "求是创新 · 愿此刻星光常明",
    "启真湖畔的晚风与灿若星辰",
    "写下名字，与浙大共赴星河",
    "愿永远怀揣赤诚，仰望星空",
    "紫金港夜色下的第一颗恒星",
    "山水一程，星辰为证",
    "向光而行，自成星海",
    "与历史上灿若星辰的名字同行"
  ];

  // Pick 8 well-distributed geodesic nodes across the sphere as initial illuminated stars
  const initialNoteSlots = [12, 27, 46, 68, 89, 111, 134, 152];
  const notesBySlot = new Map();

  function loadNotes() {
    notesBySlot.clear();
    let loaded = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) loaded = JSON.parse(raw);
    } catch {}
    if (Array.isArray(loaded) && loaded.length > 0) {
      for (const n of loaded) {
        if (n && Number.isInteger(n.slot) && n.slot >= 0 && n.slot < starNodes.length) {
          notesBySlot.set(n.slot, n);
        }
      }
    }
    if (notesBySlot.size === 0) {
      initialNoteSlots.forEach((slot, i) => {
        notesBySlot.set(slot, {
          slot,
          strokes: makeSampleStrokes(i),
          caption: sampleCaptions[i % sampleCaptions.length],
          photo: "assets/campus.webp",
          createdAt: "2026-12-21",
          sample: true
        });
      });
    }
  }

  function persistNotes() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...notesBySlot.values()]));
    } catch {}
  }

  loadNotes();

  // =========================================================================
  // 3. 相机与 3D 矩阵数学
  // =========================================================================
  const cam = {
    rotY: 0.25, rotX: 0.21, dist: DEFAULT_DIST,
    targetRotY: 0.25, targetRotX: 0.21, targetDist: DEFAULT_DIST,
    bloom: 0
  };
  let mvpMat = new Float32Array(16);
  let camPos = [0, 0, DEFAULT_DIST];
  let camForward = [0, 0, -1];
  let w = 1, h = 1, dpr = 1;

  function computeCameraMatrices() {
    const b = smoothstep(7.4, 2.35, cam.dist);
    cam.bloom = b;
    const lookY = mix(-0.18, TOWER_CENTER_Y, b);
    const cy = Math.cos(cam.rotY), sy = Math.sin(cam.rotY);
    const cx = Math.cos(cam.rotX), sx = Math.sin(cam.rotX);
    const ex = cam.dist * cx * sy;
    const ey = lookY + cam.dist * sx;
    const ez = cam.dist * cx * cy;
    camPos = [ex, ey, ez];

    // Forward vector from camera to target
    let fx = -ex, fy = lookY - ey, fz = -ez;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    camForward = [fx, fy, fz];

    // Right = normalize(cross(forward, up(0,1,0)))
    let rx = -fz, ry = 0, rz = fx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;

    // True up = cross(right, forward)
    const ux = ry * fz - rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy - ry * fx;

    const fov = mix(42, 54, b) * Math.PI / 180;
    const aspect = Math.max(0.2, w / Math.max(1, h));
    const f = 1 / Math.tan(fov * 0.5);
    const near = 0.08, far = 120;
    const nf = 1 / (near - far);

    // View matrix rows -> multiply Perspective * View directly into column-major mat4
    const p00 = f / aspect, p11 = f, p22 = (far + near) * nf, p23 = 2 * far * near * nf;
    const tx = -(rx * ex + ry * ey + rz * ez);
    const ty = -(ux * ex + uy * ey + uz * ez);
    const tz = fx * ex + fy * ey + fz * ez;

    mvpMat[0] = p00 * rx;  mvpMat[4] = p00 * ry;  mvpMat[8]  = p00 * rz;  mvpMat[12] = p00 * tx;
    mvpMat[1] = p11 * ux;  mvpMat[5] = p11 * uy;  mvpMat[9]  = p11 * uz;  mvpMat[13] = p11 * ty;
    mvpMat[2] = -p22 * fx; mvpMat[6] = -p22 * fy; mvpMat[10] = -p22 * fz; mvpMat[14] = p22 * tz + p23;
    mvpMat[3] = fx;        mvpMat[7] = fy;        mvpMat[11] = fz;        mvpMat[15] = -tz;
  }

  function projectWorld(x, y, z) {
    const m = mvpMat;
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 0.12) return null;
    return {
      x: (cx / cw * 0.5 + 0.5) * w,
      y: (0.5 - cy / cw * 0.5) * h,
      nx: cx / cw * 0.5 + 0.5,
      ny: 0.5 - cy / cw * 0.5,
      ndcZ: cz / cw,
      w: cw
    };
  }

  // =========================================================================
  // 4. WebGL 3D 渲染管线（支持无缝 Canvas 2D 回退）
  // =========================================================================
  let gl = null, pointProg = null, lineProg = null, pLoc = null, lLoc = null;
  let ptBuf = null, lnBuf = null;
  let ptData = new Float32Array(7500 * 9);
  let lnData = new Float32Array(5500 * 8);

  function initWebGL() {
    try {
      gl = canvas.getContext("webgl", { alpha: true, antialias: true, powerPreference: "high-performance" });
    } catch { gl = null; }
    if (!gl) return false;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh); return null;
      }
      return sh;
    };
    const link = (vs, fs) => {
      const s1 = compile(gl.VERTEX_SHADER, vs), s2 = compile(gl.FRAGMENT_SHADER, fs);
      if (!s1 || !s2) return null;
      const p = gl.createProgram();
      gl.attachShader(p, s1); gl.attachShader(p, s2); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
      return p;
    };

    pointProg = link(`
      attribute vec3 aPos;
      attribute float aSize;
      attribute vec3 aColor;
      attribute float aAlpha;
      attribute float aKind;
      uniform mat4 uMVP;
      uniform float uScale;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vKind;
      void main() {
        vec4 clip = uMVP * vec4(aPos, 1.0);
        gl_Position = clip;
        float depth = max(0.45, clip.w);
        gl_PointSize = clamp(aSize * uScale / depth, 1.2, 132.0);
        vColor = aColor;
        vAlpha = aAlpha;
        vKind = aKind;
      }
    `, `
      precision mediump float;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vKind;
      void main() {
        vec2 p = gl_PointCoord - vec2(0.5);
        float d = length(p);
        if (d > 0.5) discard;
        float intensity = 0.0;
        vec3 col = vColor;
        if (vKind < 0.5) {
          // Ambient star / tower dust
          intensity = exp(-d * d * 20.0) * 0.95 + exp(-d * d * 5.2) * 0.32;
        } else if (vKind < 1.5) {
          // Normal geodesic tower star bulb
          float core = smoothstep(0.16, 0.02, d);
          float halo = exp(-d * d * 10.5) * 0.82;
          float glint = (exp(-abs(p.y) * 44.0) * exp(-abs(p.x) * 8.0) + exp(-abs(p.x) * 44.0) * exp(-abs(p.y) * 8.0)) * 0.22;
          intensity = core * 1.15 + halo + glint;
          col = mix(vColor, vec3(1.0, 0.99, 0.96), core * 0.72);
        } else if (vKind < 2.5) {
          // Signature-infused fixed star: MUCH brighter + crisp 4-point celestial flare!
          float core = smoothstep(0.18, 0.015, d);
          float corona = exp(-d * d * 5.8) * 0.95;
          float cross1 = exp(-abs(p.y) * 38.0) * exp(-abs(p.x) * 4.4) + exp(-abs(p.x) * 38.0) * exp(-abs(p.y) * 4.4);
          vec2 rp = vec2(p.x + p.y, p.x - p.y) * 0.7071;
          float cross2 = (exp(-abs(rp.y) * 46.0) * exp(-abs(rp.x) * 9.0) + exp(-abs(rp.x) * 46.0) * exp(-abs(rp.y) * 9.0)) * 0.36;
          intensity = core * 1.55 + corona + cross1 * 0.88 + cross2;
          col = mix(vColor, vec3(1.0, 0.985, 0.94), clamp(core + cross1 * 0.45, 0.0, 1.0));
        } else {
          // Iron Man 2 holographic bloom energy spark
          float dia = exp(-(abs(p.x) + abs(p.y)) * 10.5);
          float glow = exp(-d * d * 14.0) * 0.65;
          intensity = dia * 1.1 + glow;
        }
        float a = clamp(intensity * vAlpha, 0.0, 1.0);
        gl_FragColor = vec4(col * a, a);
      }
    `);

    lineProg = link(`
      attribute vec3 aPos;
      attribute vec3 aColor;
      attribute float aAlpha;
      attribute float aPhase;
      uniform mat4 uMVP;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vPhase;
      void main() {
        gl_Position = uMVP * vec4(aPos, 1.0);
        vColor = aColor;
        vAlpha = aAlpha;
        vPhase = aPhase;
      }
    `, `
      precision mediump float;
      uniform float uTime;
      uniform float uBloom;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vPhase;
      void main() {
        float pulse = 0.0;
        if (vPhase >= 0.0) {
          float wave = 0.5 + 0.5 * sin(vPhase * 6.28318 - uTime * 2.9);
          pulse = pow(wave, 7.0) * (0.18 + uBloom * 0.85);
        }
        vec3 col = mix(vColor, vec3(0.75, 0.94, 1.0), pulse * uBloom * 0.55);
        float a = clamp(vAlpha + pulse * 0.48, 0.0, 0.96);
        gl_FragColor = vec4(col * a, a);
      }
    `);

    if (!pointProg || !lineProg) { gl = null; return false; }
    pLoc = {
      uMVP: gl.getUniformLocation(pointProg, "uMVP"),
      uScale: gl.getUniformLocation(pointProg, "uScale"),
      aPos: gl.getAttribLocation(pointProg, "aPos"),
      aSize: gl.getAttribLocation(pointProg, "aSize"),
      aColor: gl.getAttribLocation(pointProg, "aColor"),
      aAlpha: gl.getAttribLocation(pointProg, "aAlpha"),
      aKind: gl.getAttribLocation(pointProg, "aKind")
    };
    lLoc = {
      uMVP: gl.getUniformLocation(lineProg, "uMVP"),
      uTime: gl.getUniformLocation(lineProg, "uTime"),
      uBloom: gl.getUniformLocation(lineProg, "uBloom"),
      aPos: gl.getAttribLocation(lineProg, "aPos"),
      aColor: gl.getAttribLocation(lineProg, "aColor"),
      aAlpha: gl.getAttribLocation(lineProg, "aAlpha"),
      aPhase: gl.getAttribLocation(lineProg, "aPhase")
    };
    ptBuf = gl.createBuffer();
    lnBuf = gl.createBuffer();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.disable(gl.DEPTH_TEST);
    return true;
  }

  initWebGL();

  // =========================================================================
  // 5. 交互状态：探索 / 书写 / 融入动画 / 记忆回放 / 演示
  // =========================================================================
  let mode = "explore"; // "explore" | "write"
  let hoveredNode = null;
  let dragging = false, dragMoved = 0, lastDragX = 0, lastDragY = 0;
  let idleSpin = true, lastUserInteract = 0;
  let activePointers = new Map(), pinchDist = 0;

  // Writing & mobile sync state
  let strokes = [], activeStroke = null, writingDown = false, writeParticles = [];
  let desktopPhotoDataUrl = "";
  let absorbing = null; // { strokes, center, targetSlot, startTime, duration, note, ignited }
  let shock = null; // { origin: [x,y,z], startTime }
  let demoTask = null;
  let memAnim = null;
  let toastTimer = 0;
  let activeQrSession = "", selectedLanHost = "";
  const seenRemoteIds = new Set();

  function showToast(msg, ms = 2900) {
    const tEl = el("toast");
    tEl.textContent = msg;
    tEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => tEl.classList.remove("show"), ms);
  }

  function updateLitCounter() {
    el("lit-counter").textContent = notesBySlot.size + " NOTES ILLUMINATED";
  }
  updateLitCounter();

  function pickFrontUnlitSlot() {
    let bestUnlit = -1, bestScore = -Infinity;
    let bestAny = 0, bestAnyScore = -Infinity;
    for (const node of starNodes) {
      const [dx, dy, dz] = node.dir;
      // Camera looks along camForward; front-facing sphere nodes have vector pointing toward camera (-camForward)
      const facing = -(dx * camForward[0] + dy * camForward[1] + dz * camForward[2]);
      const score = facing - Math.abs(dy) * 0.42;
      if (score > bestAnyScore) { bestAnyScore = score; bestAny = node.id; }
      if (!notesBySlot.has(node.id) && score > bestScore) { bestScore = score; bestUnlit = node.id; }
    }
    return bestUnlit >= 0 ? bestUnlit : bestAny;
  }

  function strokesBounds(lines) {
    let x0 = 1, y0 = 1, x1 = 0, y1 = 0, count = 0;
    for (const line of lines) for (const p of line) {
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
      count++;
    }
    if (!count) return { x: .5, y: .46, dx: .2, dy: .15 };
    return { x: (x0 + x1) * .5, y: (y0 + y1) * .5, dx: Math.max(.01, x1 - x0), dy: Math.max(.01, y1 - y0) };
  }

  function hasValidStrokes(lines) {
    return Array.isArray(lines) && lines.some(l => Array.isArray(l) && l.length > 1);
  }

  function setMode(next) {
    mode = next;
    stage.dataset.mode = next;
    el("write-panel").hidden = next !== "write";
    if (next === "write") {
      closeMemory();
      closeQrDialog();
      strokes = []; activeStroke = null; writingDown = false;
      desktopPhotoDataUrl = "";
      updateDesktopPhotoBtn();
      el("note-caption").value = "";
      el("write-tip").textContent = "在夜空中央按住鼠标或触屏自由书写签名与寄语";
      el("star-tooltip").hidden = true;
      hoveredNode = null;
    }
  }

  function updateDesktopPhotoBtn() {
    const btn = el("desktop-photo-btn");
    if (!btn) return;
    btn.classList.toggle("has-photo", !!desktopPhotoDataUrl);
    btn.textContent = desktopPhotoDataUrl ? "已附照片 ✓" : "附带照片";
  }

  function focusStarNode(slot) {
    const node = starNodes[slot];
    if (!node) return;
    const [dx, dy, dz] = node.dir;
    const targetAz = Math.atan2(dx, dz);
    let diff = targetAz - cam.targetRotY;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    cam.targetRotY += diff;
    cam.targetRotX = clamp(Math.asin(clamp(dy, -0.8, 0.8)) * 0.45 + 0.14, -0.45, 0.55);
    if (cam.targetDist > 12.2) cam.targetDist = DEFAULT_DIST;
    lastUserInteract = performance.now();
  }

  function launchAbsorption(note, toastMsg) {
    const animStrokes = hasValidStrokes(note.strokes) ? note.strokes : makeSampleStrokes(note.slot);
    const b = strokesBounds(animStrokes);
    // 如果上一条融入尚未结束，先立即点亮它避免丢失
    if (absorbing && !absorbing.ignited) {
      notesBySlot.set(absorbing.targetSlot, absorbing.note);
      updateLitCounter();
    }
    absorbing = {
      strokes: animStrokes,
      center: { x: b.x, y: b.y },
      targetSlot: note.slot,
      startTime: performance.now(),
      duration: 1950,
      note,
      ignited: false
    };
    if (toastMsg) showToast(toastMsg, 2200);
  }

  function saveCurrentNote(customStrokes = null, customCaption = null) {
    const finalStrokes = customStrokes || strokes;
    const caption = (customCaption !== null ? customCaption : el("note-caption").value).trim();
    const hasInk = hasValidStrokes(finalStrokes);
    if (!hasInk && !caption && !desktopPhotoDataUrl) {
      showToast("请先书写笔迹、输入寄语或附带一张照片。");
      return false;
    }
    const storedStrokes = hasInk ? finalStrokes.map(l => l.map(p => ({ x: +p.x.toFixed(4), y: +p.y.toFixed(4) }))) : [];
    const slot = pickFrontUnlitSlot();
    const now = new Date();
    const dateStr = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0");
    const photoPayload = desktopPhotoDataUrl;
    const note = {
      id: "local-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8),
      slot,
      strokes: storedStrokes,
      caption: caption || (photoPayload ? "星辰照片留念 · 融入灿若星辰塔" : "手写星辰笔记 · 融入灿若星辰塔"),
      photo: photoPayload || "assets/campus.webp",
      hasCustomPhoto: !!photoPayload,
      source: "desktop",
      createdAt: dateStr,
      sample: false
    };
    setMode("explore");
    if (cam.targetDist > 12.2) cam.targetDist = DEFAULT_DIST;
    launchAbsorption(note, "正在将笔迹凝聚为星光，融入灿若星辰塔…");

    // 若已运行本地服务端，则同步持久化到服务器磁盘（支持照片长久保存）
    if (typeof fetch === "function" && typeof location !== "undefined" && location.protocol.startsWith("http")) {
      fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slot,
          strokes: storedStrokes,
          caption: note.caption,
          photoDataUrl: photoPayload || null,
          source: "desktop"
        })
      }).then(r => r.ok ? r.json() : null).then(data => {
        if (data && data.note) {
          seenRemoteIds.add(data.note.id);
          note.id = data.note.id;
          note.photo = data.note.photo;
          note.createdAt = data.note.createdAt;
        }
      }).catch(() => {});
    }
    return true;
  }

  function openMemory(slot) {
    const note = notesBySlot.get(slot);
    if (!note) return;
    const hasInk = hasValidStrokes(note.strokes);
    el("memory-kicker").textContent = `STAR NODE #${String(slot + 1).padStart(3, "0")} · ${note.source === "mobile" ? "MOBILE STAR" : "ILLUMINATED"}`;
    el("memory-title").textContent = note.sample ? "灿若星辰 · 典藏星语" : (note.source === "mobile" ? "灿若星辰 · 手机星辰笔记" : "灿若星辰 · 恒星笔记");
    const authorEl = el("memory-author");
    if (authorEl) {
      authorEl.hidden = !note.author;
      authorEl.textContent = note.author ? "✦ " + note.author : "";
    }
    el("memory-caption").textContent = note.caption || "";
    el("memory-meta").textContent = `SAVED ${note.createdAt || "2026-12-21"} · BRIGHTNESS 2.8× · GEODESIC NODE ${slot + 1}/162`;
    el("memory-photo").src = note.photo || "assets/campus.webp";
    const bodyEl = el("memory-body"), inkBox = el("memory-ink-box");
    if (bodyEl && inkBox) {
      inkBox.hidden = !hasInk;
      bodyEl.classList.toggle("photo-only", !hasInk);
    }
    el("memory-modal").hidden = false;
    memAnim = hasInk ? { strokes: note.strokes, box: strokesBounds(note.strokes), start: performance.now() } : null;
  }

  function closeMemory() {
    el("memory-modal").hidden = true;
    memAnim = null;
  }

  function startDemo() {
    if (absorbing || demoTask) return;
    setMode("write");
    const demoStrokes = makeSampleStrokes(notesBySlot.size + 1);
    demoTask = {
      phase: "draw",
      start: performance.now(),
      strokes: demoStrokes
    };
    el("note-caption").value = "落笔成星 · 灿若星辰";
    el("write-tip").textContent = "演示模式：正在书写笔迹并融入灿若星辰塔…";
  }

  // =========================================================================
  // 6. 动态构建每帧 3D 顶点与线条缓冲 + 渲染
  // =========================================================================
  function ensureFloatCapacity(arr, needed) {
    if (arr.length >= needed) return arr;
    const next = new Float32Array(Math.ceil(needed * 1.4));
    next.set(arr);
    return next;
  }

  function updateAndRender3D(tSec, tMs) {
    const b = cam.bloom;
    const bEase = easeOut(b);
    const towerFade = 1 - smoothstep(0.08, 0.82, b);
    const shockAge = shock ? (tMs - shock.startTime) / 1000 : 99;
    const shockRadius = shockAge * 3.8;
    const shockActive = shockAge < 1.8;

    // 1) 更新 162 个测地线恒星节点的世界坐标与屏幕投影
    const spinT = tSec * 0.25;
    for (let i = 0; i < starNodes.length; i++) {
      const node = starNodes[i];
      const [dx, dy, dz] = node.dir;
      // 远观为紧凑球体(R=1.05)，拉近后按钢铁侠2新元素全息晶格向外绽放展开
      const rad = SPHERE_R * mix(1.0, node.layer, bEase);
      const tw = node.twist * bEase * (1 + 0.12 * Math.sin(spinT + node.phase));
      const ct = Math.cos(tw), st = Math.sin(tw);
      const rx = dx * ct - dz * st;
      const rz = dx * st + dz * ct;
      const wx = rx * rad;
      const wy = TOWER_CENTER_Y + dy * rad + Math.sin(tSec * 1.1 + node.phase) * 0.025 * bEase;
      const wz = rz * rad;
      node.world[0] = wx; node.world[1] = wy; node.world[2] = wz;
      node.screen = projectWorld(wx, wy, wz);
    }

    // 2) 组装 3D 线条缓冲（480 晶格连线 + 塔身轮廓线 + 钢铁侠2 全息测量环）
    let li = 0;
    const pushLine = (x0, y0, z0, x1, y1, z1, r, g, bl, a, ph0, ph1) => {
      if (li + 16 > lnData.length) lnData = ensureFloatCapacity(lnData, li + 16);
      lnData[li++] = x0; lnData[li++] = y0; lnData[li++] = z0; lnData[li++] = r; lnData[li++] = g; lnData[li++] = bl; lnData[li++] = a; lnData[li++] = ph0;
      lnData[li++] = x1; lnData[li++] = y1; lnData[li++] = z1; lnData[li++] = r; lnData[li++] = g; lnData[li++] = bl; lnData[li++] = a; lnData[li++] = ph1;
    };

    // 480 Geodesic lattice struts
    for (let i = 0; i < geoEdges.length; i++) {
      const [u, v] = geoEdges[i];
      const nu = starNodes[u], nv = starNodes[v];
      const uLit = notesBySlot.has(u), vLit = notesBySlot.has(v);
      let shockBoost = 0;
      if (shockActive && shock) {
        const mx = (nu.world[0] + nv.world[0]) * .5 - shock.origin[0];
        const my = (nu.world[1] + nv.world[1]) * .5 - shock.origin[1];
        const mz = (nu.world[2] + nv.world[2]) * .5 - shock.origin[2];
        const d = Math.hypot(mx, my, mz);
        shockBoost = Math.exp(-Math.pow((d - shockRadius) * 2.2, 2)) * (1 - shockAge / 1.8);
      }
      const litBoost = (uLit || vLit) ? 0.24 : 0;
      const bothLit = (uLit && vLit) ? 0.14 : 0;
      // Far view: crisp silver-white architectural struts; Bloom: warm gold + Stark holographic cyan bonds!
      const r = mix(0.86, uLit || vLit ? 1.0 : 0.62, bEase) + shockBoost * 0.3;
      const g = mix(0.90, uLit || vLit ? 0.82 : 0.88, bEase) + shockBoost * 0.2;
      const bl = mix(0.96, uLit || vLit ? 0.56 : 1.0, bEase);
      const a = clamp((0.20 + bEase * 0.17 + litBoost + bothLit + shockBoost * 0.65) * (mode === "write" ? 0.42 : 1), 0.04, 0.92);
      const phaseOffset = (i % 19) / 19;
      pushLine(nu.world[0], nu.world[1], nu.world[2], nv.world[0], nv.world[1], nv.world[2], r, g, bl, a, phaseOffset, phaseOffset + 0.35);
    }

    // Tower V-truss collar & slender shaft structural lines (dissolve gracefully as bloom grows)
    if (towerFade > 0.02) {
      const wa = 0.28 * towerFade * (mode === "write" ? 0.4 : 1);
      for (const [p0, p1] of towerWireSegments) {
        pushLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], 0.85, 0.90, 0.96, wa, -1, -1);
      }
    }

    // Iron Man 2 holographic concentric gyro & measurement rings (appear smoothly when zooming in!)
    if (b > 0.04) {
      const holoAlpha = smoothstep(0.04, 0.72, b) * (mode === "write" ? 0.3 : 1);
      const ringsSpec = [
        { rad: 1.55, tiltX: 0.45, tiltZ: 0.22, rot: tSec * 0.22, col: [0.48, 0.85, 1.0], segs: 64, dashed: false, a: 0.46 },
        { rad: 2.38, tiltX: -0.58, tiltZ: 0.38, rot: -tSec * 0.16, col: [1.0, 0.76, 0.46], segs: 72, dashed: true, a: 0.44 },
        { rad: 2.95, tiltX: 0.18, tiltZ: -0.52, rot: tSec * 0.11, col: [0.56, 0.88, 1.0], segs: 80, dashed: false, a: 0.34 },
        { rad: 0.72, tiltX: 1.05, tiltZ: -0.35, rot: -tSec * 0.42, col: [1.0, 0.86, 0.60], segs: 44, dashed: true, a: 0.52 }
      ];
      for (const rg of ringsSpec) {
        const cx = Math.cos(rg.tiltX), sx = Math.sin(rg.tiltX);
        const cz = Math.cos(rg.tiltZ), sz = Math.sin(rg.tiltZ);
        const rNow = rg.rad * mix(0.65, 1.0, bEase);
        const toRing = ang => {
          const x0 = Math.cos(ang) * rNow, z0 = Math.sin(ang) * rNow;
          const y1 = -z0 * sx, z1 = z0 * cx;
          return [x0 * cz - y1 * sz, TOWER_CENTER_Y + x0 * sz + y1 * cz, z1];
        };
        for (let s = 0; s < rg.segs; s++) {
          if (rg.dashed && s % 3 === 2) continue;
          const a0 = rg.rot + (s / rg.segs) * Math.PI * 2;
          const a1 = rg.rot + ((s + 0.88) / rg.segs) * Math.PI * 2;
          const q0 = toRing(a0), q1 = toRing(a1);
          pushLine(q0[0], q0[1], q0[2], q1[0], q1[1], q1[2], rg.col[0], rg.col[1], rg.col[2], rg.a * holoAlpha, s / rg.segs, (s + 1) / rg.segs);
          // Precision Stark-style radial ticks on outer measurement rings
          if (!rg.dashed && s % 8 === 0) {
            const inner = toRing(a0);
            const tScale = 0.94;
            const xIn = inner[0] * tScale, yIn = TOWER_CENTER_Y + (inner[1] - TOWER_CENTER_Y) * tScale, zIn = inner[2] * tScale;
            pushLine(xIn, yIn, zIn, q0[0], q0[1], q0[2], rg.col[0], rg.col[1], rg.col[2], rg.a * 1.2 * holoAlpha, -1, -1);
          }
        }
      }
      // Central Stark vertical holographic energy axis during bloom
      pushLine(0, TOWER_CENTER_Y - 1.9, 0, 0, TOWER_CENTER_Y + 1.9, 0, 0.52, 0.86, 1.0, 0.24 * holoAlpha, 0, 1);
    }

    // 3) 组装 3D 粒子缓冲（背景星 + 轨道星尘环 + 塔身塔尖粒子 + 绽放星火 + 162 恒星节点）
    let pi = 0;
    const addPt = (x, y, z, size, r, g, bl, a, kind) => {
      if (pi + 9 > ptData.length) ptData = ensureFloatCapacity(ptData, pi + 9);
      ptData[pi++] = x; ptData[pi++] = y; ptData[pi++] = z;
      ptData[pi++] = size;
      ptData[pi++] = r; ptData[pi++] = g; ptData[pi++] = bl;
      ptData[pi++] = a; ptData[pi++] = kind;
    };

    const writeDim = mode === "write" ? 0.36 : 1;

    // Background cosmos stars
    for (let i = 0; i < bgStars.length; i++) {
      const s = bgStars[i];
      const tw = 0.72 + 0.28 * Math.sin(tSec * 0.9 + s.phase);
      addPt(s.x, s.y, s.z, s.size * 2.2, s.tint[0], s.tint[1], s.tint[2], s.alpha * tw * writeDim, 0);
    }

    // Dual tilted stardust orbital rings (GesturePlanet signature look around the tower)
    const ringExpand = mix(1.0, 1.75, bEase);
    const ringDim = mix(1.0, 0.52, bEase) * writeDim;
    for (let i = 0; i < ringParticles.length; i++) {
      const p = ringParticles[i];
      const ang = p.angle + tSec * p.speed;
      const rad = p.baseR * ringExpand;
      const x0 = Math.cos(ang) * rad, y0 = p.yOff, z0 = Math.sin(ang) * rad;
      const y1 = y0 * cxR - z0 * sxR, z1 = y0 * sxR + z0 * cxR;
      const rx = x0 * czR - y1 * szR, ry = x0 * szR + y1 * czR + TOWER_CENTER_Y - 0.15;
      const r = p.warm ? 1.0 : 0.88, g = p.warm ? 0.74 : 0.91, bl = p.warm ? 0.45 : 0.98;
      addPt(rx, ry, z1, p.size * 0.44, r, g, bl, p.alpha * ringDim, 0);
    }

    // Tower tapered shaft, inner axis & upper spire particles (disperse gently into holo-dust on bloom)
    const shaftAlphaBase = mix(1.0, 0.14, smoothstep(0.10, 0.85, b)) * writeDim;
    const disperse = smoothstep(0.12, 0.92, b) * 1.15;
    for (let i = 0; i < towerParticles.length; i++) {
      const p = towerParticles[i];
      const drift = disperse * (0.45 + 0.55 * Math.sin(p.phase + tSec * 0.8));
      const px = p.x + p.nx * drift;
      const py = p.y + p.ny * drift * 0.55;
      const pz = p.z + p.nz * drift;
      const r = mix(0.84, 0.62, bEase) + p.warmth * 0.16;
      const g = mix(0.89, 0.88, bEase);
      const bl = mix(0.95, 1.0, bEase);
      addPt(px, py, pz, p.size * 0.36, r, g, bl, p.alpha * shaftAlphaBase, 0);
    }
    // Pinnacle zenith beacon at top of spire
    if (towerFade > 0.04) {
      addPt(0, 2.61, 0, 1.35, 1.0, 0.95, 0.85, 0.88 * towerFade * writeDim, 1);
    }

    // Iron Man 2 holographic core & floating radial star sparks (emerge during close-up bloom!)
    if (b > 0.04) {
      const ba = smoothstep(0.04, 0.75, b) * writeDim;
      // Central blooming atomic nucleus (crisp balanced radiance)
      addPt(0, TOWER_CENTER_Y, 0, mix(1.4, 2.7, bEase), 1.0, 0.86, 0.60, 0.68 * ba, 2);
      addPt(0, TOWER_CENTER_Y, 0, mix(1.8, 3.3, bEase), 0.52, 0.86, 1.0, 0.32 * ba, 0);
      for (let i = 0; i < bloomSparks.length; i++) {
        const sp = bloomSparks[i];
        const orbit = tSec * sp.speed + sp.phase;
        const distNow = sp.rMin * mix(0.45, 1.24, bEase) * (0.94 + 0.06 * Math.sin(orbit * 1.8));
        const co = Math.cos(orbit * 0.35), so = Math.sin(orbit * 0.35);
        const rx = sp.dx * co - sp.dz * so, rz = sp.dx * so + sp.dz * co;
        const r = sp.cyan ? 0.52 : 1.0, g = sp.cyan ? 0.88 : 0.78, bl = sp.cyan ? 1.0 : 0.48;
        addPt(rx * distNow, TOWER_CENTER_Y + sp.dy * distNow, rz * distNow, sp.size * 0.36, r, g, bl, (0.28 + 0.34 * Math.sin(orbit) * 0.5 + 0.16) * ba, 3);
      }
    }

    // 162 Geodesic fixed-star nodes on 灿若星辰塔!
    // Uninfused nodes = serene constant pearl-white tower bulbs (kind 1)
    // Infused note nodes = MUCH BRIGHTER golden-white radiant fixed stars with 4-point flares (kind 2)!
    for (let i = 0; i < starNodes.length; i++) {
      const node = starNodes[i];
      const infused = notesBySlot.has(i);
      const isHover = hoveredNode === node;
      const breath = 0.92 + 0.08 * Math.sin(tSec * (1.2 + (i % 4) * 0.22) + node.phase);
      let shockGlow = 0;
      if (shockActive && shock) {
        const d = Math.hypot(node.world[0] - shock.origin[0], node.world[1] - shock.origin[1], node.world[2] - shock.origin[2]);
        shockGlow = Math.exp(-Math.pow((d - shockRadius) * 2.4, 2)) * (1 - shockAge / 1.8);
      }
      if (infused) {
        const sz = (isHover ? 4.4 : 3.45) * mix(1.0, 1.28, bEase) * breath + shockGlow * 2.2;
        addPt(node.world[0], node.world[1], node.world[2], sz, 1.0, 0.82, 0.52, clamp((0.96 + shockGlow * 0.4) * writeDim, 0, 1), 2);
      } else {
        const sz = (isHover ? 2.1 : 1.38) * mix(1.0, 1.32, bEase) * breath + shockGlow * 1.4;
        const r = mix(0.95, 0.76, bEase * 0.55) + shockGlow * 0.25;
        const g = mix(0.96, 0.92, bEase * 0.55) + shockGlow * 0.1;
        const bl = 1.0;
        addPt(node.world[0], node.world[1], node.world[2], sz, r, g, bl, clamp((0.76 + bEase * 0.12 + shockGlow * 0.4) * writeDim, 0, 1), 1);
      }
    }

    const lineCount = li / 8;
    const ptCount = pi / 9;

    if (gl) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0.027, 0.035, 0.051, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      // Pass 1: 3D Lines
      gl.useProgram(lineProg);
      gl.uniformMatrix4fv(lLoc.uMVP, false, mvpMat);
      gl.uniform1f(lLoc.uTime, tSec);
      gl.uniform1f(lLoc.uBloom, bEase);
      gl.bindBuffer(gl.ARRAY_BUFFER, lnBuf);
      gl.bufferData(gl.ARRAY_BUFFER, lnData.subarray(0, li), gl.DYNAMIC_DRAW);
      const lStride = 8 * 4;
      gl.enableVertexAttribArray(lLoc.aPos);   gl.vertexAttribPointer(lLoc.aPos,   3, gl.FLOAT, false, lStride, 0);
      gl.enableVertexAttribArray(lLoc.aColor); gl.vertexAttribPointer(lLoc.aColor, 3, gl.FLOAT, false, lStride, 12);
      gl.enableVertexAttribArray(lLoc.aAlpha); gl.vertexAttribPointer(lLoc.aAlpha, 1, gl.FLOAT, false, lStride, 24);
      gl.enableVertexAttribArray(lLoc.aPhase); gl.vertexAttribPointer(lLoc.aPhase, 1, gl.FLOAT, false, lStride, 28);
      gl.drawArrays(gl.LINES, 0, lineCount);

      // Pass 2: 3D Particles & Glowing Fixed Stars
      gl.useProgram(pointProg);
      gl.uniformMatrix4fv(pLoc.uMVP, false, mvpMat);
      gl.uniform1f(pLoc.uScale, Math.min(w, h) * dpr * 0.165);
      gl.bindBuffer(gl.ARRAY_BUFFER, ptBuf);
      gl.bufferData(gl.ARRAY_BUFFER, ptData.subarray(0, pi), gl.DYNAMIC_DRAW);
      const pStride = 9 * 4;
      gl.enableVertexAttribArray(pLoc.aPos);   gl.vertexAttribPointer(pLoc.aPos,   3, gl.FLOAT, false, pStride, 0);
      gl.enableVertexAttribArray(pLoc.aSize);  gl.vertexAttribPointer(pLoc.aSize,  1, gl.FLOAT, false, pStride, 12);
      gl.enableVertexAttribArray(pLoc.aColor); gl.vertexAttribPointer(pLoc.aColor, 3, gl.FLOAT, false, pStride, 16);
      gl.enableVertexAttribArray(pLoc.aAlpha); gl.vertexAttribPointer(pLoc.aAlpha, 1, gl.FLOAT, false, pStride, 28);
      gl.enableVertexAttribArray(pLoc.aKind);  gl.vertexAttribPointer(pLoc.aKind,  1, gl.FLOAT, false, pStride, 32);
      gl.drawArrays(gl.POINTS, 0, ptCount);
    } else {
      // Canvas 2D graceful fallback when WebGL is unavailable
      const fctx = canvas.getContext("2d");
      if (fctx) {
        fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        fctx.fillStyle = "#07090d";
        fctx.fillRect(0, 0, w, h);
        fctx.lineWidth = 0.8;
        for (let k = 0; k < li; k += 16) {
          const p0 = projectWorld(lnData[k], lnData[k + 1], lnData[k + 2]);
          const p1 = projectWorld(lnData[k + 8], lnData[k + 9], lnData[k + 10]);
          if (!p0 || !p1) continue;
          fctx.strokeStyle = `rgba(${Math.round(lnData[k + 3] * 255)},${Math.round(lnData[k + 4] * 255)},${Math.round(lnData[k + 5] * 255)},${lnData[k + 6].toFixed(3)})`;
          fctx.beginPath(); fctx.moveTo(p0.x, p0.y); fctx.lineTo(p1.x, p1.y); fctx.stroke();
        }
        for (let k = 0; k < pi; k += 9) {
          const p = projectWorld(ptData[k], ptData[k + 1], ptData[k + 2]);
          if (!p) continue;
          const r = clamp((ptData[k + 3] * Math.min(w, h) * 0.032) / Math.max(0.5, p.w), 0.7, 16);
          fctx.fillStyle = `rgba(${Math.round(ptData[k + 4] * 255)},${Math.round(ptData[k + 5] * 255)},${Math.round(ptData[k + 6] * 255)},${ptData[k + 7].toFixed(3)})`;
          fctx.beginPath(); fctx.arc(p.x, p.y, r, 0, Math.PI * 2); fctx.fill();
        }
      }
    }
  }

  // =========================================================================
  // 7. 2D 叠加层：手写光迹、融入恒星动画、悬浮星位锁定环、记忆回放
  // =========================================================================
  function drawGoldenInk(ctx2d, lines, W, H, mapPt, progress = 1, alpha = 1) {
    const total = lines.reduce((n, l) => n + l.length, 0);
    let rem = Math.ceil(total * progress);
    if (rem <= 0) return;
    ctx2d.save();
    ctx2d.globalAlpha = alpha;
    ctx2d.lineCap = "round";
    ctx2d.lineJoin = "round";
    ctx2d.beginPath();
    for (const line of lines) {
      const n = Math.min(line.length, rem);
      for (let i = 0; i < n; i++) {
        const pt = mapPt(line[i]);
        if (i === 0) ctx2d.moveTo(pt.x * W, pt.y * H);
        else ctx2d.lineTo(pt.x * W, pt.y * H);
      }
      rem -= n;
      if (rem <= 0) break;
    }
    ctx2d.shadowColor = "#ff9a50";
    ctx2d.shadowBlur = 12;
    ctx2d.strokeStyle = "rgba(255,176,104,.38)";
    ctx2d.lineWidth = 4.5;
    ctx2d.stroke();
    ctx2d.shadowBlur = 4;
    ctx2d.strokeStyle = "#fff1d8";
    ctx2d.lineWidth = 1.9;
    ctx2d.stroke();
    ctx2d.restore();
  }

  function renderOverlay(tMs) {
    octx.clearRect(0, 0, w, h);

    // Subtle targeting reticle around hovered illuminated star
    if (mode === "explore" && hoveredNode && hoveredNode.screen) {
      const s = hoveredNode.screen;
      const r = 15 + 2 * Math.sin(tMs * 0.006);
      octx.save();
      octx.strokeStyle = "rgba(255,204,132,.78)";
      octx.lineWidth = 1.2;
      octx.setLineDash([4, 4]);
      octx.beginPath(); octx.arc(s.x, s.y, r, 0, Math.PI * 2); octx.stroke();
      octx.restore();
    }

    // Active calligraphy writing strokes
    if (mode === "write") {
      if (strokes.length) drawGoldenInk(octx, strokes, w, h, p => p, 1, 1);
    }

    // Note-to-star absorption flight animation!
    if (absorbing) {
      const dt = tMs - absorbing.startTime;
      const shrink = smoothstep(0, 950, dt);
      const flight = smoothstep(420, 1850, dt);
      const targetNode = starNodes[absorbing.targetSlot];
      const end = targetNode.screen || { nx: .5, ny: .42, x: w * .5, y: h * .42 };
      const cx = mix(absorbing.center.x, end.nx, flight);
      const cy = mix(absorbing.center.y, end.ny, flight) - 0.11 * Math.sin(flight * Math.PI);

      if (shrink < 1) {
        drawGoldenInk(octx, absorbing.strokes, w, h, p => ({
          x: cx + (p.x - absorbing.center.x) * (1 - shrink),
          y: cy + (p.y - absorbing.center.y) * (1 - shrink)
        }), 1, 1 - shrink * 0.15);
      }

      // Glowing golden comet orb carrying the condensed note into the star
      const ox = cx * w, oy = cy * h;
      const orbR = mix(10, 26, Math.sin(clamp(dt / 1850, 0, 1) * Math.PI)) * (0.4 + 0.6 * shrink);
      const grad = octx.createRadialGradient(ox, oy, 0, ox, oy, orbR);
      grad.addColorStop(0, "rgba(255,252,240,.98)");
      grad.addColorStop(0.28, "rgba(255,190,110,.78)");
      grad.addColorStop(1, "rgba(255,154,80,0)");
      octx.fillStyle = grad;
      octx.fillRect(ox - orbR, oy - orbR, orbR * 2, orbR * 2);

      if (writeParticles.length < 70) {
        writeParticles.push({
          x: ox + (Math.random() - .5) * 6, y: oy + (Math.random() - .5) * 6,
          vx: (Math.random() - .5) * 24, vy: (Math.random() - .5) * 24,
          born: tMs, life: 520
        });
      }

      if (dt >= 1850 && !absorbing.ignited) {
        absorbing.ignited = true;
        notesBySlot.set(absorbing.targetSlot, absorbing.note);
        persistNotes();
        updateLitCounter();
        shock = { origin: [...targetNode.world], startTime: tMs };
        for (let i = 0; i < 24; i++) {
          const ang = (i / 24) * Math.PI * 2;
          const spd = 45 + Math.random() * 85;
          writeParticles.push({ x: ox, y: oy, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, born: tMs, life: 780 });
        }
        showToast(`笔迹已融入灿若星辰塔 · 恒星 #${String(absorbing.targetSlot + 1).padStart(3, "0")} 恒久增亮！`, 3600);
      }
      if (dt >= absorbing.duration + 180) {
        absorbing = null;
      }
    }

    // Spark particles for writing & star ignition
    writeParticles = writeParticles.filter(p => tMs - p.born < p.life);
    for (const p of writeParticles) {
      const f = (tMs - p.born) / p.life;
      const px = p.x + p.vx * f, py = p.y + p.vy * f;
      const r = 3.2 * (1 - f * 0.6);
      const g = octx.createRadialGradient(px, py, 0, px, py, r * 2);
      g.addColorStop(0, `rgba(255,232,188,${(0.85 * (1 - f)).toFixed(3)})`);
      g.addColorStop(1, "rgba(255,154,80,0)");
      octx.fillStyle = g;
      octx.fillRect(px - r * 2, py - r * 2, r * 4, r * 4);
    }

    // Memory replay canvas inside modal
    if (memAnim && !el("memory-modal").hidden) {
      const mw = memCanvas.width, mh = memCanvas.height;
      mctx.clearRect(0, 0, mw, mh);
      const prog = clamp((tMs - memAnim.start) / 1400, 0, 1);
      const scale = Math.min(0.74 / memAnim.box.dx, 0.72 / memAnim.box.dy);
      drawGoldenInk(mctx, memAnim.strokes, mw, mh, p => ({
        x: 0.5 + (p.x - memAnim.box.x) * scale,
        y: 0.5 + (p.y - memAnim.box.y) * scale
      }), prog, 1);
    }
  }

  // =========================================================================
  // 8. 遥测 HUD 更新与主循环
  // =========================================================================
  let lastFrame = performance.now();
  let lastDistStr = "", lastBloomClass = false;

  function updateHUD() {
    const dStr = cam.dist.toFixed(1);
    if (dStr !== lastDistStr) {
      el("dist-num").textContent = dStr;
      const pct = clamp(1 - (cam.dist - MIN_DIST) / (MAX_DIST - MIN_DIST), 0.04, 1);
      el("dist-meter").style.width = (pct * 100).toFixed(1) + "%";
      lastDistStr = dStr;
    }
    const isBlooming = cam.bloom > 0.45;
    if (isBlooming !== lastBloomClass) {
      stage.classList.toggle("blooming", isBlooming);
      el("preset-far").classList.toggle("active", !isBlooming);
      el("preset-bloom").classList.toggle("active", isBlooming);
      lastBloomClass = isBlooming;
    }
    if (cam.bloom < 0.25) {
      el("tele-state").textContent = "TOWER FULL VIEW";
      el("tele-sub").textContent = "CANRUO XINGCHEN";
    } else if (cam.bloom < 0.68) {
      el("tele-state").textContent = "LATTICE EXPANDING";
      el("tele-sub").textContent = "HOLOGRAM ACTIVE";
    } else {
      el("tele-state").textContent = "STARLIGHT BLOOM";
      el("tele-sub").textContent = "ELEMENT MATRIX";
    }
    const tag = el("tower-tag");
    tag.style.opacity = mode === "write" ? "0" : String(clamp(1 - cam.bloom * 2.6, 0, 1).toFixed(2));
  }

  function updateDemo(tMs) {
    if (!demoTask) return;
    const dt = tMs - demoTask.start;
    if (demoTask.phase === "draw") {
      const prog = clamp(dt / 1350, 0, 1);
      const total = demoTask.strokes.reduce((n, l) => n + l.length, 0);
      let rem = Math.ceil(total * prog);
      strokes = [];
      for (const line of demoTask.strokes) {
        const n = Math.min(line.length, rem);
        if (n > 0) strokes.push(line.slice(0, n));
        rem -= n;
        if (rem <= 0) break;
      }
      if (prog >= 1) {
        demoTask.phase = "absorb";
        demoTask.start = tMs;
        saveCurrentNote(demoTask.strokes, "落笔成星 · 灿若星辰");
      }
    } else if (demoTask.phase === "absorb" && !absorbing && dt > 2200) {
      demoTask.phase = "bloom";
      demoTask.start = tMs;
      cam.targetDist = 2.35;
      showToast("拉近视野 · 触发全息星辰绽放！", 2800);
    } else if (demoTask.phase === "bloom" && dt > 4200) {
      demoTask = null;
    }
  }

  function frame(tMs) {
    const dt = Math.min(0.05, Math.max(0.001, (tMs - lastFrame) / 1000));
    lastFrame = tMs;

    updateDemo(tMs);

    // Gentle orbital idle rotation when not actively dragging or writing
    if (idleSpin && mode === "explore" && !dragging && tMs - lastUserInteract > 1200) {
      cam.targetRotY += dt * (cam.bloom > 0.5 ? 0.14 : 0.10);
    }

    const k = 1 - Math.exp(-dt * 7.5);
    cam.rotY += (cam.targetRotY - cam.rotY) * k;
    cam.rotX += (cam.targetRotX - cam.rotX) * k;
    cam.dist += (cam.targetDist - cam.dist) * k;

    computeCameraMatrices();
    updateAndRender3D(tMs / 1000, tMs);
    renderOverlay(tMs);
    updateHUD();

    requestAnimationFrame(frame);
  }

  // =========================================================================
  // 9. 交互控制：鼠标/触屏旋转缩放、点选亮星、书写与手势接入
  // =========================================================================
  function resize() {
    w = canvas.clientWidth || window.innerWidth;
    h = canvas.clientHeight || window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    overlay.width = Math.round(w * dpr);
    overlay.height = Math.round(h * dpr);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function pickInfusedStarAt(px, py) {
    let best = null, bestScore = Infinity;
    const hitR = cam.bloom > 0.45 ? 28 : 22;
    for (const [slot] of notesBySlot) {
      const node = starNodes[slot];
      const s = node.screen;
      if (!s || s.x < 0 || s.x > w || s.y < 0 || s.y > h) continue;
      // In far view prefer front-facing stars; in close-up bloom all visible stars are pickable
      const facing = -(node.dir[0] * camForward[0] + node.dir[1] * camForward[1] + node.dir[2] * camForward[2]);
      if (cam.bloom < 0.35 && facing < -0.05) continue;
      const d = Math.hypot(s.x - px, s.y - py);
      if (d <= hitR && d + s.w * 0.6 < bestScore) {
        best = node; bestScore = d + s.w * 0.6;
      }
    }
    return best;
  }

  function updateTooltip(node) {
    const tip = el("star-tooltip");
    if (!node || !node.screen || mode !== "explore") {
      tip.hidden = true;
      return;
    }
    const note = notesBySlot.get(node.id);
    tip.textContent = `恒星 #${String(node.id + 1).padStart(3, "0")} · ${note?.caption ? note.caption.slice(0, 14) : "点击重温笔记"}`;
    tip.style.left = clamp(node.screen.x, 80, w - 80) + "px";
    tip.style.top = clamp(node.screen.y, 60, h - 60) + "px";
    tip.hidden = false;
  }

  // Explore canvas pointer & wheel events
  canvas.addEventListener("wheel", e => {
    if (mode !== "explore") return;
    e.preventDefault();
    lastUserInteract = performance.now();
    const factor = Math.exp(e.deltaY * 0.0012);
    cam.targetDist = clamp(cam.targetDist * factor, MIN_DIST, MAX_DIST);
  }, { passive: false });

  canvas.addEventListener("pointerdown", e => {
    if (mode !== "explore") return;
    lastUserInteract = performance.now();
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 2) {
      const [a, b] = [...activePointers.values()];
      pinchDist = Math.hypot(b.x - a.x, b.y - a.y);
      dragging = false;
      canvas.classList.remove("grabbing");
      return;
    }
    if (!e.isPrimary || e.button !== 0) return;
    dragging = true; dragMoved = 0;
    lastDragX = e.clientX; lastDragY = e.clientY;
    canvas.classList.add("grabbing");
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener("pointermove", e => {
    if (mode !== "explore") return;
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activePointers.size === 2 && pinchDist > 8) {
        const [a, b] = [...activePointers.values()];
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        cam.targetDist = clamp(cam.targetDist * (pinchDist / Math.max(8, d)), MIN_DIST, MAX_DIST);
        pinchDist = d;
        lastUserInteract = performance.now();
        return;
      }
    }
    if (dragging && e.isPrimary) {
      const dx = e.clientX - lastDragX, dy = e.clientY - lastDragY;
      dragMoved += Math.hypot(dx, dy);
      lastDragX = e.clientX; lastDragY = e.clientY;
      cam.targetRotY -= dx * 0.0062;
      cam.targetRotX = clamp(cam.targetRotX + dy * 0.0048, -0.92, 0.92);
      lastUserInteract = performance.now();
      hoveredNode = null;
      updateTooltip(null);
      return;
    }
    const rect = canvas.getBoundingClientRect();
    hoveredNode = pickInfusedStarAt(e.clientX - rect.left, e.clientY - rect.top);
    canvas.style.cursor = hoveredNode ? "pointer" : "";
    updateTooltip(hoveredNode);
  });

  function endExplorePointer(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinchDist = 0;
    if (dragging && e.isPrimary) {
      const wasClick = dragMoved < 7;
      dragging = false;
      canvas.classList.remove("grabbing");
      if (wasClick) {
        const rect = canvas.getBoundingClientRect();
        const hit = pickInfusedStarAt(e.clientX - rect.left, e.clientY - rect.top);
        if (hit) openMemory(hit.id);
      }
    }
  }
  canvas.addEventListener("pointerup", endExplorePointer);
  canvas.addEventListener("pointercancel", endExplorePointer);
  canvas.addEventListener("pointerleave", () => { if (!dragging) { hoveredNode = null; updateTooltip(null); } });

  // Writing overlay pointer events
  function addWriteSample(nx, ny, on, tMs) {
    if (mode !== "write") return;
    if (!on) { writingDown = false; activeStroke = null; return; }
    const pt = { x: clamp(nx, 0.04, 0.96), y: clamp(ny, 0.12, 0.84) };
    if (!writingDown || !activeStroke) {
      writingDown = true;
      activeStroke = [pt];
      strokes.push(activeStroke);
    } else {
      const prev = activeStroke[activeStroke.length - 1];
      if (Math.hypot((pt.x - prev.x) * w, (pt.y - prev.y) * h) >= 1.2) {
        activeStroke.push(pt);
        if (writeParticles.length < 60 && Math.random() < 0.35) {
          writeParticles.push({
            x: pt.x * w, y: pt.y * h,
            vx: (Math.random() - .5) * 18, vy: -14 - Math.random() * 16,
            born: tMs, life: 520
          });
        }
      }
    }
  }

  overlay.addEventListener("pointerdown", e => {
    if (mode !== "write" || !e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    overlay.setPointerCapture(e.pointerId);
    const r = overlay.getBoundingClientRect();
    addWriteSample((e.clientX - r.left) / w, (e.clientY - r.top) / h, true, performance.now());
  });
  overlay.addEventListener("pointermove", e => {
    if (mode !== "write" || !writingDown || !e.isPrimary) return;
    const r = overlay.getBoundingClientRect();
    addWriteSample((e.clientX - r.left) / w, (e.clientY - r.top) / h, true, performance.now());
  });
  overlay.addEventListener("pointerup", () => addWriteSample(0, 0, false, performance.now()));
  overlay.addEventListener("pointercancel", () => addWriteSample(0, 0, false, performance.now()));

  // Buttons & Controls
  function resetView() {
    cam.targetRotY = 0.25; cam.targetRotX = 0.21; cam.targetDist = DEFAULT_DIST;
    lastUserInteract = performance.now();
    showToast("已回到最初遇见灿若星辰塔的视角。");
  }

  // 手机端扫码配对弹窗 + 实时联动（SSE）
  const qrDialog = el("qr-dialog");
  function closeQrDialog() {
    if (!qrDialog) return;
    if (typeof qrDialog.close === "function" && qrDialog.open) qrDialog.close();
    else qrDialog.removeAttribute("open");
  }

  function setQrLive(paired, text) {
    const live = el("qr-live"), txt = el("qr-live-text");
    if (!live || !txt) return;
    live.classList.toggle("paired", !!paired);
    txt.textContent = text;
  }

  async function requestQrSession(preferredHost = selectedLanHost) {
    const qrImg = el("qr-img"), qrLoading = el("qr-loading"), qrUrl = el("qr-url"), qrIps = el("qr-ips");
    if (!qrImg) return;
    qrImg.hidden = true; qrLoading.hidden = false;
    qrLoading.textContent = "正在生成局域网二维码…";
    setQrLive(false, "等待手机扫码连接…");
    try {
      if (typeof location === "undefined" || !location.protocol.startsWith("http")) throw new Error("offline");
      const res = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host: preferredHost || undefined })
      });
      if (!res.ok) throw new Error("server");
      const data = await res.json();
      activeQrSession = data.id;
      selectedLanHost = data.selectedHost || "";
      qrImg.src = data.qrGif || data.qr;
      qrImg.hidden = false;
      qrLoading.hidden = true;
      qrUrl.href = data.url;
      qrUrl.textContent = data.url;
      qrUrl.hidden = false;
      qrIps.replaceChildren();
      const tunnelBtn = el("qr-tunnel");
      if (tunnelBtn) {
        tunnelBtn.classList.toggle("has-photo", !!data.tunnelOrigin);
        tunnelBtn.textContent = data.tunnelOrigin ? "已开启5G跨网 ✓" : "5G跨网链接";
      }
      if (data.tunnelOrigin || (Array.isArray(data.lanAddresses) && data.lanAddresses.length > 1)) {
        if (data.tunnelOrigin) {
          const tBtn = document.createElement("button");
          tBtn.type = "button";
          tBtn.className = "qr-ip-pill" + (selectedLanHost === "__tunnel__" ? " active" : "");
          tBtn.textContent = "✦ 5G / 跨网 HTTPS 链接";
          tBtn.onclick = () => requestQrSession("__tunnel__");
          qrIps.appendChild(tBtn);
        }
        for (const item of data.lanAddresses || []) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "qr-ip-pill" + (item.address === selectedLanHost ? " active" : "");
          btn.textContent = `${item.address} (${item.name})`;
          btn.onclick = () => requestQrSession(item.address);
          qrIps.appendChild(btn);
        }
        qrIps.hidden = false;
      } else {
        qrIps.hidden = true;
      }
      el("qr-tip").textContent = data.tunnelOrigin && selectedLanHost === "__tunnel__"
        ? "当前为公网 HTTPS 链接，手机用 5G 流量或任意 Wi-Fi 均可直接扫码打开。"
        : "若校园网隔离导致手机打不开，可点击「5G跨网链接」，或开启电脑/手机热点后点击「刷新二维码」。";
    } catch {
      qrLoading.textContent = "未检测到本地联动服务，请在项目目录运行 node server.cjs 后用 http://localhost:4173 打开。";
      qrUrl.hidden = true;
      qrIps.hidden = true;
      setQrLive(false, "离线预览模式");
      el("qr-tip").textContent = "当前可直接点击左下角「改用本机直接书写」体验手写与附带照片融入恒星。";
    }
  }

  function openQrDialog() {
    if (!qrDialog) return;
    closeMemory();
    if (mode === "write") setMode("explore");
    if (typeof qrDialog.showModal === "function") {
      if (!qrDialog.open) qrDialog.showModal();
    } else {
      qrDialog.setAttribute("open", "");
    }
    requestQrSession();
  }

  function receiveRemoteNote(note) {
    if (!note || !Number.isInteger(note.slot) || note.slot < 0 || note.slot >= starNodes.length) return;
    if (note.id && seenRemoteIds.has(note.id)) return;
    if (note.id) seenRemoteIds.add(note.id);
    closeQrDialog();
    if (mode === "write") setMode("explore");
    focusStarNode(note.slot);
    const label = note.author ? `「${note.author}」的` : "来自手机端的";
    launchAbsorption(note, `收到${label}${note.hasCustomPhoto ? "星辰笔记与照片" : "星辰笔记"}，正在融入恒星…`);
  }

  function connectMobileBridge() {
    if (typeof fetch !== "function" || typeof location === "undefined" || !location.protocol.startsWith("http")) return;
    fetch("/api/notes", { cache: "no-store" })
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data || !Array.isArray(data.notes) || !data.notes.length) return;
        for (const n of data.notes) {
          if (n && Number.isInteger(n.slot) && n.slot >= 0 && n.slot < starNodes.length) {
            if (n.id) seenRemoteIds.add(n.id);
            notesBySlot.set(n.slot, n);
          }
        }
        updateLitCounter();
      })
      .catch(() => {});

    if (typeof EventSource !== "function") return;
    try {
      const es = new EventSource("/api/events");
      es.addEventListener("session_opened", e => {
        try {
          const d = JSON.parse(e.data);
          if (d.sessionId && d.sessionId === activeQrSession) {
            setQrLive(true, "手机已扫码连接，正在输入笔记与照片…");
          }
        } catch {}
      });
      es.addEventListener("note", e => {
        try {
          const note = JSON.parse(e.data);
          if (note.source === "mobile" || !seenRemoteIds.has(note.id)) {
            receiveRemoteNote(note);
          }
        } catch {}
      });
    } catch {}
  }

  // 本机书写时附带本地照片
  const desktopPhotoBtn = el("desktop-photo-btn");
  const desktopPhotoInput = el("desktop-photo-input");
  if (desktopPhotoBtn && desktopPhotoInput) {
    desktopPhotoBtn.onclick = () => desktopPhotoInput.click();
    desktopPhotoInput.addEventListener("change", async e => {
      const file = e.target.files?.[0];
      desktopPhotoInput.value = "";
      if (!file) return;
      const objUrl = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = objUrl;
        await img.decode();
        const scale = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const cctx = c.getContext("2d");
        cctx.fillStyle = "#080b12";
        cctx.fillRect(0, 0, c.width, c.height);
        cctx.drawImage(img, 0, 0, c.width, c.height);
        desktopPhotoDataUrl = c.toDataURL("image/jpeg", 0.84);
        updateDesktopPhotoBtn();
        showToast("已附带照片，点击「融入恒星」即可一并保存。");
      } catch {
        showToast("未能读取照片，请更换 JPG/PNG 文件。");
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    });
  }

  if (el("qr-btn")) el("qr-btn").onclick = openQrDialog;
  if (el("qr-tool")) el("qr-tool").onclick = openQrDialog;
  if (el("qr-close")) el("qr-close").onclick = closeQrDialog;
  if (el("qr-refresh")) el("qr-refresh").onclick = () => requestQrSession(selectedLanHost);
  if (el("qr-fallback-write")) el("qr-fallback-write").onclick = () => { closeQrDialog(); setMode("write"); };
  if (el("qr-tunnel")) el("qr-tunnel").onclick = async () => {
    const btn = el("qr-tunnel");
    btn.disabled = true;
    btn.textContent = "正在打通跨网…";
    setQrLive(false, "正在建立 5G/跨网 HTTPS 通道…");
    try {
      const res = await fetch("/api/tunnel", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "通道建立失败");
      selectedLanHost = "__tunnel__";
      await requestQrSession("__tunnel__");
      showToast("5G 跨网扫码链接已开启，请用手机重新扫码！");
    } catch (err) {
      await requestQrSession(selectedLanHost);
      setQrLive(false, "跨网通道受限 · 请使用热点连接");
      el("qr-tip").textContent = (err.message || "跨网通道受限") + "。建议开启 Windows「移动热点」（或电脑 WLAN 连手机热点）后点「刷新二维码」即可秒开。";
    } finally {
      btn.disabled = false;
    }
  };

  el("write-btn").onclick = () => setMode("write");
  el("write-tool").onclick = () => setMode(mode === "write" ? "explore" : "write");
  el("demo-btn").onclick = startDemo;
  el("write-save").onclick = () => saveCurrentNote();
  el("write-clear").onclick = () => { strokes = []; activeStroke = null; desktopPhotoDataUrl = ""; updateDesktopPhotoBtn(); el("note-caption").value = ""; showToast("画布已清空，可重新书写。"); };
  el("write-cancel").onclick = () => { demoTask = null; setMode("explore"); };
  el("memory-close").onclick = closeMemory;
  el("memory-modal").onclick = e => { if (e.target === el("memory-modal")) closeMemory(); };
  el("reset").onclick = resetView;
  el("preset-far").onclick = () => { cam.targetDist = DEFAULT_DIST; cam.targetRotX = 0.21; lastUserInteract = performance.now(); };
  el("preset-bloom").onclick = () => { cam.targetDist = 2.30; cam.targetRotX = 0.10; lastUserInteract = performance.now(); };

  const helpDialog = el("help-dialog");
  el("help").onclick = () => { if (typeof helpDialog.showModal === "function") helpDialog.showModal(); else helpDialog.setAttribute("open", ""); };
  el("close-help").onclick = () => { if (typeof helpDialog.close === "function") helpDialog.close(); else helpDialog.removeAttribute("open"); };
  el("fullscreen").onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { showToast("当前窗口暂不支持全屏切换。"); }
  };

  // Keyboard shortcuts
  document.addEventListener("keydown", e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const typing = document.activeElement === el("note-caption");
    if (e.code === "Escape") {
      if (!el("memory-modal").hidden) { closeMemory(); return; }
      if (mode === "write") { demoTask = null; setMode("explore"); return; }
    }
    if (typing) {
      if (e.code === "Enter") { e.preventDefault(); saveCurrentNote(); }
      return;
    }
    if (mode === "write") {
      if (e.code === "Space") { e.preventDefault(); saveCurrentNote(); }
      else if (e.code === "KeyR") { strokes = []; activeStroke = null; showToast("画布已清空。"); }
      return;
    }
    if (e.code === "KeyW") { e.preventDefault(); setMode("write"); }
    else if (e.code === "KeyM") { e.preventDefault(); openQrDialog(); }
    else if (e.code === "KeyR") { e.preventDefault(); resetView(); }
    else if (e.code === "ArrowLeft") { cam.targetRotY -= 0.16; lastUserInteract = performance.now(); }
    else if (e.code === "ArrowRight") { cam.targetRotY += 0.16; lastUserInteract = performance.now(); }
    else if (e.code === "ArrowUp") { cam.targetDist = clamp(cam.targetDist - 0.85, MIN_DIST, MAX_DIST); lastUserInteract = performance.now(); }
    else if (e.code === "ArrowDown") { cam.targetDist = clamp(cam.targetDist + 0.85, MIN_DIST, MAX_DIST); lastUserInteract = performance.now(); }
  });

  // Hand gesture sensor hookup
  const gesture = window.createGestureController ? window.createGestureController({
    video: el("camera"),
    skeleton: el("skeleton"),
    card: el("camera-card"),
    overlayText: el("cam-overlay-text"),
    footCn: el("cam-foot-cn"),
    footEn: el("cam-foot-en"),
    statusEl: el("status"),
    toggleBtn: el("camera-toggle"),
    gestureEls: { rotate: el("g-rotate"), fist: el("g-fist"), open: el("g-open") },
    onRotate(dYaw, dPitch) {
      if (mode !== "explore") return;
      cam.targetRotY += dYaw;
      cam.targetRotX = clamp(cam.targetRotX + dPitch, -0.88, 0.88);
      lastUserInteract = performance.now();
    },
    onZoom(deltaDist) {
      if (mode !== "explore") return;
      cam.targetDist = clamp(cam.targetDist + deltaDist, MIN_DIST, MAX_DIST);
      lastUserInteract = performance.now();
    },
    onToast: showToast
  }) : null;
  el("camera-toggle").onclick = () => { if (gesture) gesture.toggle(); };

  // Preserve external laser-pointer / signatureWall adapter API
  window.signatureWall = Object.freeze({
    sample({ x, y, on, time }) {
      if (mode !== "write" && on) setMode("write");
      addWriteSample(x, y, !!on, Number.isFinite(time) ? time : performance.now());
    },
    confirm: () => saveCurrentNote(),
    rewrite: () => { strokes = []; activeStroke = null; },
    setDistance: d => { cam.targetDist = clamp(d, MIN_DIST, MAX_DIST); },
    setView: ({ rotY, rotX, dist } = {}) => {
      if (Number.isFinite(rotY)) cam.targetRotY = rotY;
      if (Number.isFinite(rotX)) cam.targetRotX = clamp(rotX, -0.92, 0.92);
      if (Number.isFinite(dist)) cam.targetDist = clamp(dist, MIN_DIST, MAX_DIST);
    },
    getState: () => ({ mode, dist: cam.dist, bloom: cam.bloom, totalStars: starNodes.length, litNotes: notesBySlot.size, absorbing: !!absorbing })
  });

  resize();
  window.addEventListener("resize", resize);
  connectMobileBridge();
  requestAnimationFrame(frame);
})();
