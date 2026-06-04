const THREE = window.THREE;

if (!THREE) {
  throw new Error("Three.js did not load.");
}

const CELL = 8;
const WALL_H = 3.05;
const WALL_THICK = 0.22;
const PLAYER_RADIUS = 0.42;
const PLAYER_HEIGHT = 1.62;
const RENDER_RADIUS = 3;
const MAP_LIMIT = 260;
const MAX_ACTIVE_LIGHTS = 12;
const TARGET_PIXEL_RATIO = Math.min(window.devicePixelRatio || 1, 1.35);

const DIRS = {
  N: { dx: 0, dz: -1 },
  S: { dx: 0, dz: 1 },
  E: { dx: 1, dz: 0 },
  W: { dx: -1, dz: 0 },
};

const OPPOSITE = { N: "S", S: "N", E: "W", W: "E" };
const WALL_EDGE_DIRS = ["N", "W"];

const canvas = document.querySelector("#world");
const startButton = document.querySelector("#startButton");
const intro = document.querySelector("#intro");
const levelName = document.querySelector("#levelName");
const clock = document.querySelector("#clock");
const coords = document.querySelector("#coords");
const hum = document.querySelector("#hum");
const exposure = document.querySelector("#exposure");
const promptEl = document.querySelector("#prompt");
const logLines = document.querySelector("#logLines");
const mapCanvas = document.querySelector("#memoryMap");
const mapCtx = mapCanvas.getContext("2d");
const CHAOS_MODE = new URLSearchParams(window.location.search).has("chaos");

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: "high-performance",
});

renderer.setPixelRatio(TARGET_PIXEL_RATIO);
renderer.setSize(window.innerWidth, window.innerHeight);
if ("outputColorSpace" in renderer && THREE.SRGBColorSpace) {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
} else if ("outputEncoding" in renderer && THREE.sRGBEncoding) {
  renderer.outputEncoding = THREE.sRGBEncoding;
}
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.82;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b160b);
scene.fog = new THREE.FogExp2(0xc4ad5b, 0.036);

const camera = new THREE.PerspectiveCamera(
  73,
  window.innerWidth / window.innerHeight,
  0.05,
  120,
);
camera.rotation.order = "YXZ";

const ambient = new THREE.HemisphereLight(0xfff0a8, 0x231604, 0.36);
scene.add(ambient);

const REALMS = {
  level0: {
    label: "Level 0 / The Lobby",
    shortLabel: "The Lobby",
    bg: 0x1b160b,
    fog: 0xc4ad5b,
    fogDensity: 0.036,
    ambientSky: 0xfff0a8,
    ambientGround: 0x231604,
    ambient: 0.36,
    humBase: 59.8,
    log: "You land in familiar yellow light. Familiar is not the same as safe.",
  },
  level1: {
    label: "Level 1 / service halls",
    shortLabel: "Service Halls",
    bg: 0x11100c,
    fog: 0x8a8065,
    fogDensity: 0.044,
    ambientSky: 0xf2d69a,
    ambientGround: 0x181512,
    ambient: 0.28,
    humBase: 51.2,
    log: "Concrete takes over. Pipes answer the lights with a slower hum.",
  },
  poolrooms: {
    label: "Sublevel / flooded tile",
    shortLabel: "Flooded Tile",
    bg: 0x071716,
    fog: 0x6fb6aa,
    fogDensity: 0.05,
    ambientSky: 0xb8fff2,
    ambientGround: 0x071a19,
    ambient: 0.44,
    humBase: 47.6,
    log: "The carpet is gone. Water carries the light farther than the hall should allow.",
  },
};

const REALM_ORDER = ["level0", "level1", "poolrooms"];

const state = {
  seed: Math.floor(Math.random() * 1_900_000_000),
  realm: "level0",
  started: false,
  locked: false,
  cleanVideo: false,
  muted: false,
  yaw: 0,
  pitch: 0,
  elapsed: 0,
  lastMapDraw: 0,
  lastLightBudget: 0,
  lastQualityCheck: 0,
  frameCost: 16,
  pixelRatio: TARGET_PIXEL_RATIO,
  lastCellKey: "",
  lastStep: 0,
  walkBob: 0,
  exposure: 0,
  anomalyHeat: 0,
  blackoutUntil: 0,
  signalUntil: 0,
  mapLieUntil: 0,
  directorNextAt: CHAOS_MODE ? 5 : 24,
  directorEventIndex: 0,
  lastDirectorLog: -60,
  entity: null,
  entityCooldownUntil: CHAOS_MODE ? 8 : 34,
  nearestAnomaly: null,
  nearestAnomalyDistance: Infinity,
  player: new THREE.Vector3(CELL * 0.5, PLAYER_HEIGHT, CELL * 0.5),
};

const keys = new Set();
const cells = new Map();
const visited = new Map();
const breadcrumbs = [];
const logHistory = [];
const activeAnomalies = [];

const debugApi = {
  info: () => ({
    cells: cells.size,
    visited: visited.size,
    breadcrumbs: breadcrumbs.length,
    activeAnomalies: activeAnomalies.length,
    realm: state.realm,
    anomalyHeat: state.anomalyHeat,
    pixelRatio: state.pixelRatio,
    frameCost: state.frameCost,
    entity: Boolean(state.entity),
    player: {
      x: state.player.x,
      y: state.player.y,
      z: state.player.z,
    },
    started: state.started,
    seed: state.seed,
    elapsed: state.elapsed,
  }),
};

window.__INFINITE_LOBBY__ = debugApi;
window.lobbyDebug = debugApi;

const clockTimer = new THREE.Clock();
const ownedMaterials = new WeakSet();
const ownedGeometries = new WeakSet();

const sharedGeometries = {
  box: new THREE.BoxGeometry(1, 1, 1),
  plane: new THREE.PlaneGeometry(1, 1),
  pipe: new THREE.CylinderGeometry(0.07, 0.07, 1, 10),
  rift: new THREE.RingGeometry(0.34, 1.0, 48),
  threshold: new THREE.PlaneGeometry(1, 1),
  breadcrumb: new THREE.RingGeometry(0.14, 0.24, 18),
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function cellKey(cx, cz) {
  return `${cx},${cz}`;
}

function hashInt(a, b, c = 0) {
  let h =
    Math.imul(a | 0, 374761393) ^
    Math.imul(b | 0, 668265263) ^
    Math.imul((c + state.seed) | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function rand(a, b, c = 0) {
  return hashInt(a, b, c) / 4294967296;
}

function signedRand(a, b, c = 0) {
  return rand(a, b, c) * 2 - 1;
}

function makeTexture(size, painter, repeatX = 1, repeatY = 1) {
  const textureCanvas = document.createElement("canvas");
  textureCanvas.width = size;
  textureCanvas.height = size;
  const context = textureCanvas.getContext("2d");
  painter(context, size);
  const texture = new THREE.CanvasTexture(textureCanvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  if ("colorSpace" in texture && THREE.SRGBColorSpace) {
    texture.colorSpace = THREE.SRGBColorSpace;
  } else if (THREE.sRGBEncoding) {
    texture.encoding = THREE.sRGBEncoding;
  }
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return texture;
}

function paintWallpaper(ctx, size) {
  ctx.fillStyle = "#c4ad4a";
  ctx.fillRect(0, 0, size, size);

  for (let x = 0; x < size; x += 64) {
    const tint = x % 128 === 0 ? "rgba(255,244,150,0.05)" : "rgba(55,39,7,0.05)";
    ctx.fillStyle = tint;
    ctx.fillRect(x, 0, 32, size);
  }

  ctx.strokeStyle = "rgba(66,48,11,0.18)";
  ctx.lineWidth = 1;
  for (let y = 18; y < size; y += 44) {
    ctx.beginPath();
    for (let x = 0; x <= size; x += 8) {
      const wave = Math.sin((x + y) * 0.05) * 4;
      if (x === 0) ctx.moveTo(x, y + wave);
      else ctx.lineTo(x, y + wave);
    }
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(255,244,170,0.12)";
  for (let x = 24; x < size; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.bezierCurveTo(x + 18, 60, x - 18, 120, x, 180);
    ctx.bezierCurveTo(x + 18, 240, x - 18, 300, x, 360);
    ctx.bezierCurveTo(x + 18, 420, x - 18, 480, x, size);
    ctx.stroke();
  }

  for (let i = 0; i < 900; i += 1) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const alpha = Math.random() * 0.08;
    ctx.fillStyle = Math.random() > 0.5
      ? `rgba(255,245,160,${alpha})`
      : `rgba(46,33,8,${alpha})`;
    ctx.fillRect(x, y, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
}

function paintCarpet(ctx, size) {
  ctx.fillStyle = "#7f6735";
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 5000; i += 1) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const len = 2 + Math.random() * 8;
    const alpha = 0.04 + Math.random() * 0.12;
    ctx.strokeStyle = Math.random() > 0.55
      ? `rgba(235,205,112,${alpha})`
      : `rgba(28,20,9,${alpha})`;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + len, y + signedTextureNoise(i) * 2);
    ctx.stroke();
  }

  for (let i = 0; i < 80; i += 1) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 12 + Math.random() * 42;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, r);
    gradient.addColorStop(0, "rgba(35,25,10,0.13)");
    gradient.addColorStop(1, "rgba(35,25,10,0)");
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function signedTextureNoise(i) {
  return Math.sin(i * 12.9898) * 43758.5453 % 1;
}

function paintCeiling(ctx, size) {
  ctx.fillStyle = "#c1b26f";
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "rgba(60,49,18,0.34)";
  ctx.lineWidth = 3;
  for (let x = 0; x <= size; x += 128) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }
  for (let y = 0; y <= size; y += 96) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }
  for (let i = 0; i < 900; i += 1) {
    const alpha = Math.random() * 0.08;
    ctx.fillStyle = `rgba(45,35,10,${alpha})`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 1 + Math.random() * 3, 1 + Math.random() * 3);
  }
}

function paintConcrete(ctx, size) {
  ctx.fillStyle = "#8d856d";
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 2400; i += 1) {
    const alpha = 0.04 + Math.random() * 0.1;
    ctx.fillStyle = Math.random() > 0.5
      ? `rgba(255,255,230,${alpha})`
      : `rgba(18,18,14,${alpha})`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 1 + Math.random() * 5, 1 + Math.random() * 5);
  }
  ctx.strokeStyle = "rgba(20,18,14,0.22)";
  for (let y = 64; y < size; y += 128) {
    ctx.beginPath();
    ctx.moveTo(0, y + Math.random() * 10);
    ctx.lineTo(size, y + Math.random() * 10);
    ctx.stroke();
  }
}

function paintPoolTile(ctx, size) {
  ctx.fillStyle = "#c8e1d7";
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = "rgba(32, 86, 82, 0.36)";
  ctx.lineWidth = 2;
  for (let x = 0; x <= size; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }
  for (let y = 0; y <= size; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  for (let i = 0; i < 2200; i += 1) {
    const alpha = 0.03 + Math.random() * 0.08;
    ctx.fillStyle = Math.random() > 0.5
      ? `rgba(255,255,245,${alpha})`
      : `rgba(12,55,56,${alpha})`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 1 + Math.random() * 4, 1 + Math.random() * 4);
  }

  for (let i = 0; i < 34; i += 1) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 18 + Math.random() * 54;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, r);
    gradient.addColorStop(0, "rgba(61, 156, 151, 0.12)");
    gradient.addColorStop(1, "rgba(61, 156, 151, 0)");
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function paintStain(ctx, size) {
  ctx.clearRect(0, 0, size, size);
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(47,31,9,0.42)");
  gradient.addColorStop(0.45, "rgba(67,45,14,0.2)");
  gradient.addColorStop(1, "rgba(67,45,14,0)");
  ctx.fillStyle = gradient;
  ctx.beginPath();
  for (let i = 0; i < 18; i += 1) {
    const angle = (i / 18) * Math.PI * 2;
    const radius = size * (0.33 + Math.random() * 0.18);
    const x = size / 2 + Math.cos(angle) * radius;
    const y = size / 2 + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

const textures = {
  wallpaper: makeTexture(512, paintWallpaper, 1.8, 1.4),
  carpet: makeTexture(512, paintCarpet, 2.8, 2.8),
  ceiling: makeTexture(512, paintCeiling, 1.7, 1.7),
  concrete: makeTexture(512, paintConcrete, 2.2, 1.6),
  poolTile: makeTexture(512, paintPoolTile, 2.0, 2.0),
  stain: makeTexture(256, paintStain, 1, 1),
};

const materials = {
  wall: new THREE.MeshStandardMaterial({
    map: textures.wallpaper,
    color: 0xf4df6b,
    roughness: 0.94,
    metalness: 0.02,
  }),
  manilaWall: new THREE.MeshStandardMaterial({
    map: textures.wallpaper,
    color: 0xe8c876,
    roughness: 0.98,
  }),
  peelWall: new THREE.MeshStandardMaterial({
    map: textures.wallpaper,
    color: 0xd0ba63,
    roughness: 1,
  }),
  serviceWall: new THREE.MeshStandardMaterial({
    map: textures.concrete,
    color: 0x9b917a,
    roughness: 1,
  }),
  floor: new THREE.MeshStandardMaterial({
    map: textures.carpet,
    color: 0xa9853f,
    roughness: 1,
    side: THREE.DoubleSide,
  }),
  serviceFloor: new THREE.MeshStandardMaterial({
    map: textures.concrete,
    color: 0x77705f,
    roughness: 1,
    side: THREE.DoubleSide,
  }),
  poolWall: new THREE.MeshStandardMaterial({
    map: textures.poolTile,
    color: 0xc8efe4,
    roughness: 0.72,
  }),
  poolFloor: new THREE.MeshStandardMaterial({
    map: textures.poolTile,
    color: 0xa8d8cf,
    roughness: 0.58,
    side: THREE.DoubleSide,
  }),
  water: new THREE.MeshBasicMaterial({
    color: 0x78cfc6,
    transparent: true,
    opacity: 0.22,
    side: THREE.DoubleSide,
    depthWrite: false,
  }),
  ceiling: new THREE.MeshStandardMaterial({
    map: textures.ceiling,
    color: 0xe5d78c,
    roughness: 1,
    side: THREE.DoubleSide,
  }),
  trim: new THREE.MeshStandardMaterial({
    color: 0x7d6229,
    roughness: 0.9,
  }),
  outlet: new THREE.MeshStandardMaterial({
    color: 0x1c160d,
    roughness: 0.76,
  }),
  stain: new THREE.MeshBasicMaterial({
    map: textures.stain,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
    side: THREE.DoubleSide,
  }),
  dark: new THREE.MeshBasicMaterial({
    color: 0x030302,
    transparent: true,
    opacity: 0.78,
  }),
  entityEye: new THREE.MeshBasicMaterial({
    color: 0xffe887,
    transparent: true,
    opacity: 0.85,
  }),
  breadcrumb: new THREE.MeshBasicMaterial({
    color: 0xffe77c,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
  }),
};

function markOwned(material) {
  ownedMaterials.add(material);
  return material;
}

function markOwnedGeometry(geometry) {
  ownedGeometries.add(geometry);
  return geometry;
}

function materialForCell(kind) {
  if (kind === "pool") return materials.poolWall;
  if (kind === "service") return materials.serviceWall;
  if (kind === "pipe") return materials.serviceWall;
  if (kind === "manila") return materials.manilaWall;
  if (kind === "peel" || kind === "dead" || kind === "threshold") return materials.peelWall;
  return materials.wall;
}

function floorForCell(kind) {
  if (kind === "pool") return materials.poolFloor;
  return kind === "service" || kind === "pipe" ? materials.serviceFloor : materials.floor;
}

function ceilingHeightForCell(cx, cz, kind) {
  if (kind === "low") return 2.34;
  if (kind === "pool") return 3.38;
  if (kind === "service") return 2.72;
  if (kind === "pipe") return 2.58;
  return WALL_H + signedRand(cx, cz, 30) * 0.14;
}

function edgeMeta(cx, cz, dir) {
  if (dir === "E") return { x: cx, z: cz, axis: 0 };
  if (dir === "W") return { x: cx - 1, z: cz, axis: 0 };
  if (dir === "S") return { x: cx, z: cz, axis: 1 };
  return { x: cx, z: cz - 1, axis: 1 };
}

function parentDirection(cx, cz) {
  if (cx === 0 && cz === 0) return null;
  const options = [];
  if (cx > 0) options.push("W");
  if (cx < 0) options.push("E");
  if (cz > 0) options.push("N");
  if (cz < 0) options.push("S");
  if (options.length === 1) return options[0];
  const preferX = Math.abs(cx) > Math.abs(cz);
  if (Math.abs(cx) === Math.abs(cz)) {
    return options[Math.floor(rand(cx, cz, 501) * options.length)];
  }
  return options.find((dir) => (preferX ? dir === "W" || dir === "E" : dir === "N" || dir === "S"));
}

function forcedEdgeOpen(cx, cz, dir) {
  const next = DIRS[dir];
  const nx = cx + next.dx;
  const nz = cz + next.dz;
  return parentDirection(cx, cz) === dir || parentDirection(nx, nz) === OPPOSITE[dir];
}

function edgeOpen(cx, cz, dir) {
  const meta = edgeMeta(cx, cz, dir);
  const baseOpen = rand(meta.x, meta.z, meta.axis + 700) < 0.52;
  return forcedEdgeOpen(cx, cz, dir) || baseOpen;
}

function doorwayInfo(cx, cz, dir) {
  const meta = edgeMeta(cx, cz, dir);
  const width = 2.35 + rand(meta.x, meta.z, meta.axis + 902) * 1.9;
  const center = CELL * 0.5 + signedRand(meta.x, meta.z, meta.axis + 903) * 1.15;
  const start = clamp(center - width * 0.5, 0.95, CELL - 1.35);
  const end = clamp(center + width * 0.5, start + 1.45, CELL - 0.95);
  return { start, end };
}

function cellKind(cx, cz) {
  if (cx === 0 && cz === 0) return "origin";
  const distance = Math.hypot(cx, cz);
  const r = rand(cx, cz, 42);

  if (state.realm === "poolrooms") {
    if (distance > 5 && r < 0.045) return "rift";
    if (r < 0.52) return "pool";
    if (r < 0.68) return "pipe";
    if (r < 0.76) return "dead";
    if (r < 0.84) return "threshold";
    return "pool";
  }

  if (state.realm === "level1") {
    if (distance > 5 && r < 0.04) return "rift";
    if (r < 0.28) return "service";
    if (r < 0.42) return "pipe";
    if (r < 0.54) return "dead";
    if (r < 0.64) return "low";
    if (r < 0.7) return "threshold";
    return "lobby";
  }

  if (distance > 8 && r < 0.026) return "rift";
  if (r < 0.052) return "manila";
  if (distance > 12 && r < 0.095) return "service";
  if (r < 0.145) return "dead";
  if (r < 0.19) return "low";
  if (r < 0.255) return "peel";
  if (distance > 6 && r < 0.285) return "threshold";
  return "lobby";
}

function nextRealmForCell(cx, cz) {
  const currentIndex = REALM_ORDER.indexOf(state.realm);
  const offset = 1 + Math.floor(rand(cx, cz, 605) * (REALM_ORDER.length - 1));
  return REALM_ORDER[(currentIndex + offset) % REALM_ORDER.length];
}

function addBox(group, width, height, depth, x, y, z, material) {
  const mesh = new THREE.Mesh(sharedGeometries.box, material);
  mesh.position.set(x, y, z);
  mesh.scale.set(width, height, depth);
  group.add(mesh);
  return mesh;
}

function addPlane(group, width, height, x, y, z, material, rx = 0, ry = 0, rz = 0) {
  const mesh = new THREE.Mesh(sharedGeometries.plane, material);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  mesh.scale.set(width, height, 1);
  group.add(mesh);
  return mesh;
}

function addSegmentDetails(group, dir, a, b, cx, cz, h, kind) {
  if (b - a < 0.7) return;
  const ox = cx * CELL;
  const oz = cz * CELL;
  const outletChance = kind === "service" ? 0.18 : 0.36;

  if (dir === "N") {
    const x = ox + (a + b) * 0.5;
    const z = oz + WALL_THICK * 0.56;
    addBox(group, b - a, 0.1, 0.055, x, 0.2, z, materials.trim);
    addBox(group, b - a, 0.08, 0.05, x, h - 0.18, z, materials.trim);
    if (rand(cx, cz, Math.floor(a * 100) + 9) < outletChance) {
      addBox(group, 0.24, 0.16, 0.022, ox + a + (b - a) * rand(cx, cz, 707), 0.62, z + 0.012, materials.outlet);
    }
  }

  if (dir === "W") {
    const x = ox + WALL_THICK * 0.56;
    const z = oz + (a + b) * 0.5;
    addBox(group, 0.055, 0.1, b - a, x, 0.2, z, materials.trim);
    addBox(group, 0.05, 0.08, b - a, x, h - 0.18, z, materials.trim);
    if (rand(cx, cz, Math.floor(a * 100) + 19) < outletChance) {
      addBox(group, 0.022, 0.16, 0.24, x + 0.012, 0.62, oz + a + (b - a) * rand(cx, cz, 709), materials.outlet);
    }
  }
}

function addWallEdge(group, cx, cz, dir, h, material, kind) {
  const ox = cx * CELL;
  const oz = cz * CELL;
  const open = edgeOpen(cx, cz, dir);
  const segments = [];
  if (open) {
    const door = doorwayInfo(cx, cz, dir);
    segments.push([0, door.start], [door.end, CELL]);
  } else {
    segments.push([0, CELL]);
  }

  for (const [a, b] of segments) {
    const length = b - a;
    if (length < 0.18) continue;
    if (dir === "N") {
      addBox(group, length, h, WALL_THICK, ox + (a + b) * 0.5, h * 0.5, oz, material);
    } else {
      addBox(group, WALL_THICK, h, length, ox, h * 0.5, oz + (a + b) * 0.5, material);
    }
    addSegmentDetails(group, dir, a, b, cx, cz, h, kind);
  }
}

function addFluorescents(group, record, cx, cz, h, kind) {
  const ox = cx * CELL;
  const oz = cz * CELL;
  const count = kind === "dead" ? 1 : 1 + (rand(cx, cz, 98) > 0.74 || kind === "pool" ? 1 : 0);
  const isOrange = kind === "manila" || kind === "service" || kind === "pipe";
  const color = kind === "pool" ? 0xa9fff0 : isOrange ? 0xffc66d : 0xfff2a4;

  for (let i = 0; i < count; i += 1) {
    const horizontal = rand(cx, cz, 110 + i) > 0.5;
    const x = ox + CELL * (0.22 + rand(cx, cz, 120 + i) * 0.56);
    const z = oz + CELL * (0.22 + rand(cx, cz, 130 + i) * 0.56);
    const mat = markOwned(
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: kind === "dead" ? 0.38 : 0.92,
      }),
    );
    const fixture = addBox(
      group,
      horizontal ? 2.25 : 0.32,
      0.055,
      horizontal ? 0.32 : 2.25,
      x,
      h - 0.04,
      z,
      mat,
    );
    const light = new THREE.PointLight(color, kind === "dead" ? 0.4 : 1.12, 10, 2.1);
    light.position.set(x, h - 0.28, z);
    light.visible = false;
    group.add(light);
    record.fixtures.push({
      mesh: fixture,
      material: mat,
      light,
      position: light.position.clone(),
      seed: rand(cx, cz, 140 + i) * 10,
      base: kind === "dead" ? 0.28 : 0.95 + rand(cx, cz, 150 + i) * 0.32,
      dead: kind === "dead",
    });
  }
}

function addFloorStains(group, cx, cz, kind) {
  if (kind === "service" || kind === "pipe" || kind === "pool") return;
  const ox = cx * CELL;
  const oz = cz * CELL;
  const count = rand(cx, cz, 160) > 0.35 ? 1 : 0;
  for (let i = 0; i < count; i += 1) {
    const size = 1.0 + rand(cx, cz, 161 + i) * 1.8;
    const stainMat = markOwned(materials.stain.clone());
    stainMat.opacity = 0.18 + rand(cx, cz, 162 + i) * 0.34;
    const stain = addPlane(
      group,
      size,
      size * (0.7 + rand(cx, cz, 163 + i) * 0.5),
      ox + CELL * (0.16 + rand(cx, cz, 164 + i) * 0.68),
      0.012,
      oz + CELL * (0.16 + rand(cx, cz, 165 + i) * 0.68),
      stainMat,
      -Math.PI / 2,
      0,
      rand(cx, cz, 166 + i) * Math.PI,
    );
    stain.renderOrder = 1;
  }
}

function addPoolDetails(group, record, cx, cz, h) {
  const ox = cx * CELL;
  const oz = cz * CELL;

  const water = addPlane(
    group,
    CELL * 0.92,
    CELL * 0.92,
    ox + CELL * 0.5,
    0.045,
    oz + CELL * 0.5,
    markOwned(materials.water.clone()),
    -Math.PI / 2,
  );
  water.renderOrder = 2;
  water.userData.waveSeed = rand(cx, cz, 205) * 100;
  record.water.push(water);

  if (rand(cx, cz, 206) < 0.45) {
    const dividerX = ox + CELL * (0.3 + rand(cx, cz, 207) * 0.4);
    addBox(group, 0.22, 0.9, CELL * 0.64, dividerX, 0.45, oz + CELL * 0.5, materials.poolWall);
    record.obstacles.push({
      minX: dividerX - 0.11,
      maxX: dividerX + 0.11,
      minZ: oz + CELL * 0.18,
      maxZ: oz + CELL * 0.82,
    });
  }

  if (rand(cx, cz, 208) < 0.36) {
    const glowMat = markOwned(
      new THREE.MeshBasicMaterial({
        color: 0x8ffced,
        transparent: true,
        opacity: 0.58,
      }),
    );
    addBox(group, 1.9, 0.035, 0.18, ox + CELL * 0.5, h - 0.08, oz + CELL * (0.2 + rand(cx, cz, 209) * 0.6), glowMat);
  }
}

function addObstacles(group, record, cx, cz, h, kind) {
  if (rand(cx, cz, 220) < 0.42) {
    const ox = cx * CELL;
    const oz = cz * CELL;
    const sx = 0.42 + rand(cx, cz, 221) * 0.36;
    const sz = 0.42 + rand(cx, cz, 222) * 0.36;
    const px = ox + CELL * (0.25 + rand(cx, cz, 223) * 0.5);
    const pz = oz + CELL * (0.25 + rand(cx, cz, 224) * 0.5);
    const mat = kind === "service" ? materials.serviceWall : materialForCell(kind);
    addBox(group, sx, h, sz, px, h * 0.5, pz, mat);
    record.obstacles.push({
      minX: px - sx * 0.5,
      maxX: px + sx * 0.5,
      minZ: pz - sz * 0.5,
      maxZ: pz + sz * 0.5,
    });
  }

  if ((kind === "service" || kind === "pipe") && rand(cx, cz, 230) < 0.72) {
    const ox = cx * CELL;
    const oz = cz * CELL;
    const pipeMat = new THREE.MeshStandardMaterial({ color: 0x2c2a23, roughness: 0.7, metalness: 0.25 });
    markOwned(pipeMat);
    const pipe = new THREE.Mesh(sharedGeometries.pipe, pipeMat);
    pipe.rotation.z = Math.PI / 2;
    pipe.scale.set(1, CELL * 0.78, 1);
    pipe.position.set(ox + CELL * 0.5, h - 0.35, oz + CELL * (0.18 + rand(cx, cz, 231) * 0.64));
    group.add(pipe);
  }
}

function addRift(group, record, cx, cz, h, type = "rift") {
  const ox = cx * CELL;
  const oz = cz * CELL;
  const x = ox + CELL * (0.28 + rand(cx, cz, 310) * 0.44);
  const z = oz + CELL * (0.28 + rand(cx, cz, 311) * 0.44);
  const targetRealm = nextRealmForCell(cx, cz);
  const color = targetRealm === "poolrooms" ? 0x9dfff0 : targetRealm === "level1" ? 0xffbf7a : 0xffef95;
  const mat = markOwned(
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: type === "threshold" ? 0.34 : 0.42,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  const ring = new THREE.Mesh(type === "threshold" ? sharedGeometries.threshold : sharedGeometries.rift, mat);
  if (type === "threshold") ring.scale.set(1.05, 2.05, 1);
  ring.position.set(x, clamp(h * 0.46, 1.0, 1.45), z);
  ring.rotation.y = rand(cx, cz, 312) * Math.PI;
  ring.userData.spin = signedRand(cx, cz, 313) * 0.12;
  group.add(ring);

  if (type === "threshold") {
    addBox(group, 1.25, 2.24, 0.06, x, 1.12, z - 0.035, materials.dark);
    addBox(group, 0.09, 2.35, 0.09, x - 0.68, 1.17, z, materials.trim);
    addBox(group, 0.09, 2.35, 0.09, x + 0.68, 1.17, z, materials.trim);
    addBox(group, 1.45, 0.09, 0.09, x, 2.34, z, materials.trim);
  }

  const glow = new THREE.PointLight(color, type === "threshold" ? 0.62 : 0.85, 6, 2);
  glow.position.set(x, 1.35, z);
  glow.visible = false;
  group.add(glow);

  record.anomalies.push({ position: ring.position.clone(), mesh: ring, glow, type, targetRealm });
}

function addEcho(group, record, cx, cz, h) {
  const distance = Math.hypot(cx, cz);
  if (distance < 12 || rand(cx, cz, 340) > 0.026) return;
  const ox = cx * CELL;
  const oz = cz * CELL;
  const echo = new THREE.Group();
  const x = ox + CELL * (0.22 + rand(cx, cz, 341) * 0.56);
  const z = oz + CELL * (0.22 + rand(cx, cz, 342) * 0.56);
  const body = addBox(echo, 0.28, 1.35, 0.18, 0, 0.72, 0, materials.dark);
  const head = addBox(echo, 0.22, 0.22, 0.2, 0, 1.5, 0, materials.dark);
  body.material = materials.dark;
  head.material = materials.dark;
  echo.position.set(x, 0, z);
  echo.rotation.y = rand(cx, cz, 343) * Math.PI * 2;
  group.add(echo);
  record.echoes.push(echo);
}

function createCell(cx, cz) {
  const key = cellKey(cx, cz);
  const group = new THREE.Group();
  group.name = `cell_${key}`;

  const kind = cellKind(cx, cz);
  const h = ceilingHeightForCell(cx, cz, kind);
  const ox = cx * CELL;
  const oz = cz * CELL;
  const record = {
    key,
    cx,
    cz,
    kind,
    h,
    group,
    fixtures: [],
    obstacles: [],
    anomalies: [],
    echoes: [],
    water: [],
  };

  addPlane(group, CELL, CELL, ox + CELL * 0.5, 0, oz + CELL * 0.5, floorForCell(kind), -Math.PI / 2);
  addPlane(group, CELL, CELL, ox + CELL * 0.5, h, oz + CELL * 0.5, materials.ceiling, Math.PI / 2);

  for (const dir of WALL_EDGE_DIRS) {
    addWallEdge(group, cx, cz, dir, h, materialForCell(kind), kind);
  }

  addFluorescents(group, record, cx, cz, h, kind);
  addFloorStains(group, cx, cz, kind);
  if (kind === "pool") {
    addPoolDetails(group, record, cx, cz, h);
  }
  addObstacles(group, record, cx, cz, h, kind);
  addEcho(group, record, cx, cz, h);

  if (kind === "rift") {
    addRift(group, record, cx, cz, h);
  }

  if (kind === "threshold") {
    addRift(group, record, cx, cz, h, "threshold");
  }

  if (kind === "peel" && rand(cx, cz, 360) < 0.68) {
    const peelMat = markOwned(materials.stain.clone());
    peelMat.opacity = 0.42;
    addPlane(
      group,
      1.1 + rand(cx, cz, 361),
      1.8 + rand(cx, cz, 362),
      ox + 0.025,
      1.4,
      oz + CELL * (0.2 + rand(cx, cz, 363) * 0.6),
      peelMat,
      0,
      Math.PI / 2,
      0,
    );
  }

  scene.add(group);
  return record;
}

function disposeCell(record) {
  scene.remove(record.group);
  record.group.traverse((object) => {
    if (object.geometry && ownedGeometries.has(object.geometry)) object.geometry.dispose();
    if (object.material) {
      const mats = Array.isArray(object.material) ? object.material : [object.material];
      for (const mat of mats) {
        if (ownedMaterials.has(mat)) mat.dispose();
      }
    }
  });
}

function updateCells() {
  const cx = Math.floor(state.player.x / CELL);
  const cz = Math.floor(state.player.z / CELL);
  for (let z = cz - RENDER_RADIUS; z <= cz + RENDER_RADIUS; z += 1) {
    for (let x = cx - RENDER_RADIUS; x <= cx + RENDER_RADIUS; x += 1) {
      const key = cellKey(x, z);
      if (!cells.has(key)) {
        cells.set(key, createCell(x, z));
      }
    }
  }

  for (const [key, record] of cells) {
    if (Math.abs(record.cx - cx) > RENDER_RADIUS + 1 || Math.abs(record.cz - cz) > RENDER_RADIUS + 1) {
      disposeCell(record);
      cells.delete(key);
    }
  }

  const currentKey = cellKey(cx, cz);
  const current = cells.get(currentKey);
  visited.set(currentKey, {
    cx,
    cz,
    kind: current?.kind || "lobby",
    t: state.elapsed,
  });
  if (visited.size > MAP_LIMIT) {
    const oldest = [...visited.entries()].sort((a, b) => a[1].t - b[1].t)[0];
    if (oldest) visited.delete(oldest[0]);
  }

  if (state.lastCellKey !== currentKey) {
    state.lastCellKey = currentKey;
    onEnterCell(current);
  }
}

function onEnterCell(record) {
  if (!record) return;
  const messages = {
    origin: "Recorder initialized. Baseline reality is no longer visible.",
    lobby: "The wallpaper repeats, but the room shape does not.",
    manila: "The light warms. The hum softens for one room, like the building is pretending to rest.",
    service: "Concrete bleeds through the walls. Somewhere beyond this: garages, pipes, lower light.",
    pipe: "Pipes cross the ceiling in tight lines. They sound like something moving in the walls.",
    pool: "Tile replaces carpet. The water is too shallow to explain the echo.",
    dead: "A fixture stutters overhead. The darker carpet keeps the shape of old furniture.",
    low: "The ceiling drops close enough to make breathing feel measured.",
    peel: "A wall has started to shed its surface. The layer underneath is older than the room.",
    rift: "The air ahead folds into a thin, bright seam. It does not behave like a doorway.",
    threshold: "A door-sized dark patch waits where no plan would put one.",
  };
  if (!visited.has(record.key) || rand(record.cx, record.cz, 411) < 0.26) {
    addLog(messages[record.kind] || messages.lobby);
  }
}

function edgeAllows(cx, cz, dir, axisCoord) {
  if (!edgeOpen(cx, cz, dir)) return false;
  const door = doorwayInfo(cx, cz, dir);
  return axisCoord > door.start + PLAYER_RADIUS && axisCoord < door.end - PLAYER_RADIUS;
}

function nearbyRecordsAt(x, z) {
  const cx = Math.floor(x / CELL);
  const cz = Math.floor(z / CELL);
  const records = [];
  for (let dz = -1; dz <= 1; dz += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const record = cells.get(cellKey(cx + dx, cz + dz));
      if (record) records.push(record);
    }
  }
  return records;
}

function canStandAt(x, z) {
  const cx = Math.floor(x / CELL);
  const cz = Math.floor(z / CELL);
  const lx = x - cx * CELL;
  const lz = z - cz * CELL;

  if (lx < PLAYER_RADIUS && !edgeAllows(cx, cz, "W", lz)) return false;
  if (lx > CELL - PLAYER_RADIUS && !edgeAllows(cx, cz, "E", lz)) return false;
  if (lz < PLAYER_RADIUS && !edgeAllows(cx, cz, "N", lx)) return false;
  if (lz > CELL - PLAYER_RADIUS && !edgeAllows(cx, cz, "S", lx)) return false;

  for (const record of nearbyRecordsAt(x, z)) {
    for (const obstacle of record.obstacles) {
      const inside =
        x > obstacle.minX - PLAYER_RADIUS &&
        x < obstacle.maxX + PLAYER_RADIUS &&
        z > obstacle.minZ - PLAYER_RADIUS &&
        z < obstacle.maxZ + PLAYER_RADIUS;
      if (inside) return false;
    }
  }

  return true;
}

function movePlayer(delta) {
  const sprint = keys.has("ShiftLeft") || keys.has("ShiftRight");
  const speed = sprint ? 4.05 : 2.35;
  const forward = new THREE.Vector3(-Math.sin(state.yaw), 0, -Math.cos(state.yaw));
  const right = new THREE.Vector3(Math.cos(state.yaw), 0, -Math.sin(state.yaw));
  const movement = new THREE.Vector3();

  if (keys.has("KeyW")) movement.add(forward);
  if (keys.has("KeyS")) movement.sub(forward);
  if (keys.has("KeyD")) movement.add(right);
  if (keys.has("KeyA")) movement.sub(right);

  const moving = movement.lengthSq() > 0;
  if (moving) {
    movement.normalize().multiplyScalar(speed * delta);
    const nx = state.player.x + movement.x;
    if (canStandAt(nx, state.player.z)) state.player.x = nx;
    const nz = state.player.z + movement.z;
    if (canStandAt(state.player.x, nz)) state.player.z = nz;
    state.walkBob += delta * (sprint ? 11 : 7.2);
    maybeFootstep(sprint, moving);
  } else {
    state.walkBob += delta * 1.2;
  }

  const bobAmount = moving ? (sprint ? 0.055 : 0.035) : 0.012;
  const breath = Math.sin(state.elapsed * 1.3) * 0.008;
  camera.position.set(
    state.player.x,
    PLAYER_HEIGHT + Math.sin(state.walkBob) * bobAmount + breath,
    state.player.z,
  );
  camera.rotation.set(state.pitch, state.yaw, Math.sin(state.walkBob * 0.5) * (moving ? 0.006 : 0.002));
}

function addLog(text) {
  const now = formatTime(state.elapsed);
  logHistory.unshift(`[${now}] ${text}`);
  while (logHistory.length > 4) logHistory.pop();
  logLines.innerHTML = "";
  for (const line of logHistory) {
    const div = document.createElement("div");
    div.className = "log-line";
    div.textContent = line;
    logLines.appendChild(div);
  }
}

function formatTime(seconds) {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600).toString().padStart(2, "0");
  const m = Math.floor((s % 3600) / 60).toString().padStart(2, "0");
  const rest = (s % 60).toString().padStart(2, "0");
  return `${h}:${m}:${rest}`;
}

function updateHUD() {
  const cx = Math.floor(state.player.x / CELL);
  const cz = Math.floor(state.player.z / CELL);
  const record = cells.get(cellKey(cx, cz));
  const distance = Math.hypot(cx, cz);
  state.exposure = clamp(distance / 180 + state.elapsed / 900 + state.anomalyHeat * 0.12, 0, 1);

  let label = currentRealm().label;
  if (record?.kind === "service") label = "Level 0 / service bleed";
  if (state.realm === "level1" && record?.kind === "service") label = "Level 1 / concrete run";
  if (state.realm === "poolrooms" && record?.kind === "pool") label = "Sublevel / flooded tile";
  if (record?.kind === "manila") label = "Level 0 / warm room";
  if (record?.kind === "pipe") label = `${currentRealm().shortLabel} / pipe run`;
  if (record?.kind === "rift" || record?.kind === "threshold") label = `${currentRealm().shortLabel} / threshold`;

  levelName.textContent = label;
  clock.textContent = formatTime(state.elapsed);
  coords.textContent = `X ${Math.round(state.player.x).toString().padStart(4, "0")} / Z ${Math.round(state.player.z).toString().padStart(4, "0")}`;
  hum.textContent = `Hum ${(currentRealm().humBase + Math.sin(state.elapsed * 0.9) * 0.5 + state.exposure * 3.4).toFixed(1)} Hz`;
  exposure.textContent = `Exposure ${Math.round(state.exposure * 100).toString().padStart(2, "0")}% / Anomaly ${Math.round(state.anomalyHeat * 100).toString().padStart(2, "0")}%`;
}

function drawMap() {
  mapCtx.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
  mapCtx.fillStyle = "rgba(7, 6, 3, 0.86)";
  mapCtx.fillRect(0, 0, mapCanvas.width, mapCanvas.height);

  const cx = Math.floor(state.player.x / CELL);
  const cz = Math.floor(state.player.z / CELL);
  const scale = 9;
  const center = mapCanvas.width * 0.5;
  const lie = state.elapsed < state.mapLieUntil ? 1 : 0;
  const drift = Math.sin(state.elapsed * 0.37) * (2.4 + lie * 12);

  for (const item of visited.values()) {
    const age = clamp((state.elapsed - item.t) / 300, 0, 1);
    const x = center + (item.cx - cx) * scale + Math.sin(item.cz * 1.7 + state.elapsed) * (age * 5 + lie * 8) + drift;
    const y = center + (item.cz - cz) * scale + Math.cos(item.cx * 1.2 - state.elapsed) * (age * 5 + lie * 8) - drift;
    const alpha = 0.78 - age * 0.58;
    mapCtx.fillStyle = item.kind === "rift"
      ? `rgba(255, 235, 150, ${alpha})`
      : item.kind === "threshold"
        ? `rgba(255, 182, 118, ${alpha})`
        : item.kind === "pool"
          ? `rgba(130, 255, 236, ${alpha})`
      : item.kind === "service"
        ? `rgba(180, 190, 165, ${alpha})`
        : `rgba(210, 178, 73, ${alpha})`;
    mapCtx.fillRect(x - 3, y - 3, 6, 6);
  }

  for (const crumb of breadcrumbs) {
    const bx = center + (crumb.x / CELL - cx) * scale;
    const by = center + (crumb.z / CELL - cz) * scale;
    mapCtx.fillStyle = "rgba(255, 237, 130, 0.95)";
    mapCtx.beginPath();
    mapCtx.arc(bx, by, 2.2, 0, Math.PI * 2);
    mapCtx.fill();
  }

  mapCtx.strokeStyle = "rgba(255, 242, 175, 0.95)";
  mapCtx.lineWidth = 1.5;
  mapCtx.beginPath();
  mapCtx.moveTo(center, center - 6);
  mapCtx.lineTo(center + 4, center + 5);
  mapCtx.lineTo(center - 4, center + 5);
  mapCtx.closePath();
  mapCtx.stroke();
}

function updateFixtures() {
  updateLightBudget();

  for (const record of cells.values()) {
    for (const fixture of record.fixtures) {
      const pulse = Math.sin(state.elapsed * (5.5 + fixture.seed) + fixture.seed) * 0.08;
      const staticDrop = Math.sin(state.elapsed * 19.0 + fixture.seed * 12.3) > 0.965 ? 0.25 : 1;
      const deadDrop = fixture.dead && Math.sin(state.elapsed * 2.3 + fixture.seed) > 0.35 ? 0.18 : 1;
      const blackoutDrop = state.elapsed < state.blackoutUntil ? 0.08 : 1;
      const signalDrop = state.elapsed < state.signalUntil && Math.sin(state.elapsed * 32 + fixture.seed) > 0.4 ? 0.2 : 1;
      const flicker = clamp((fixture.base + pulse) * staticDrop * deadDrop * blackoutDrop * signalDrop, 0.02, 1.45);
      if (fixture.light.visible) {
        fixture.light.intensity = flicker * 1.18;
      } else {
        fixture.light.intensity = 0;
      }
      fixture.material.opacity = clamp(0.24 + flicker * 0.68, 0.14, 0.96);
    }

    for (const water of record.water) {
      const wave = Math.sin(state.elapsed * 1.7 + water.userData.waveSeed) * 0.012;
      water.position.y = 0.045 + wave;
      water.material.opacity = 0.18 + Math.sin(state.elapsed * 0.9 + water.userData.waveSeed) * 0.04;
    }

    for (const anomaly of record.anomalies) {
      if (anomaly.type === "rift") {
        anomaly.mesh.rotation.z += 0.004 + (anomaly.mesh.userData.spin || 0);
      }
      anomaly.mesh.material.opacity = 0.34 + Math.sin(state.elapsed * 3.4) * 0.14;
      const dx = anomaly.position.x - state.player.x;
      const dz = anomaly.position.z - state.player.z;
      anomaly.glow.visible = dx * dx + dz * dz < 190;
      anomaly.glow.intensity = anomaly.glow.visible ? 0.55 + Math.sin(state.elapsed * 4.2) * 0.3 : 0;
    }

    for (const echo of record.echoes) {
      const dist = echo.position.distanceTo(state.player);
      const visible = dist > 8 ? clamp((dist - 8) / 18, 0, 0.36) : 0;
      echo.traverse((part) => {
        if (part.material && "opacity" in part.material) {
          part.material.opacity = visible;
        }
      });
    }
  }

  updateActiveAnomalies();
}

function updateLightBudget() {
  if (state.elapsed - state.lastLightBudget < 0.25) return;
  state.lastLightBudget = state.elapsed;

  const candidates = [];
  for (const record of cells.values()) {
    for (const fixture of record.fixtures) {
      const dx = fixture.position.x - state.player.x;
      const dz = fixture.position.z - state.player.z;
      candidates.push({ fixture, distSq: dx * dx + dz * dz });
      fixture.light.visible = false;
    }
  }

  candidates.sort((a, b) => a.distSq - b.distSq);
  for (let i = 0; i < Math.min(MAX_ACTIVE_LIGHTS, candidates.length); i += 1) {
    candidates[i].fixture.light.visible = true;
  }
}

function updateActiveAnomalies() {
  for (let i = activeAnomalies.length - 1; i >= 0; i -= 1) {
    const anomaly = activeAnomalies[i];
    const remaining = anomaly.expires - state.elapsed;
    if (remaining <= 0) {
      removeActiveAnomaly(anomaly);
      activeAnomalies.splice(i, 1);
      continue;
    }

    const pulse = 0.45 + Math.sin(state.elapsed * 5.2 + anomaly.seed) * 0.22;
    anomaly.mesh.material.opacity = clamp(pulse * Math.min(1, remaining / 4), 0.05, 0.72);
    anomaly.glow.intensity = 0.35 + pulse * 0.55;
    anomaly.group.rotation.y = anomaly.baseYaw + Math.sin(state.elapsed * 0.7 + anomaly.seed) * 0.05;
  }
}

function removeActiveAnomaly(anomaly) {
  scene.remove(anomaly.group);
  anomaly.group.traverse((object) => {
    if (object.geometry && ownedGeometries.has(object.geometry)) object.geometry.dispose();
    if (object.material) {
      const mats = Array.isArray(object.material) ? object.material : [object.material];
      for (const mat of mats) {
        if (ownedMaterials.has(mat)) mat.dispose();
      }
    }
  });
}

function clearActiveAnomalies() {
  while (activeAnomalies.length) {
    removeActiveAnomaly(activeAnomalies.pop());
  }
}

function currentRealm() {
  return REALMS[state.realm] || REALMS.level0;
}

function playerForward() {
  return new THREE.Vector3(-Math.sin(state.yaw), 0, -Math.cos(state.yaw)).normalize();
}

function realmDisplayName(realmId) {
  return (REALMS[realmId] || REALMS.level0).shortLabel;
}

function updateWorldMood() {
  const realm = currentRealm();
  const blackout = state.elapsed < state.blackoutUntil ? 0.45 : 1;
  scene.background.setHex(realm.bg);
  scene.fog.color.setHex(realm.fog);
  scene.fog.density = realm.fogDensity + state.exposure * 0.018 + (state.elapsed < state.signalUntil ? 0.018 : 0);
  ambient.color.setHex(realm.ambientSky);
  ambient.groundColor.setHex(realm.ambientGround);
  ambient.intensity = realm.ambient * blackout;
}

function updateAdaptiveQuality(delta) {
  state.frameCost += (delta * 1000 - state.frameCost) * 0.08;
  if (state.elapsed - state.lastQualityCheck < 2.5) return;
  state.lastQualityCheck = state.elapsed;

  let nextRatio = state.pixelRatio;
  if (state.frameCost > 30 && state.pixelRatio > 0.9) {
    nextRatio = Math.max(0.9, state.pixelRatio - 0.15);
  } else if (state.frameCost > 23 && state.pixelRatio > 1.05) {
    nextRatio = Math.max(1.05, state.pixelRatio - 0.1);
  } else if (state.frameCost < 17 && state.pixelRatio < TARGET_PIXEL_RATIO) {
    nextRatio = Math.min(TARGET_PIXEL_RATIO, state.pixelRatio + 0.05);
  }

  if (Math.abs(nextRatio - state.pixelRatio) > 0.01) {
    state.pixelRatio = nextRatio;
    renderer.setPixelRatio(state.pixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
  }
}

function disposeEntity() {
  if (!state.entity) return;
  scene.remove(state.entity.group);
  state.entity.group.traverse((object) => {
    if (object.geometry && ownedGeometries.has(object.geometry)) object.geometry.dispose();
    if (object.material) {
      const mats = Array.isArray(object.material) ? object.material : [object.material];
      for (const mat of mats) {
        if (ownedMaterials.has(mat)) mat.dispose();
      }
    }
  });
  state.entity = null;
}

function clearGeneratedWorld() {
  const oldCells = [...cells.values()];
  for (const record of oldCells) disposeCell(record);
  cells.clear();
  visited.clear();
  state.lastCellKey = "";
  clearActiveAnomalies();
}

function transitionRealm(targetRealm, reason = "threshold") {
  clearGeneratedWorld();
  disposeEntity();
  state.realm = targetRealm || nextRealmForCell(Math.floor(state.player.x / CELL), Math.floor(state.player.z / CELL));
  state.seed = hashInt(Math.floor(state.player.x), Math.floor(state.player.z), 999 + state.directorEventIndex);
  const jump = reason === "entity" ? 120 : 320;
  const targetX = Math.round(signedRand(state.seed, 17, 1) * jump);
  const targetZ = Math.round(signedRand(state.seed, 19, 2) * jump);
  state.player.x = targetX * CELL + CELL * 0.5;
  state.player.z = targetZ * CELL + CELL * 0.5;
  state.yaw += Math.PI * (0.75 + rand(targetX, targetZ, 3) * 0.5);
  state.blackoutUntil = state.elapsed + 0.7;
  state.signalUntil = state.elapsed + 1.2;
  state.entityCooldownUntil = state.elapsed + 26;

  document.body.classList.add("noclip");
  setTimeout(() => document.body.classList.remove("noclip"), 560);
  addLog(currentRealm().log);
  updateCells();
}

function spawnThresholdAhead(duration = 28) {
  const targetRealm = nextRealmForCell(Math.floor(state.player.x / CELL), Math.floor(state.player.z / CELL));
  const forward = playerForward();
  const right = new THREE.Vector3(forward.z, 0, -forward.x);
  const distance = 8 + Math.random() * 4;
  const x = state.player.x + forward.x * distance + right.x * (Math.random() - 0.5) * 3;
  const z = state.player.z + forward.z * distance + right.z * (Math.random() - 0.5) * 3;
  const color = targetRealm === "poolrooms" ? 0x9dfff0 : targetRealm === "level1" ? 0xffbf7a : 0xffef95;
  const group = new THREE.Group();
  const mat = markOwned(
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  const panel = new THREE.Mesh(sharedGeometries.threshold, mat);
  panel.position.set(0, 1.22, 0);
  panel.scale.set(1.25, 2.15, 1);
  group.add(panel);

  addBox(group, 1.45, 2.36, 0.08, 0, 1.18, -0.045, materials.dark);
  addBox(group, 0.08, 2.42, 0.08, -0.76, 1.21, 0, materials.trim);
  addBox(group, 0.08, 2.42, 0.08, 0.76, 1.21, 0, materials.trim);
  addBox(group, 1.58, 0.08, 0.08, 0, 2.44, 0, materials.trim);

  const glow = new THREE.PointLight(color, 0.7, 9, 2);
  glow.position.set(0, 1.35, 0.35);
  group.add(glow);

  group.position.set(x, 0, z);
  group.rotation.y = state.yaw + Math.PI;
  scene.add(group);
  const anomaly = {
    position: group.position,
    group,
    mesh: panel,
    glow,
    type: "threshold",
    targetRealm,
    expires: state.elapsed + duration,
    seed: Math.random() * 100,
    baseYaw: group.rotation.y,
  };
  activeAnomalies.push(anomaly);
  state.signalUntil = Math.max(state.signalUntil, state.elapsed + 1.1);
  addLog(`A threshold opens ahead. It smells like ${realmDisplayName(targetRealm).toLowerCase()}.`);
}

function runDirectorEvent() {
  state.directorEventIndex += 1;
  const heat = state.anomalyHeat;
  const roll = Math.random();

  if (CHAOS_MODE && state.directorEventIndex === 1) {
    spawnThresholdAhead(40);
    playToneEvent("threshold");
  } else if (CHAOS_MODE && state.directorEventIndex === 2) {
    state.entityCooldownUntil = 0;
    spawnEntity("chaos");
  } else if (roll < 0.18 + heat * 0.08) {
    state.blackoutUntil = state.elapsed + 3.4 + heat * 2.2;
    state.signalUntil = state.elapsed + 5.2;
    addLog("The lights shut off in sequence, but the last one waits too long.");
    playToneEvent("blackout");
  } else if (roll < 0.36) {
    state.mapLieUntil = state.elapsed + 24;
    addLog("The recorder redraws rooms you have not entered yet.");
    playToneEvent("map");
  } else if (roll < 0.54) {
    addLog("Footsteps cross a hall beyond the wall. They stop when you stop.");
    playToneEvent("steps");
  } else if (!state.entity && state.elapsed > state.entityCooldownUntil && (roll < 0.72 + heat * 0.16 || activeAnomalies.length > 0)) {
    spawnEntity("director");
  } else if (roll < 0.84 || activeAnomalies.length === 0) {
    spawnThresholdAhead(20 + heat * 16);
    playToneEvent("threshold");
  } else {
    reseedNearbyRooms();
  }

  const nextDelay = CHAOS_MODE ? clamp(8 - heat * 3 + Math.random() * 5, 4, 10) : clamp(30 - heat * 15 + Math.random() * 24, 10, 38);
  state.directorNextAt = state.elapsed + nextDelay;
}

function updateAnomalyDirector(delta) {
  const distance = Math.hypot(Math.floor(state.player.x / CELL), Math.floor(state.player.z / CELL));
  const targetHeat = clamp(
    distance / 90 +
      state.elapsed / 520 +
      activeAnomalies.length * 0.08 +
      (state.entity ? 0.18 : 0) +
      (CHAOS_MODE ? 0.42 : 0),
    0,
    1,
  );
  state.anomalyHeat += (targetHeat - state.anomalyHeat) * delta * 0.35;

  if (state.elapsed > state.directorNextAt) {
    runDirectorEvent();
  }

  if (state.elapsed > state.entityCooldownUntil && !state.entity && state.anomalyHeat > 0.28 && Math.random() < delta * 0.045) {
    spawnEntity("ambient");
  }

  updateBodyEffects();
}

function reseedNearbyRooms() {
  state.seed = hashInt(Math.floor(state.player.x), Math.floor(state.player.z), 1221 + state.directorEventIndex);
  clearGeneratedWorld();
  updateCells();
  state.signalUntil = state.elapsed + 1.4;
  addLog("You turn around and the last three rooms disagree about their order.");
}

function updateBodyEffects() {
  document.body.classList.toggle("blackout", state.elapsed < state.blackoutUntil);
  document.body.classList.toggle("signal", state.elapsed < state.signalUntil);
  document.body.classList.toggle("entity-near", Boolean(state.entity && state.entity.group.position.distanceTo(state.player) < 9));
}

function updateInteractions() {
  state.nearestAnomaly = null;
  state.nearestAnomalyDistance = Infinity;
  let bestDist = Infinity;
  for (const record of nearbyRecordsAt(state.player.x, state.player.z)) {
    for (const anomaly of record.anomalies) {
      const dist = anomaly.position.distanceTo(state.player);
      if (dist < bestDist) {
        bestDist = dist;
        state.nearestAnomaly = anomaly;
      }
    }
  }
  for (const anomaly of activeAnomalies) {
    const dist = anomaly.position.distanceTo(state.player);
    if (dist < bestDist) {
      bestDist = dist;
      state.nearestAnomaly = anomaly;
    }
  }
  state.nearestAnomalyDistance = bestDist;

  if (state.nearestAnomaly && bestDist < 2.15) {
    const target = realmDisplayName(state.nearestAnomaly.targetRealm);
    promptEl.textContent = `Press E to enter ${target}`;
  } else if (!state.locked && state.started) {
    promptEl.textContent = "Click to resume pointer lock";
  } else {
    promptEl.textContent = "";
  }
}

function dropBreadcrumb() {
  const ring = new THREE.Mesh(sharedGeometries.breadcrumb, materials.breadcrumb);
  ring.position.set(state.player.x, 0.035, state.player.z);
  ring.rotation.x = -Math.PI / 2;
  ring.rotation.z = state.yaw;
  scene.add(ring);
  breadcrumbs.push({ mesh: ring, x: state.player.x, z: state.player.z, t: state.elapsed });

  if (breadcrumbs.length > 90) {
    const old = breadcrumbs.shift();
    scene.remove(old.mesh);
  }
  addLog("A breadcrumb catches the yellow light. It already looks older than you remember.");
}

function triggerNoclip() {
  const targetRealm = state.nearestAnomaly?.targetRealm || nextRealmForCell(
    Math.floor(state.player.x / CELL),
    Math.floor(state.player.z / CELL),
  );
  addLog("The floor turns sideways for a blink.");
  transitionRealm(targetRealm);
}

let audioContext = null;
let masterGain = null;
let humGain = null;
let noiseBuffer = null;

function initAudio() {
  if (audioContext) return;
  audioContext = new AudioContext();
  masterGain = audioContext.createGain();
  masterGain.gain.value = state.muted ? 0 : 0.09;
  masterGain.connect(audioContext.destination);

  humGain = audioContext.createGain();
  humGain.gain.value = 0.045;
  humGain.connect(masterGain);

  const base = audioContext.createOscillator();
  base.type = "sine";
  base.frequency.value = 60;
  const overtone = audioContext.createOscillator();
  overtone.type = "triangle";
  overtone.frequency.value = 120.4;
  const upper = audioContext.createOscillator();
  upper.type = "sawtooth";
  upper.frequency.value = 241.1;

  const upperFilter = audioContext.createBiquadFilter();
  upperFilter.type = "lowpass";
  upperFilter.frequency.value = 900;
  const upperGain = audioContext.createGain();
  upperGain.gain.value = 0.01;

  base.connect(humGain);
  overtone.connect(humGain);
  upper.connect(upperFilter);
  upperFilter.connect(upperGain);
  upperGain.connect(masterGain);
  base.start();
  overtone.start();
  upper.start();

  noiseBuffer = audioContext.createBuffer(1, audioContext.sampleRate * 0.18, audioContext.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
}

function updateAudio() {
  if (!audioContext || !masterGain || !humGain) return;
  const entityLift = state.entity ? 0.025 : 0;
  masterGain.gain.setTargetAtTime(state.muted ? 0 : 0.085 + state.exposure * 0.035 + entityLift, audioContext.currentTime, 0.1);
  humGain.gain.setTargetAtTime(0.038 + Math.sin(state.elapsed * 4.7) * 0.006 + state.exposure * 0.022 + state.anomalyHeat * 0.018, audioContext.currentTime, 0.07);
}

function maybeFootstep(sprint, moving) {
  if (!audioContext || !moving) return;
  const interval = sprint ? 0.31 : 0.46;
  if (state.elapsed - state.lastStep < interval) return;
  state.lastStep = state.elapsed;

  const source = audioContext.createBufferSource();
  source.buffer = noiseBuffer;
  const filter = audioContext.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 180 + Math.random() * 90;
  filter.Q.value = 0.8;
  const gain = audioContext.createGain();
  gain.gain.setValueAtTime(0.0001, audioContext.currentTime);
  gain.gain.exponentialRampToValueAtTime(sprint ? 0.07 : 0.045, audioContext.currentTime + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, audioContext.currentTime + 0.16);
  source.connect(filter);
  filter.connect(gain);
  gain.connect(masterGain);
  source.start();
  source.stop(audioContext.currentTime + 0.18);
}

function playToneEvent(type) {
  if (!audioContext || !masterGain || state.muted) return;
  const now = audioContext.currentTime;
  const gain = audioContext.createGain();
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(type === "blackout" ? 0.12 : 0.065, now + 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + (type === "steps" ? 0.22 : 0.85));
  gain.connect(masterGain);

  if (type === "steps") {
    for (let i = 0; i < 4; i += 1) {
      const source = audioContext.createBufferSource();
      source.buffer = noiseBuffer;
      const filter = audioContext.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 120 + Math.random() * 90;
      filter.Q.value = 0.9;
      const stepGain = audioContext.createGain();
      stepGain.gain.setValueAtTime(0.0001, now + i * 0.24);
      stepGain.gain.exponentialRampToValueAtTime(0.04, now + i * 0.24 + 0.018);
      stepGain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.24 + 0.16);
      source.connect(filter);
      filter.connect(stepGain);
      stepGain.connect(masterGain);
      source.start(now + i * 0.24);
      source.stop(now + i * 0.24 + 0.18);
    }
    return;
  }

  const osc = audioContext.createOscillator();
  osc.type = type === "threshold" ? "sine" : "sawtooth";
  osc.frequency.setValueAtTime(type === "map" ? 88 : type === "blackout" ? 42 : 166, now);
  osc.frequency.exponentialRampToValueAtTime(type === "threshold" ? 311 : 58, now + 0.72);
  const filter = audioContext.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = type === "threshold" ? 1200 : 420;
  osc.connect(filter);
  filter.connect(gain);
  osc.start(now);
  osc.stop(now + 0.9);
}

function spawnEntity(reason) {
  if (state.entity || state.elapsed < state.entityCooldownUntil) return;
  const forward = playerForward();
  const right = new THREE.Vector3(forward.z, 0, -forward.x);
  const side = Math.random() > 0.5 ? 1 : -1;
  const distance = 12 + Math.random() * 8;
  const x = state.player.x - forward.x * distance + right.x * side * (2 + Math.random() * 4);
  const z = state.player.z - forward.z * distance + right.z * side * (2 + Math.random() * 4);
  const mat = markOwned(
    new THREE.MeshBasicMaterial({
      color: 0x020201,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    }),
  );
  const eyeMat = markOwned(materials.entityEye.clone());
  const group = new THREE.Group();
  addBox(group, 0.32, 1.35, 0.18, 0, 0.82, 0, mat);
  addBox(group, 0.23, 0.24, 0.19, 0, 1.58, 0, mat);
  addBox(group, 0.08, 1.02, 0.08, -0.27, 0.86, 0.02, mat);
  addBox(group, 0.08, 1.02, 0.08, 0.27, 0.86, 0.02, mat);
  addBox(group, 0.055, 0.035, 0.025, -0.045, 1.61, -0.1, eyeMat);
  addBox(group, 0.055, 0.035, 0.025, 0.045, 1.61, -0.1, eyeMat);
  group.position.set(x, 0, z);
  scene.add(group);

  state.entity = {
    group,
    material: mat,
    eyeMaterial: eyeMat,
    phase: "watch",
    seenFor: 0,
    age: 0,
    reason,
    nextWhisperAt: state.elapsed + 4 + Math.random() * 5,
  };
  state.signalUntil = Math.max(state.signalUntil, state.elapsed + 1.6);
  addLog("A dark vertical shape is present at the edge of the light.");
  playToneEvent("threshold");
}

function playerIsLookingAtEntity(entity) {
  const toEntity = entity.group.position.clone().sub(state.player);
  toEntity.y = 0;
  const dist = toEntity.length();
  if (dist < 0.001) return true;
  toEntity.normalize();
  const dot = playerForward().dot(toEntity);
  return dot > 0.78 && dist < 24;
}

function updateEntity(delta) {
  const entity = state.entity;
  if (!entity) return;

  entity.age += delta;
  const pos = entity.group.position;
  const toPlayer = state.player.clone().sub(pos);
  toPlayer.y = 0;
  const dist = toPlayer.length();
  const looking = playerIsLookingAtEntity(entity);

  if (looking) {
    entity.seenFor += delta;
    entity.phase = entity.seenFor > 0.9 ? "retreat" : entity.phase;
  } else {
    entity.seenFor = Math.max(0, entity.seenFor - delta * 0.35);
    if (entity.age > 5) entity.phase = "stalk";
  }

  if (dist > 0.001) {
    const dir = toPlayer.normalize();
    if (entity.phase === "stalk" && !looking) {
      pos.add(dir.multiplyScalar(delta * (0.55 + state.anomalyHeat * 0.65)));
    } else if (entity.phase === "retreat") {
      pos.add(dir.multiplyScalar(delta * -2.1));
    }
  }

  entity.group.lookAt(camera.position.x, 1.25, camera.position.z);
  const opacity = clamp((entity.phase === "retreat" ? 0.52 : 0.18 + state.anomalyHeat * 0.55) * (1 - entity.seenFor * 0.28), 0.05, 0.72);
  entity.material.opacity = opacity;
  entity.eyeMaterial.opacity = clamp(opacity + 0.24 + Math.sin(state.elapsed * 10) * 0.1, 0.15, 0.95);

  if (state.elapsed > entity.nextWhisperAt) {
    addLog(entity.phase === "stalk" ? "The shape is closer when the light recovers." : "The shadow waits without needing a wall.");
    entity.nextWhisperAt = state.elapsed + 8 + Math.random() * 8;
  }

  if (dist < 2.45) {
    addLog("The recorder loses a second. The hallway returns without the shape.");
    state.blackoutUntil = state.elapsed + 1.8;
    state.signalUntil = state.elapsed + 2.4;
    state.exposure = clamp(state.exposure + 0.12, 0, 1);
    disposeEntity();
    state.entityCooldownUntil = state.elapsed + 42;
    playToneEvent("blackout");
    return;
  }

  if (entity.phase === "retreat" && (dist > 26 || entity.seenFor > 2.1)) {
    disposeEntity();
    state.entityCooldownUntil = state.elapsed + 34 + Math.random() * 28;
    addLog("The far shape collapses into the wallpaper pattern.");
  }
}

function animate() {
  const delta = Math.min(clockTimer.getDelta(), 0.05);
  state.elapsed += delta;

  if (state.started) {
    updateCells();
    movePlayer(delta);
    updateAnomalyDirector(delta);
    updateEntity(delta);
    updateFixtures();
    updateInteractions();
    updateHUD();
    updateAudio();
    updateWorldMood();
    updateAdaptiveQuality(delta);
    const blackout = state.elapsed < state.blackoutUntil ? 0.44 : 1;
    renderer.toneMappingExposure = (0.78 + Math.sin(state.elapsed * 2.1) * 0.025 - state.exposure * 0.1) * blackout;

    if (state.elapsed - state.lastMapDraw > 0.12) {
      drawMap();
      state.lastMapDraw = state.elapsed;
    }
  }

  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}

function startExperience() {
  state.started = true;
  intro.classList.add("hidden");
  initAudio();
  if (audioContext?.state === "suspended") audioContext.resume();
  canvas.requestPointerLock();
  addLog("The carpet gives slightly underfoot. The lights do not flicker in unison.");
}

function resetToOrigin() {
  clearGeneratedWorld();
  disposeEntity();
  state.realm = "level0";
  state.seed = Math.floor(Math.random() * 1_900_000_000);
  state.player.set(CELL * 0.5, PLAYER_HEIGHT, CELL * 0.5);
  state.yaw = 0;
  state.pitch = 0;
  state.blackoutUntil = 0;
  state.signalUntil = 0;
  state.mapLieUntil = 0;
  state.entityCooldownUntil = state.elapsed + 26;
  updateCells();
  addLog("You return to the first room. It is not identical.");
}

startButton.addEventListener("click", startExperience);
canvas.addEventListener("click", () => {
  if (state.started && !state.locked) canvas.requestPointerLock();
});

document.addEventListener("pointerlockchange", () => {
  state.locked = document.pointerLockElement === canvas;
  if (!state.locked && state.started) {
    intro.classList.remove("hidden");
    startButton.textContent = "Resume";
  } else if (state.locked) {
    intro.classList.add("hidden");
  }
});

document.addEventListener("mousemove", (event) => {
  if (!state.locked) return;
  state.yaw -= event.movementX * 0.0022;
  state.pitch -= event.movementY * 0.002;
  state.pitch = clamp(state.pitch, -1.38, 1.38);
});

document.addEventListener("keydown", (event) => {
  keys.add(event.code);
  if (event.code === "KeyB" && state.started) dropBreadcrumb();
  if (event.code === "KeyE" && state.nearestAnomaly && state.nearestAnomalyDistance < 2.15) triggerNoclip();
  if (event.code === "KeyL") {
    state.cleanVideo = !state.cleanVideo;
    document.body.classList.toggle("clean", state.cleanVideo);
  }
  if (event.code === "KeyM") {
    state.muted = !state.muted;
    addLog(state.muted ? "Recorder audio muted." : "Recorder audio restored.");
  }
  if (event.code === "KeyR" && state.started) resetToOrigin();
});

document.addEventListener("keyup", (event) => {
  keys.delete(event.code);
});

window.addEventListener("resize", () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});

updateCells();
camera.position.copy(state.player);
drawMap();
addLog("Waiting at the threshold. The room behind you has already gone quiet.");
animate();
