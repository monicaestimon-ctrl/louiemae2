/* eslint-disable */
// @ts-nocheck
import { useEffect, useRef, useState } from 'react';
import { html, MAT, byId, tp, cut, SPACES, SPACE_KEYS, I, GLOW_AT, ROOMS, texture, STUDY, FLOOR_TILE } from './editorShared';
import { formatHolmPrice as fmt } from './formatHolmPrice';
import { LX, useThree } from './threeLoader';

const cutWH = (id: number) => [byId(id).cutAR || byId(id).ar || 1, 1];
const cmW = (id: number) => byId(id).dimsCm?.w ?? byId(id).widthCm ?? 100;
const setHeroInk = (fg, inv) => {
  const r = document.documentElement.style;
  if (r.getPropertyValue('--hero-fg') !== fg) r.setProperty('--hero-fg', fg);
  if (r.getPropertyValue('--hero-inv') !== inv) r.setProperty('--hero-inv', inv);
};

const CHAPTERS = [
  ['The plan', 'Every room starts as a line.', 'We draw your floor at true scale: walls, openings and a footprint for every piece.'],
  ['The shell', 'The walls go up.', 'The plan extrudes into a clay model, with arches and windows cut where the light will come in.'],
  ['The pieces', 'Your pieces, placed at true scale.', 'Each Louie piece lands where it will live, sized from its real dimensions and casting real shadows.'],
  ['The finish', 'Plaster, oak, linen.', 'Materials wash over the clay: limewash walls, the floor you specify, a jute rug under the banquette.'],
  ['The light', 'Morning to last call.', 'Scroll through the day. Sun moves through the windows, then the pendants take over after dark.'],
];

const clamp01 = v => Math.max(0, Math.min(1, v));
const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const seg = (p, a, b) => ease(clamp01((p - a) / (b - a)));

/** Fallback interactive 3D hero study used only if a space has no curated hero film. */
export function RoomStudy({ ctx }) {
  const sp = SPACES[ctx.space]; const cfg = STUDY[ctx.space]; const room = ROOMS[ctx.space];
  const secRef = useRef(), cvRef = useRef(), stageRef = useRef(), labRef = useRef(), xhRef = useRef(), coordRef = useRef(), tipRef = useRef(), api = useRef({});
  const [chap, setChap] = useState(0); const [tod, setTod] = useState(''); const [pick, setPick] = useState(null); const [night, setNight] = useState(false); const [ok, setOk] = useState(true); const [three, threeFailed] = useThree(); const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    if (threeFailed) { setOk(false); return; } if (!three) return;
    const T = three; const cv = cvRef.current, stage = stageRef.current;
    const renderer = new T.WebGLRenderer({ canvas: cv, antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75)); renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap;
    renderer.outputColorSpace = T.SRGBColorSpace; renderer.toneMapping = T.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
    const scene = new T.Scene(); const cam = new T.PerspectiveCamera(36, 1, .05, 200);
    const { W, D, H } = cfg; const loader = new T.TextureLoader();
    const tex = (url, rep) => { const t = loader.load(url); t.colorSpace = T.SRGBColorSpace; if (rep) { t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(rep[0], rep[1]); } t.anisotropy = 8; return t; };
    const CLAY = new T.Color('#EEE9E1');
    const wallCol = new T.Color(cfg.dark ? '#3B2A1E' : room.wall);
    const ground = new T.Mesh(new T.PlaneGeometry(80, 80), new T.MeshStandardMaterial({ color: '#EFE9DF', roughness: 1 })); ground.rotation.x = -Math.PI / 2; ground.position.y = -.002; ground.receiveShadow = true; scene.add(ground);
    const grid = new T.GridHelper(40, 80, 0x2B211A, 0x2B211A); grid.material.transparent = true; grid.material.opacity = .08; grid.position.y = .001; scene.add(grid);
    const fG = new T.PlaneGeometry(W, D); const floorClay = new T.Mesh(fG, new T.MeshStandardMaterial({ color: CLAY, roughness: .95 })); floorClay.rotation.x = -Math.PI / 2; floorClay.receiveShadow = true; scene.add(floorClay);
    const ft = texture(room.floor), tile = FLOOR_TILE[room.floor] || 2;
    const floorFin = new T.Mesh(fG, new T.MeshStandardMaterial({ map: tex(ft.url, [W / tile, D / tile]), roughness: room.floor === 'marble' ? .35 : .7, transparent: true, opacity: 0, polygonOffset: true, polygonOffsetFactor: -2 })); floorFin.rotation.x = -Math.PI / 2; floorFin.position.y = .002; floorFin.receiveShadow = true; scene.add(floorFin);
    const shapeWithHoles = (w, h, ops) => {
      const s = new T.Shape(); s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(w / 2, h); s.lineTo(-w / 2, h); s.lineTo(-w / 2, 0);
      ops.forEach(o => { const p = new T.Path(); const l = o.x - o.w / 2, r = o.x + o.w / 2; if (o.t === 'arch') { const top = o.y + o.h - o.w / 2; p.moveTo(l, o.y); p.lineTo(r, o.y); p.lineTo(r, top); p.absarc(o.x, top, o.w / 2, 0, Math.PI, false); p.lineTo(l, o.y); } else { p.moveTo(l, o.y); p.lineTo(r, o.y); p.lineTo(r, o.y + o.h); p.lineTo(l, o.y + o.h); p.lineTo(l, o.y); } s.holes.push(p); }); return s;
    };
    const walls = new T.Group(); scene.add(walls); const wallFins = [];
    const limeT = tex(texture('lime').url, [2, 1]); limeT.colorSpace = T.NoColorSpace;
    const mkWall = (shape, place) => {
      const g = new T.ExtrudeGeometry(shape, { depth: .22, bevelEnabled: false }); const clay = new T.Mesh(g, new T.MeshStandardMaterial({ color: CLAY, roughness: .95 })); clay.castShadow = clay.receiveShadow = true;
      const fin = new T.Mesh(g, new T.MeshStandardMaterial({ color: wallCol, bumpMap: cfg.dark ? null : limeT, bumpScale: .012, roughness: .92, transparent: true, opacity: 0, polygonOffset: true, polygonOffsetFactor: -2 })); fin.receiveShadow = true;
      [clay, fin].forEach(m => { place(m); walls.add(m); }); wallFins.push(fin);
    };
    mkWall(shapeWithHoles(W + .44, H, cfg.openings), m => { m.position.set(0, 0, -D / 2 - .22); });
    mkWall(shapeWithHoles(D, H, []), m => { m.rotation.y = Math.PI / 2; m.position.set(-W / 2 - .22, 0, 0); });
    mkWall(shapeWithHoles(D, H, []), m => { m.rotation.y = -Math.PI / 2; m.position.set(W / 2 + .22, 0, 0); });
    const mullMat = new T.MeshStandardMaterial({ color: '#2E2620', roughness: .6 }); cfg.openings.forEach(o => { if (o.t !== 'win') return; const v = new T.Mesh(new T.BoxGeometry(.04, o.h, .05), mullMat); v.position.set(o.x, o.y + o.h / 2, -D / 2 - .1); walls.add(v); const hz = new T.Mesh(new T.BoxGeometry(o.w, .04, .05), mullMat); hz.position.set(o.x, o.y + o.h * .62, -D / 2 - .1); walls.add(hz); });
    const ceil = new T.Mesh(new T.PlaneGeometry(W + .44, D), new T.MeshStandardMaterial({ color: '#F3EEE6', roughness: 1, transparent: true, opacity: 0, side: T.DoubleSide })); ceil.rotation.x = Math.PI / 2; ceil.position.y = H; scene.add(ceil);
    const sky = new T.Mesh(new T.PlaneGeometry(60, 24), new T.MeshBasicMaterial({ color: '#CFE0EA' })); sky.position.set(0, 6, -D / 2 - 4); scene.add(sky);
    const lerpMats = []; const pm = (fin, o = {}) => { const m = new T.MeshStandardMaterial({ color: CLAY.clone(), roughness: o.r ?? .7, metalness: o.m ?? 0 }); lerpMats.push([m, new T.Color(fin), o.em]); return m; };
    const propsG = new T.Group(); scene.add(propsG); const add = (geo, mat, x, y, z, sh = true) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = sh; m.receiveShadow = true; propsG.add(m); return m; };
    const glowMats = [];
    cfg.props.forEach(p => {
      if (p.k === 'bistro') { add(new T.CylinderGeometry(.36, .36, .03, 40), pm('#EDE7DD', { r: .35 }), p.x, .75, p.z); add(new T.CylinderGeometry(.035, .035, .72, 16), pm('#B58D52', { m: .7, r: .35 }), p.x, .38, p.z); add(new T.CylinderGeometry(.22, .24, .03, 32), pm('#B58D52', { m: .7, r: .35 }), p.x, .015, p.z); }
      if (p.k === 'shelf') { add(new T.BoxGeometry(p.w, .05, .28), pm('#9C7A55'), p.x, p.y, -D / 2 + .14); [-.5, -.15, .2, .45].forEach((dx, i) => add(new T.CylinderGeometry(.06 + i % 2 * .03, .07, .18 + i % 3 * .08, 20), pm(['#D9CBB5', '#A9634A', '#3D3530', '#EFE7DA'][i]), p.x + dx * p.w * .8, p.y + .12, -D / 2 + .14)); }
      if (p.k === 'counter') { add(new T.BoxGeometry(p.w, 1.02, .7), pm('#8E6C4C'), p.x, .51, p.z); add(new T.BoxGeometry(p.w + .06, .05, .76), pm('#ECE6DB', { r: .3 }), p.x, 1.045, p.z); }
      if (p.k === 'wainscot') { add(new T.BoxGeometry(W, 1.15, .04), pm('#6C6A4B', { r: .8 }), 0, .575, -D / 2 + .02, false); add(new T.BoxGeometry(W, .05, .07), pm('#5A583D'), 0, 1.17, -D / 2 + .035, false); }
      if (p.k === 'backbar') { for (let r = 0; r < 3; r++) { add(new T.BoxGeometry(p.w, .04, .3), pm('#B58D52', { m: .6, r: .4 }), p.x, 1.25 + r * .55, -D / 2 + .15); const strip = new T.MeshStandardMaterial({ color: '#2a1a10', emissive: new T.Color('#FFB25A'), emissiveIntensity: 0 }); glowMats.push(strip); add(new T.BoxGeometry(p.w, .02, .02), strip, p.x, 1.27 + r * .55, -D / 2 + .04, false); for (let b = 0; b < 9; b++) { const bh = .22 + ((b * 7 + r * 3) % 4) * .05; add(new T.CylinderGeometry(.035, .04, bh, 12), pm(['#6A3B1C', '#2F3B2A', '#C27A3A', '#8E3F35'][(b + r) % 4], { r: .25 }), p.x - p.w / 2 + .2 + b * (p.w - .4) / 8, 1.27 + r * .55 + bh / 2, -D / 2 + .15); } } add(new T.BoxGeometry(p.w + .4, 1.05, .6), pm('#3A2A1F'), p.x, .525, -D / 2 + .9); add(new T.BoxGeometry(p.w + .5, .05, .66), pm('#B58D52', { m: .6, r: .35 }), p.x, 1.075, -D / 2 + .9); }
    });
    const rugAnchor = cfg.items.find(i => !i.hang && ['sofa', 'sectional'].includes(byId(i.id).type)) || cfg.items[0];
    const rugW = Math.min(W - 1, cmW(rugAnchor.id) / 100 + 1.2), rugD = 2.6;
    const rug = new T.Mesh(new T.PlaneGeometry(rugW, rugD), new T.MeshStandardMaterial({ map: tex(texture('jute').url, [rugW * 1.6, rugD * 1.6]), roughness: 1, transparent: true, opacity: 0 })); rug.rotation.x = -Math.PI / 2; rug.position.set(rugAnchor.x, .006, rugAnchor.z + 1.1); rug.receiveShadow = true; scene.add(rug);
    const blob = (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(0,0,0,.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); return new T.CanvasTexture(c); })();
    const glowTex = (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,214,150,1)'); gr.addColorStop(.3, 'rgba(255,170,80,.35)'); gr.addColorStop(1, 'rgba(255,150,60,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); return new T.CanvasTexture(c); })();
    const pieces = []; const lamps = [];
    cfg.items.forEach((it, i) => {
      const p = byId(it.id); const ar = cutWH(it.id); const w = cmW(it.id) / 100, h = w * ar[1] / ar[0]; const map = tex(cut(it.id));
      const mat = new T.MeshStandardMaterial({ map, transparent: true, alphaTest: .45, side: T.DoubleSide, roughness: .85 });
      const mesh = new T.Mesh(new T.PlaneGeometry(w, h), mat); mesh.castShadow = true; mesh.customDepthMaterial = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking, map, alphaTest: .45 });
      const restY = it.hang ? H - h / 2 - .05 : h / 2; mesh.position.set(it.x, restY, it.z); mesh.userData = { it, restY, i, w, h }; scene.add(mesh);
      let shadow = null; if (!it.hang) { shadow = new T.Mesh(new T.PlaneGeometry(w * 1.05, Math.max(.5, (p.dimsCm?.d || w * 80) / 100)), new T.MeshBasicMaterial({ map: blob, transparent: true, depthWrite: false, opacity: 0 })); shadow.rotation.x = -Math.PI / 2; shadow.position.set(it.x, .008, it.z); scene.add(shadow); }
      else { const cord = new T.Mesh(new T.CylinderGeometry(.006, .006, .05, 6), new T.MeshBasicMaterial({ color: '#1E1B19' })); scene.add(cord); mesh.userData.cord = cord; }
      if (GLOW_AT[it.id]) { const g = GLOW_AT[it.id]; const light = new T.PointLight('#FFB868', 0, 7, 2); scene.add(light); const spr = new T.Sprite(new T.SpriteMaterial({ map: glowTex, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending })); spr.scale.set(w * 1.4, w * 1.4, 1); scene.add(spr); lamps.push({ light, spr, mesh, g }); }
      pieces.push({ mesh, shadow, p });
    });
    const ink = new T.LineBasicMaterial({ color: '#2B211A', transparent: true, opacity: .85 });
    const pts = []; const L = (a, b, c, d) => { pts.push(new T.Vector3(a, .01, b), new T.Vector3(c, .01, d)); };
    const bw = -D / 2; let cx = -W / 2;[...cfg.openings.filter(o => o.y < 1.2)].sort((a, b) => a.x - b.x).forEach(o => { L(cx, bw, o.x - o.w / 2, bw); L(o.x - o.w / 2, bw, o.x - o.w / 2, bw - .22); L(o.x + o.w / 2, bw, o.x + o.w / 2, bw - .22); cx = o.x + o.w / 2; }); L(cx, bw, W / 2, bw);
    L(-W / 2 - .22, bw - .22, W / 2 + .22, bw - .22); L(-W / 2, bw, -W / 2, D / 2); L(-W / 2 - .22, bw - .22, -W / 2 - .22, D / 2); L(W / 2, bw, W / 2, D / 2); L(W / 2 + .22, bw - .22, W / 2 + .22, D / 2);
    const planLines = new T.LineSegments(new T.BufferGeometry().setFromPoints(pts), ink); scene.add(planLines);
    const fp = []; cfg.items.forEach(it => { const p = byId(it.id); const w = cmW(it.id) / 100; if (it.hang) { const r = w / 2; for (let k = 0; k < 24; k++) { const a = k / 24 * Math.PI * 2, b = (k + 1) / 24 * Math.PI * 2; fp.push(new T.Vector3(it.x + Math.cos(a) * r, .012, it.z + Math.sin(a) * r), new T.Vector3(it.x + Math.cos(b) * r, .012, it.z + Math.sin(b) * r)); } return; } const d = (p.dimsCm?.d ?? w * 100) / 100 || w; const x0 = it.x - w / 2, x1 = it.x + w / 2, z0 = it.z - d / 2, z1 = it.z + d / 2;[[x0, z0, x1, z0], [x1, z0, x1, z1], [x1, z1, x0, z1], [x0, z1, x0, z0]].forEach(([a, b, c, e]) => fp.push(new T.Vector3(a, .012, b), new T.Vector3(c, .012, e))); });
    const fpMat = new T.LineDashedMaterial({ color: '#A65F2C', dashSize: .12, gapSize: .08, transparent: true, opacity: 1 }); const footLines = new T.LineSegments(new T.BufferGeometry().setFromPoints(fp), fpMat); footLines.computeLineDistances(); scene.add(footLines);
    const hemi = new T.HemisphereLight('#DDE7F0', '#B8A58C', .55 * LX); scene.add(hemi);
    const sun = new T.DirectionalLight('#FFF4E5', 2.2 * LX); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); const sc = sun.shadow.camera; sc.left = -9; sc.right = 9; sc.top = 9; sc.bottom = -9; sc.near = 1; sc.far = 40; sun.shadow.bias = -.0004; sun.shadow.normalBias = .02; scene.add(sun); scene.add(sun.target);
    const fill = new T.DirectionalLight('#FFF8EE', .35 * LX); fill.position.set(2, 4, 8); scene.add(fill);
    const C = (a, b, t) => new T.Color(a).lerp(new T.Color(b), t); const V = (a, b, t) => new T.Vector3().lerpVectors(a, b, t);
    const tri = (a, b, c, t) => t < .5 ? C(a, b, t * 2) : C(b, c, (t - .5) * 2); const triN = (a, b, c, t) => t < .5 ? a + (b - a) * t * 2 : b + (c - b) * (t - .5) * 2;
    const K = [{ p: new T.Vector3(-W * .24, Math.max(W, D) * 1.75, .01), l: new T.Vector3(-W * .24, 0, 0), u: new T.Vector3(0, 0, -1) }, { p: new T.Vector3(W * .8, W * .9, D * 1.55), l: new T.Vector3(-W * .16, .4, -.4), u: new T.Vector3(0, 1, 0) }, { p: new T.Vector3(0, 1.5, D / 2 + 3.4), l: new T.Vector3(0, 1.15, -D / 2), u: new T.Vector3(0, 1, 0) }, { p: new T.Vector3(.9, 1.42, D / 2 + 1.6), l: new T.Vector3(-.25, 1.1, -D / 2), u: new T.Vector3(0, 1, 0) }];
    const mouse = { x: 0, y: 0, nx: -9, ny: -9, in: false }; const ray = new T.Raycaster(); const ndc = new T.Vector2(); const floorPlane = new T.Plane(new T.Vector3(0, 1, 0), 0);
    let P = 0, todT = 0, hover = null, dirty = true, running = true, lastChap = -1, lastTod = '', lastNight = null, overrideT = null;
    const labels = [{ v: new T.Vector3(0, .02, D / 2 + .45), t: `${W.toFixed(1)} m` }, { v: new T.Vector3(W / 2 + .6, .02, 0), t: `${D.toFixed(1)} m` }, ...cfg.items.map(it => { const p = byId(it.id); return { v: new T.Vector3(it.x, .02, it.z), t: `${p.name} · ${cmW(it.id)} cm`, cog: 1 }; })];
    const labEl = labRef.current; labEl.innerHTML = labels.map(l => `<span class="rs-lab${l.cog ? ' cog' : ''}">${l.t}</span>`).join(''); const labNodes = [...labEl.children];
    const resize = () => { const r = stage.getBoundingClientRect(); renderer.setSize(r.width, r.height, false); cam.aspect = r.width / r.height; cam.fov = r.width / r.height < .8 ? 52 : 36; cam.updateProjectionMatrix(); dirty = true; }; resize();
    const ro = new ResizeObserver(resize); ro.observe(stage);
    const onScroll = () => { overrideT = null; const sec = secRef.current; if (!sec) return; const r = sec.getBoundingClientRect(); const total = Math.max(1, sec.offsetHeight - stage.offsetHeight); P = clamp01(-r.top / total); dirty = true; setScrolled(P > .01); };
    onScroll(); addEventListener('scroll', onScroll, { passive: true });
    const io = new IntersectionObserver(([e]) => { running = e.isIntersecting; if (running) loop(); }, { threshold: 0 }); io.observe(stage);
    const onMove = e => { const r = stage.getBoundingClientRect(); mouse.x = (e.clientX - r.left) / r.width * 2 - 1; mouse.y = -((e.clientY - r.top) / r.height * 2 - 1); mouse.px = e.clientX - r.left; mouse.py = e.clientY - r.top; mouse.in = true; dirty = true; };
    const onLeave = () => { mouse.in = false; dirty = true; };
    const onClick = () => { if (hover) { const v = hover.mesh.position.clone(); v.y += hover.mesh.userData.h / 2; v.project(cam); setPick({ id: hover.p.id, x: (v.x + 1) / 2 * 100, y: (1 - v.y) / 2 * 100, el: null }); } else setPick(null); };
    stage.addEventListener('pointermove', onMove); stage.addEventListener('pointerleave', onLeave); stage.addEventListener('click', onClick);
    api.current = { setT: t => { overrideT = t; dirty = true; }, clearT: () => { overrideT = null; } };
    const tmp = new T.Vector3();
    function frame() {
      const s1 = seg(P, 0, .12), s2 = seg(P, .12, .28), s3 = seg(P, .28, .44), s4 = clamp01((P - .36) / .16), s5 = seg(P, .52, .66), s6 = clamp01((P - .66) / .34);
      const t = overrideT != null ? overrideT : s6; todT = t;
      let a, b, k; if (P < .28) { a = K[0]; b = K[1]; k = s2; } else if (P < .44) { a = K[1]; b = K[2]; k = s3; } else { a = K[2]; b = K[3]; k = ease(clamp01((P - .44) / .56)); }
      const pos = V(a.p, b.p, k), look = V(a.l, b.l, k); const up = V(a.u, b.u, P < .28 ? Math.min(1, k * 1.6) : 1).normalize();
      const par = P > .4 ? 1 : 0; pos.x += mouse.in ? mouse.x * .25 * par : 0; pos.y += mouse.in ? mouse.y * .12 * par : 0;
      cam.position.copy(pos); cam.up.copy(up); cam.lookAt(look);
      planLines.geometry.setDrawRange(0, Math.floor(pts.length * Math.min(1, s1 * 1.25))); ink.opacity = .85 * (1 - s3);
      footLines.geometry.setDrawRange(0, Math.floor(fp.length * clamp01((s1 - .35) / .65))); fpMat.opacity = 1 - clamp01((P - .4) / .08);
      grid.material.opacity = .08 * (1 - s3);
      walls.scale.y = Math.max(.002, s2); walls.visible = s2 > .001; propsG.scale.y = Math.max(.002, clamp01((s2 - .4) / .6)); propsG.visible = s2 > .4;
      ceil.material.opacity = clamp01((P - .42) / .06); ceil.visible = P > .42;
      pieces.forEach(({ mesh, shadow }, i) => {
        const u = mesh.userData; const st = clamp01((s4 - i * .12) / .5); const e = 1 - Math.pow(1 - st, 3);
        const lift = (hover && hover.mesh === mesh) ? .06 : 0; mesh.position.y = u.restY + (1 - e) * (u.it.hang ? -1.2 : 2.4) + lift; mesh.visible = st > 0; mesh.material.opacity = 1;
        mesh.rotation.y = Math.atan2(cam.position.x - mesh.position.x, cam.position.z - mesh.position.z) * .85;
        mesh.material.emissive = mesh.material.emissive || new T.Color(0); mesh.material.emissive.setScalar(hover && hover.mesh === mesh ? .07 : 0);
        if (shadow) shadow.material.opacity = .7 * e * (1 - lift * 6);
        if (u.cord) { const top = H, bot = mesh.position.y + u.h / 2; u.cord.visible = st > 0 && P > .4; u.cord.scale.y = Math.max(.01, (top - bot) / .05); u.cord.position.set(mesh.position.x, (top + bot) / 2, mesh.position.z); }
      });
      floorFin.material.opacity = s5; wallFins.forEach((m, i) => m.material.opacity = clamp01(s5 * 1.3 - i * .15)); rug.material.opacity = s5;
      lerpMats.forEach(([m, c]) => m.color.copy(CLAY).lerp(c, s5));
      const dayK = s5 > 0 ? t : 0;
      sun.color.copy(tri('#FFF4E5', '#FFB46B', '#33406A', dayK)); sun.intensity = LX * (triN(2.3, 2.1, 0, dayK));
      sun.position.copy(dayK < .5 ? V(new T.Vector3(6, 7.5, -9), new T.Vector3(-7.5, 2.4, -7), dayK * 2) : new T.Vector3(-7.5, 2.4 - dayK * 2, -7));
      hemi.color.copy(tri('#DDE7F0', '#F4CFA2', '#1C2335', dayK)); hemi.groundColor.copy(tri('#B8A58C', '#A47E5A', '#1A1410', dayK)); hemi.intensity = LX * (triN(.6, .5, .07, dayK)); fill.intensity = LX * (triN(.35, .3, 0, dayK));
      sky.material.color.copy(tri('#CFE0EA', '#F0A866', '#070B16', dayK));
      const bg = tri('#F1ECE4', '#EADCC6', '#120E0B', dayK); renderer.setClearColor(bg); ground.material.color.copy(bg).lerp(new T.Color('#000'), .04);
      const lampK = clamp01((dayK - .55) / .3); lamps.forEach(l => { const m = l.mesh, u = m.userData; const gx = m.position.x + (l.g[0] / 100 - .5) * u.w, gy = m.position.y + (.5 - l.g[1] / 100) * u.h; l.light.position.set(gx, gy - .05, m.position.z + .05); l.light.intensity = LX * (lampK * 1.5 * (m.visible ? 1 : 0)); l.spr.position.set(gx, gy, m.position.z + .06); l.spr.material.opacity = lampK * .9 * (m.visible ? 1 : 0); });
      glowMats.forEach(g => g.emissiveIntensity = .3 + lampK * 2.4);
      renderer.toneMappingExposure = triN(1.05, 1.08, .92, dayK); if (stage) stage.style.setProperty('--vig', (clamp01((dayK - .55) / .4) * .75).toFixed(2));
      hover = null; if (mouse.in) {
        ndc.set(mouse.x, mouse.y); ray.setFromCamera(ndc, cam); const hits = ray.intersectObjects(pieces.map(p => p.mesh).filter(m => m.visible)); if (hits.length && P > .4) { hover = pieces.find(p => p.mesh === hits[0].object); }
        const hit = ray.ray.intersectPlane(floorPlane, tmp); if (coordRef.current) coordRef.current.textContent = hit && Math.abs(tmp.x) < W / 2 + 1 && Math.abs(tmp.z) < D / 2 + 1 ? `X ${tmp.x >= 0 ? '+' : ''}${tmp.x.toFixed(2)} m · Z ${tmp.z >= 0 ? '+' : ''}${tmp.z.toFixed(2)} m` : `X —  · Z —`;
        if (xhRef.current) { xhRef.current.style.transform = `translate(${mouse.px}px,${mouse.py}px)`; xhRef.current.style.opacity = P < .5 ? 1 : .35; }
      }
      stage.style.cursor = hover ? 'pointer' : 'crosshair';
      if (tipRef.current) { if (hover) { tipRef.current.style.opacity = 1; tipRef.current.style.transform = `translate(${mouse.px + 16}px,${mouse.py + 16}px)`; tipRef.current.textContent = hover.p.name + ' · tap to view'; } else tipRef.current.style.opacity = 0; }
      const lo = clamp01(1 - Math.abs(P - .14) / .14) * (P < .3 ? 1 : 0); labels.forEach((l, i) => { const n = labNodes[i]; tmp.copy(l.v).project(cam); n.style.transform = `translate(-50%,-50%) translate(${(tmp.x + 1) / 2 * stage.clientWidth}px,${(1 - tmp.y) / 2 * stage.clientHeight}px)`; n.style.opacity = (l.cog ? clamp01((s1 - .5) / .5) : s1) * lo; });
      renderer.render(scene, cam);
      const ch = P < .12 ? 0 : P < .3 ? 1 : P < .5 ? 2 : P < .66 ? 3 : 4; if (ch !== lastChap) { lastChap = ch; setChap(ch); }
      const mins = Math.round((7.5 * 60 + dayK * 15.5 * 60) / 10) * 10; const label = s5 > 0 || overrideT != null ? `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}` : ''; if (label !== lastTod) { lastTod = label; setTod(label); }
      const nn = dayK > .72 || (cfg.dark && P > .45); if (nn !== lastNight) { lastNight = nn; setNight(nn); setHeroInk(nn ? '#F4EADC' : '#2B211A', nn ? '#1C1510' : '#FBF8F2'); }
    }
    let raf = 0; function loop() { cancelAnimationFrame(raf); const tick = () => { if (!running) return; if (dirty || mouse.in || (P > .36 && P < .56)) { frame(); dirty = false; } raf = requestAnimationFrame(tick); }; tick(); }
    loop();
    return () => { running = false; cancelAnimationFrame(raf); removeEventListener('scroll', onScroll); ro.disconnect(); io.disconnect(); stage.removeEventListener('pointermove', onMove); stage.removeEventListener('pointerleave', onLeave); stage.removeEventListener('click', onClick); scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); }); } }); renderer.dispose(); };
  }, [ctx.space, three, threeFailed]);
  useEffect(() => setPick(null), [ctx.space]);
  const goChap = i => { const sec = secRef.current, st = stageRef.current; const top = sec.getBoundingClientRect().top + scrollY; const total = sec.offsetHeight - st.offsetHeight; scrollTo({ top: top + total * [.06, .25, .47, .62, .8][i], behavior: 'smooth' }); };
  const pickSpace = k => { ctx.setSpace(k); const sec = secRef.current; if (sec && sec.getBoundingClientRect().top < 0) scrollTo({ top: sec.getBoundingClientRect().top + scrollY, behavior: 'smooth' }); };
  const C3 = CHAPTERS[chap]; const P0 = pick && byId(pick.id); const ids = [...new Set(cfg.items.map(i => i.id))];
  return html`<section className="rh rs" ref=${secRef} style=${{ height: 'calc(6 * var(--app-h, 100svh))' }}>
    <div className=${'rs-stage' + (night ? ' night' : '')} ref=${stageRef}>
      <canvas ref=${cvRef} className="rs-cv" aria-label=${'3D study of a ' + sp.label.toLowerCase() + ' furnished with Louie Mae pieces'}></canvas>
      ${!ok && html`<div className="rs-fallback">3D needs WebGL, which isn't available in this browser.</div>`}
      <div className="rs-scrim" aria-hidden="true"></div><div className="rs-vig" aria-hidden="true"></div><div className="rs-labels" ref=${labRef} aria-hidden="true"></div>
      <div className="rs-frame" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <div className="rs-xh" ref=${xhRef} aria-hidden="true"><span></span><span></span></div>
      <div className="rs-tip" ref=${tipRef} aria-hidden="true"></div>
      <div className="rs-copy" onClick=${e => e.stopPropagation()}>
        <span className="rs-eye">Space study · ${sp.label} · ${String(chap + 1).padStart(2, '0')} ${C3[0]}</span>
        <h1 key=${chap + ctx.space}>${C3[1]}</h1>
        <p key=${'p' + chap + ctx.space}>${C3[2]}</p>
        ${chap >= 2 && html`<div className="rh-cta" style=${{ marginTop: 18 }}><button className="rh-pill solid" onClick=${() => ctx.toStudio(ids, sp.label + ' study')}>Build this room ${I('arrow', { width: 14 })}</button><button className="rh-pill" onClick=${() => { ids.forEach(id => ctx.addToTray(id, 1, null, true)); ctx.toast(ids.length + ' pieces added to ' + ctx.activeProject.name, { label: 'Open tray', fn: () => ctx.setTray(true) }); }}>Add all ${ids.length} pieces</button></div>`}
      </div>
      <ol className="rs-rail" onClick=${e => e.stopPropagation()}>${CHAPTERS.map((c, i) => html`<li key=${i}><button className=${i === chap ? 'on' : i < chap ? 'done' : ''} onClick=${() => goChap(i)}><span>${String(i + 1).padStart(2, '0')}</span><b>${c[0]}</b></button></li>`)}</ol>
      <nav className=${'rh-index rs-index' + (chap >= 2 ? ' compact' : '')} aria-label="Choose your space" onClick=${e => e.stopPropagation()}>${SPACE_KEYS.map(k => html`<button key=${k} className=${k === ctx.space ? 'on' : ''} aria-pressed=${k === ctx.space} onClick=${() => pickSpace(k)}>${SPACES[k].label}<sup>${STUDY[k].W}×${STUDY[k].D} m</sup></button>`)}</nav>
      <div className="rs-meta" onClick=${e => e.stopPropagation()}>
        <span className="rs-coord" ref=${coordRef}>X — · Z —</span>
        <span>${cfg.W.toFixed(1)} × ${cfg.D.toFixed(1)} × ${cfg.H.toFixed(1)} m · ${cfg.items.reduce((s, i) => s + byId(i.id).seats, 0)} seats</span>
        ${tod && html`<span className="rs-tod">${tod}<input type="range" min="0" max="1" step=".01" aria-label="Time of day" onInput=${e => api.current.setT && api.current.setT(+e.target.value)} onPointerUp=${() => { }} /></span>`}
      </div>
      <div className=${'rh-hint' + (scrolled ? ' gone' : '')}><span>Scroll to build the room</span><i></i></div>
      ${P0 && html`<div className="rh-card" style=${{ left: `clamp(160px, ${pick.x}%, calc(100% - 160px))`, top: `max(250px, ${pick.y}%)` }} onClick=${e => e.stopPropagation()} role="dialog" aria-label=${P0.name}>
        <button className="rh-x" aria-label="Close" onClick=${() => setPick(null)}>${I('x', { width: 14 })}</button>
        <span className="mono">${P0.sku} · ${MAT[P0.mat]} · ≈ ${cmW(P0.id)} cm</span><h3>${P0.name}</h3><p>${P0.line}</p>
        <div className="rh-price"><b>${ctx.mode === 'trade' ? fmt(tp(P0), true) : fmt(P0.price, true)}</b>${ctx.mode === 'trade' && html`<s>${fmt(P0.price, true)}</s>`}</div>
        <div className="rh-card-act"><button className="rh-btn solid sm" onClick=${() => ctx.addToTray(P0.id, 1, null)}>${I('plus', { width: 15 })} Add to tray</button><button className="rh-btn sm" onClick=${() => ctx.openPin(P0.id)}>Details</button></div>
      </div>`}
    </div>
  </section>`;
}
