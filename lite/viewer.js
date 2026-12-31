import {
  GREEN_RADIUS_M,
  boundsFromLayout,
  boundsFromMapInfo,
  classifyLiveCategory,
  classifyLiveSide,
  findBlastHit,
  inferTeamFromCraft,
  isPointOfInterest,
  matchLayout,
  objectPosition,
  pointToWorld,
  turnsGreen,
  worldToNormalized,
} from './core.js';

const liveEl = document.querySelector('#live');
const canvas = document.querySelector('#map');
const ctx = canvas.getContext('2d');
const markerLayer = document.querySelector('#markers');
const waitingEl = document.querySelector('#waiting');
const waitingTitle = document.querySelector('#waiting-title');
const waitingCopy = document.querySelector('#waiting-copy-text');
const statusEl = document.querySelector('#status');
const dotEl = document.querySelector('#dot');
const mapModeEl = document.querySelector('#map-mode');
const mapNameEl = document.querySelector('#map-name');
const retryBtn = document.querySelector('#retry');
const fullscreenBtn = document.querySelector('#fullscreen');
const zoomInBtn = document.querySelector('#zoom-in');
const zoomOutBtn = document.querySelector('#zoom-out');
const fitBtn = document.querySelector('#fit');
const syncBtn = document.querySelector('#sync-mode');
const mobileOpenBtn = document.querySelector('#mobile-open');
const mobileModal = document.querySelector('#mobile-modal');
const mobileCloseBtn = document.querySelector('#mobile-close');
const lanWarningEl = document.querySelector('#lan-warning');
const qrImageEl = document.querySelector('#qr-image');
const qrPlaceholderEl = document.querySelector('#qr-placeholder');
const pairAddressesEl = document.querySelector('#pair-addresses');
const pairUrlEl = document.querySelector('#pair-url');
const firewallCommandEl = document.querySelector('#firewall-command');
const copyUrlBtn = document.querySelector('#copy-url');
const copyFirewallBtn = document.querySelector('#copy-firewall');
const allowLanBtn = document.querySelector('#allow-lan');
const firewallResultEl = document.querySelector('#firewall-result');

const POLL_MS = 250;
const OFFLINE_AFTER_MS = 900;
const ICON_RETRY_MS = 30000;
const ZOOM_MIN = 1;
const ZOOM_MAX = 64;
const MIN_RING_PX = 16;
const SVG_NS = 'http://www.w3.org/2000/svg';
const DYNAMIC_CATEGORIES = new Set(['player', 'air_fighter', 'air_attacker', 'air_bomber', 'air_heli', 'ship_warship', 'ship_carrier']);
const SYNC_STORAGE_KEY = 'wt_tac_sync_mode';
const SYNC_COOKIE = 'wt_viewer_sync';

let layouts = [];
let layout = null;
let myTeam = 0;
let bounds = null;
let objects = [];
let pois = [];
let hits = [];
let markerNodes = [];
let mapInfo = null;
let mapImage = null;
let mapImageKey = '';
let mapImageLoading = false;
let mapImageFailedKey = '';
let mapImageFailedAt = 0;
let activeMapKey = '';
let teamHint = 0;
let connected = false;
let inMatch = false;
let failingSince = 0;
let lastSnapshot = '';
let markerKey = '';
let announcedMapKey = '';
let polling = false;
let pollTimer = null;
let rafId = 0;
let width = 1;
let height = 1;
let dpr = 1;
let view = { scale: 1, tx: 0, ty: 0 };
const pointers = new Map();
let gesture = null;
const iconCache = new Map();
const iconLoading = new Map();
const iconFailedAt = new Map();
let syncMode = loadSyncMode();
let ws = null;
let wsRetryTimer = null;
let sharedView = null;
let pendingSharedView = null;
let syncTimer = null;
let networkInfo = null;
let selectedPairIp = '';

function normalizeSyncMode(value) {
  if (value === 'mirror' || value === 'sync') return 'mirror';
  if (value === 'independent' || value === 'solo') return 'independent';
  return '';
}

function readCookie(name) {
  const prefix = name + '=';
  for (const part of String(document.cookie || '').split(';')) {
    const item = part.trim();
    if (!item.startsWith(prefix)) continue;
    try { return decodeURIComponent(item.slice(prefix.length)); } catch { return ''; }
  }
  return '';
}

function persistSyncMode(mode) {
  try { window.localStorage?.setItem(SYNC_STORAGE_KEY, mode); } catch {}
  try { document.cookie = `${SYNC_COOKIE}=${encodeURIComponent(mode)}; Path=/; Max-Age=31536000; SameSite=Lax`; } catch {}
}

function loadSyncMode() {
  let saved = '';
  try {
    saved = normalizeSyncMode(window.localStorage?.getItem(SYNC_STORAGE_KEY));
  } catch {}
  if (!saved) saved = normalizeSyncMode(readCookie(SYNC_COOKIE));
  if (saved) return saved;
  return 'mirror';
}

function svgElement(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
}

function makePath(d) {
  return svgElement('path', { d });
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function sideColor(side) {
  if (side === 'player' || side === 'squad') return '#8be4a6';
  return side === 'enemy' ? '#f08078' : '#71b8ed';
}

function targetColor(team, teamSide) {
  const friendly = teamSide ? team === teamSide : team === 2;
  return friendly ? '#71b8ed' : '#f08078';
}

function liveGlyphKind(category) {
  if (category === 'player' || category.startsWith('air_')) return 'aircraft';
  if (category === 'radar') return 'radar';
  if (category === 'aa') return 'launcher';
  if (category === 'stronghold') return 'base';
  if (category.startsWith('warehouse_')) return 'warehouse';
  if (category.startsWith('ship_')) return 'ship';
  if (category === 'armor' || category === 'wheeled' || category === 'artillery') return 'ground';
  return 'other';
}

function iconPathForTarget(item) {
  const side = item.team === 1 ? 'enemy' : 'ally';
  let type = 'sam';
  if (item.kind === 'base') {
    const system = String(item.system || '').toLowerCase();
    if (system.includes('fuel')) type = 'fuel_storage';
    else if (system.includes('ammo')) type = 'ammo_storage';
    else if (system.includes('tbm')) type = 'tbm';
    else if (system.includes('strongpoint')) type = 'pillbox';
    else type = 'tank_storage';
  } else if (item.kind === 'launcher') {
    type = 'tank_destroyer';
  } else if (item.kind === 'shorad') {
    type = 'spaa';
  } else if (item.role === 'AEW') {
    type = 'radar_station';
  }
  return `/viewer/icons/nato/def_nato_${side}_${type}_radar.svg`;
}

function iconPathForLive(category) {
  if (category === 'aa' || category === 'radar') return '/viewer/icons/vanilla/def_spaa_radar.svg';
  if (category.startsWith('ship_')) return '/viewer/icons/vanilla/def_ship_radar.svg';
  if (category === 'stronghold' || category.startsWith('warehouse_')) return '/viewer/icons/vanilla/def_structure_radar.svg';
  if (category === 'wheeled') return '/viewer/icons/vanilla/def_wheeled_radar.svg';
  if (category === 'armor' || category === 'artillery') return '/viewer/icons/vanilla/def_tracked_radar.svg';
  return '';
}

function getIcon(path, color) {
  if (!path) return null;
  const key = `${path}|${color}`;
  if (iconCache.has(key)) return iconCache.get(key);
  if (iconLoading.has(key) || Date.now() - (iconFailedAt.get(key) ?? -Infinity) < ICON_RETRY_MS) return null;
  const loading = fetch(path, { cache: 'force-cache' })
    .then(response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.text();
    })
    .then(svg => {
      let text = svg.replace(/(#fdfcff|#fff(?:fff)?|white)/gi, color);
      if (!/\bxmlns\s*=/.test(text)) text = text.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Icon decode failed'));
        image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
      });
    })
    .then(image => {
      iconCache.set(key, image);
      iconLoading.delete(key);
      if (canvas) canvas.dataset.icons = String(iconCache.size);
      scheduleRender();
      return image;
    })
    .catch(() => {
      iconLoading.delete(key);
      iconFailedAt.set(key, Date.now());
      return null;
    });
  iconLoading.set(key, loading);
  return null;
}

function drawIcon(target, sx, sy, path, color, size = 22) {
  const image = getIcon(path, color);
  if (!image) return false;
  target.save();
  target.shadowColor = 'rgba(0, 0, 0, 0.75)';
  target.shadowBlur = 4;
  target.drawImage(image, sx - size / 2, sy - size / 2, size, size);
  target.restore();
  return true;
}

function preloadIcons() {
  const colors = ['#71b8ed', '#f08078'];
  const roles = [
    { kind: 'radar', role: 'T' },
    { kind: 'radar', role: 'AEW' },
    { kind: 'launcher', role: 'L' },
    { kind: 'shorad', role: 'C' },
    { kind: 'base', system: 'Fuel Depot' },
    { kind: 'base', system: 'Ammo Depot' },
    { kind: 'base', system: 'Assembly Area' },
    { kind: 'base', system: 'Strongpoint' },
    { kind: 'base', system: 'TBM' },
  ];
  for (const team of [1, 2]) {
    for (const role of roles) {
      for (const color of colors) getIcon(iconPathForTarget({ team, ...role }), color);
    }
  }
  for (const path of [
    '/viewer/icons/vanilla/def_spaa_radar.svg',
    '/viewer/icons/vanilla/def_ship_radar.svg',
    '/viewer/icons/vanilla/def_structure_radar.svg',
    '/viewer/icons/vanilla/def_wheeled_radar.svg',
    '/viewer/icons/vanilla/def_tracked_radar.svg',
  ]) {
    for (const color of ['#71b8ed', '#f08078', '#8be4a6']) getIcon(path, color);
  }
}

function roundedRect(target, x, y, w, h, r) {
  target.beginPath();
  target.moveTo(x + r, y);
  target.lineTo(x + w - r, y);
  target.quadraticCurveTo(x + w, y, x + w, y + r);
  target.lineTo(x + w, y + h - r);
  target.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  target.lineTo(x + r, y + h);
  target.quadraticCurveTo(x, y + h, x, y + h - r);
  target.lineTo(x, y + r);
  target.quadraticCurveTo(x, y, x + r, y);
  target.closePath();
}

function drawGlyph(target, x, y, kind, color, options = {}) {
  const size = options.size ?? 20;
  const scale = size / 24;
  target.save();
  target.translate(x, y);
  if (options.angle) target.rotate(options.angle);
  target.scale(scale, scale);
  target.translate(-12, -12);
  target.lineWidth = options.lineWidth ?? 1.9;
  target.lineCap = 'round';
  target.lineJoin = 'round';
  target.fillStyle = options.filled ? color : '#191919';
  target.strokeStyle = options.stroke || color;

  if (kind === 'aircraft') {
    target.beginPath();
    target.moveTo(12, 2);
    target.lineTo(14, 10);
    target.lineTo(21, 15);
    target.lineTo(21, 18);
    target.lineTo(14, 15);
    target.lineTo(14, 20);
    target.lineTo(16, 22);
    target.lineTo(8, 22);
    target.lineTo(10, 20);
    target.lineTo(10, 15);
    target.lineTo(3, 18);
    target.lineTo(3, 15);
    target.lineTo(10, 10);
    target.closePath();
    target.fill();
    target.stroke();
  } else if (kind === 'radar') {
    target.beginPath();
    target.arc(12, 12, 10, 0, Math.PI * 2);
    target.stroke();
    target.beginPath();
    target.arc(12, 12, 7, Math.PI * 1.1, Math.PI * 1.55);
    target.stroke();
    target.beginPath();
    target.arc(12, 12, 4, Math.PI * 1.1, Math.PI * 1.55);
    target.stroke();
    target.beginPath();
    target.moveTo(12, 12);
    target.lineTo(17, 17);
    target.stroke();
    target.beginPath();
    target.arc(12, 12, 1.5, 0, Math.PI * 2);
    target.fillStyle = color;
    target.fill();
  } else if (kind === 'launcher') {
    roundedRect(target, 3, 3, 18, 18, 3);
    target.stroke();
    target.beginPath();
    target.moveTo(8, 16);
    target.lineTo(8, 9);
    target.lineTo(10, 6);
    target.lineTo(12, 9);
    target.lineTo(12, 16);
    target.moveTo(15, 16);
    target.lineTo(15, 9);
    target.lineTo(17, 6);
    target.lineTo(19, 9);
    target.lineTo(19, 16);
    target.moveTo(5, 17);
    target.lineTo(19, 17);
    target.stroke();
  } else if (kind === 'shorad') {
    roundedRect(target, 3, 4, 18, 14, 3);
    target.stroke();
    target.beginPath();
    target.moveTo(12, 4);
    target.lineTo(12, 2);
    target.moveTo(7, 9);
    target.lineTo(17, 15);
    target.moveTo(17, 9);
    target.lineTo(7, 15);
    target.stroke();
  } else if (kind === 'base') {
    target.beginPath();
    target.moveTo(4, 9);
    target.lineTo(12, 4);
    target.lineTo(20, 9);
    target.lineTo(20, 20);
    target.lineTo(4, 20);
    target.closePath();
    target.stroke();
    target.beginPath();
    target.moveTo(8, 12);
    target.lineTo(16, 12);
    target.moveTo(8, 16);
    target.lineTo(16, 16);
    target.stroke();
  } else if (kind === 'warehouse') {
    roundedRect(target, 4, 5, 16, 14, 2);
    target.stroke();
    target.beginPath();
    target.moveTo(4, 10);
    target.lineTo(20, 10);
    target.moveTo(9, 5);
    target.lineTo(9, 19);
    target.moveTo(15, 5);
    target.lineTo(15, 19);
    target.stroke();
  } else if (kind === 'ship') {
    target.beginPath();
    target.moveTo(3, 16);
    target.lineTo(7, 9);
    target.lineTo(17, 9);
    target.lineTo(21, 16);
    target.closePath();
    target.stroke();
    target.beginPath();
    target.moveTo(12, 9);
    target.lineTo(12, 5);
    target.moveTo(7, 19);
    target.lineTo(17, 19);
    target.stroke();
  } else if (kind === 'ground') {
    roundedRect(target, 3, 6, 18, 12, 2);
    target.stroke();
    target.beginPath();
    target.moveTo(7, 9);
    target.lineTo(10, 12);
    target.lineTo(7, 15);
    target.moveTo(14, 9);
    target.lineTo(17, 12);
    target.lineTo(14, 15);
    target.stroke();
  } else {
    roundedRect(target, 5, 5, 14, 14, 3);
    target.stroke();
  }
  target.restore();
}

function mapRect() {
  const side = Math.min(width, height) * view.scale;
  return {
    x: width / 2 + view.tx - side / 2,
    y: height / 2 + view.ty - side / 2,
    size: side,
  };
}

function clampView() {
  if (width <= 1 || height <= 1) return;
  const side = Math.min(width, height) * view.scale;
  const maxTx = Math.max(0, (side - width) / 2);
  const maxTy = Math.max(0, (side - height) / 2);
  view.tx = clamp(view.tx, -maxTx, maxTx);
  view.ty = clamp(view.ty, -maxTy, maxTy);
}

function zoomAtInternal(factor, px, py) {
  const oldScale = view.scale;
  const newScale = clamp(oldScale * factor, ZOOM_MIN, ZOOM_MAX);
  if (newScale === oldScale) return false;
  const rect = mapRect();
  const nx = (px - rect.x) / rect.size;
  const ny = (py - rect.y) / rect.size;
  view.scale = newScale;
  const side = Math.min(width, height) * newScale;
  view.tx = px - width / 2 + side / 2 - nx * side;
  view.ty = py - height / 2 + side / 2 - ny * side;
  return true;
}

function zoomAt(factor, px, py) {
  if (zoomAtInternal(factor, px, py)) {
    clampView();
    scheduleRender();
    queueSync();
  }
}

function updateSyncButton() {
  if (!syncBtn) return;
  syncBtn.textContent = syncMode === 'mirror' ? 'Sync' : 'Solo';
  syncBtn.title = syncMode === 'mirror'
    ? 'Sync mode: pan and zoom mirror across this PC and paired devices (click for Solo on this device)'
    : 'Solo mode: this device pans independently (click to mirror PC)';
  syncBtn.setAttribute('aria-pressed', String(syncMode === 'mirror'));
}

function applySharedView(payload) {
  if (!payload || typeof payload !== 'object') return;
  const source = payload.view && typeof payload.view === 'object' ? payload.view : payload;
  const scale = Number(source.scale);
  const tx = Number(source.tx);
  const ty = Number(source.ty);
  if (![scale, tx, ty].every(Number.isFinite)) return;
  if (!activeMapKey || (typeof payload.mapKey === 'string' && payload.mapKey !== activeMapKey)) {
    pendingSharedView = payload;
    return;
  }
  pendingSharedView = null;
  view = { scale: clamp(scale, ZOOM_MIN, ZOOM_MAX), tx, ty };
  if (Number.isFinite(source.cx) && Number.isFinite(source.cy)) {
    const side = Math.min(width, height) * view.scale;
    view.tx = side * (0.5 - source.cx);
    view.ty = side * (0.5 - source.cy);
  }
  clampView();
  scheduleRender();
}

function queueSync(immediate = false) {
  if (syncMode !== 'mirror' || !activeMapKey) return;
  clearTimeout(syncTimer);
  const send = () => {
    syncTimer = null;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const side = Math.min(width, height) * view.scale;
    const payload = { mapKey: activeMapKey, scale: view.scale, tx: view.tx, ty: view.ty, cx: 0.5 - view.tx / side, cy: 0.5 - view.ty / side };
    announcedMapKey = activeMapKey;
    ws.send(JSON.stringify({ type: 'setView', payload }));
  };
  if (immediate) send();
  else syncTimer = setTimeout(send, 120);
}

function setSyncMode(next) {
  syncMode = normalizeSyncMode(next) || 'mirror';
  persistSyncMode(syncMode);
  updateSyncButton();
  if (syncMode === 'mirror') {
    if (sharedView && activeMapKey && sharedView.mapKey === activeMapKey) applySharedView(sharedView);
    else queueSync(true);
  } else {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
}

function requestSharedView() {
  if (syncMode !== 'mirror') return;
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'requestSync' }));
}

function scheduleWsReconnect() {
  if (wsRetryTimer) return;
  wsRetryTimer = setTimeout(() => {
    wsRetryTimer = null;
    connectWS();
  }, 2000);
}

function connectWS() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  let socket;
  try {
    socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
  } catch {
    scheduleWsReconnect();
    return;
  }
  ws = socket;
  socket.onopen = () => {
    requestSharedView();
  };
  socket.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (!message || message.type !== 'state_sync') return;
    sharedView = message.payload;
    if (syncMode !== 'mirror' || !message.payload) return;
    if (!activeMapKey) {
      pendingSharedView = message.payload;
      return;
    }
    if (message.payload.mapKey === activeMapKey) {
      applySharedView(message.payload);
    } else if (announcedMapKey !== activeMapKey) {
      // Say once which map this device shows. Answering every time would make
      // two devices on different maps reply to each other without end.
      queueSync(true);
    }
  };
  socket.onclose = () => {
    if (ws === socket) ws = null;
    scheduleWsReconnect();
  };
  socket.onerror = () => {
    try { socket.close(); } catch {}
  };
}

function resizeCanvas() {
  const rect = liveEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  width = rect.width;
  height = rect.height;
  dpr = Math.min(window.devicePixelRatio || 1, 3);
  const nextWidth = Math.max(1, Math.round(width * dpr));
  const nextHeight = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
    canvas.width = nextWidth;
    canvas.height = nextHeight;
  }
  clampView();
  scheduleRender();
}

function drawAirfield(target, rect, object, color) {
  const sx = Number(object.sx);
  const sy = Number(object.sy);
  const ex = Number(object.ex);
  const ey = Number(object.ey);
  if ([sx, sy, ex, ey].every(Number.isFinite) && !(sx === 0 && sy === 0 && ex === 0 && ey === 0)) {
    target.save();
    target.strokeStyle = color;
    target.lineWidth = 2.5;
    target.lineCap = 'round';
    target.beginPath();
    target.moveTo(rect.x + sx * rect.size, rect.y + sy * rect.size);
    target.lineTo(rect.x + ex * rect.size, rect.y + ey * rect.size);
    target.stroke();
    target.restore();
  }
}

function drawLiveObjects(target, rect, layer) {
  for (const object of objects) {
    if (isPointOfInterest(object)) continue;
    const category = classifyLiveCategory(object.type, object.icon);
    const side = classifyLiveSide(object.color, object.icon);
    const color = sideColor(side);
    if (category === 'airfield') {
      if (layer === 0) drawAirfield(target, rect, object, color);
      continue;
    }
    const dynamic = DYNAMIC_CATEGORIES.has(category);
    if ((layer === 1) !== dynamic) continue;
    const pos = objectPosition(object);
    if (!pos) continue;
    const sx = rect.x + pos.x * rect.size;
    const sy = rect.y + pos.y * rect.size;
    if (sx < -30 || sx > width + 30 || sy < -30 || sy > height + 30) continue;
    const kind = liveGlyphKind(category);
    const angle = kind === 'aircraft' && (object.dx || object.dy) ? Math.atan2(Number(object.dx) || 0, -(Number(object.dy) || 0)) : 0;
    const iconPath = kind === 'aircraft' ? '' : iconPathForLive(category);
    if (!drawIcon(target, sx, sy, iconPath, color, kind === 'aircraft' ? 22 : 19)) {
      drawGlyph(target, sx, sy, kind, color, {
        filled: kind === 'aircraft',
        stroke: kind === 'aircraft' ? '#151515' : color,
        angle,
        size: kind === 'aircraft' ? 21 : 18,
        lineWidth: 1.8,
      });
    }
  }
}

function drawTargets(target, rect) {
  if (!layout || !bounds) return;
  for (const item of layout.targets) {
    const norm = worldToNormalized(bounds, item.xKm, item.zKm);
    if (norm.x < -0.1 || norm.x > 1.1 || norm.y < -0.1 || norm.y > 1.1) continue;
    const sx = rect.x + norm.x * rect.size;
    const sy = rect.y + norm.y * rect.size;
    if (sx < -30 || sx > width + 30 || sy < -30 || sy > height + 30) continue;
    const kind = item.kind === 'launcher' ? 'launcher' : item.kind === 'shorad' ? 'shorad' : item.kind === 'base' ? 'base' : 'radar';
    const color = targetColor(item.team, myTeam);
    if (!drawIcon(target, sx, sy, iconPathForTarget(item), color, item.kind === 'base' ? 24 : 25)) {
      drawGlyph(target, sx, sy, kind, color, {
        size: kind === 'base' ? 18 : 19,
        lineWidth: 1.9,
      });
    }
  }
}

function drawBlastRadii(target, rect) {
  if (!bounds || hits.length === 0) return;
  const mapMeters = bounds.spanXKm * 1000;
  if (!(mapMeters > 0)) return;
  // To scale, 10 m is about 4 px on an iPad even at full zoom, so the ring never gets smaller than the icon it goes around.
  const radiusPx = Math.max(MIN_RING_PX, rect.size * (GREEN_RADIUS_M / mapMeters));
  for (const hit of hits) {
    if (!hit) continue;
    const norm = worldToNormalized(bounds, hit.xKm, hit.zKm);
    const sx = rect.x + norm.x * rect.size;
    const sy = rect.y + norm.y * rect.size;
    target.save();
    target.beginPath();
    target.arc(sx, sy, radiusPx, 0, Math.PI * 2);
    target.fillStyle = 'rgba(139, 228, 166, 0.14)';
    target.fill();
    target.strokeStyle = 'rgba(139, 228, 166, 0.72)';
    target.lineWidth = 1.6;
    target.stroke();
    target.restore();
  }
}

function positionMarkers() {
  if (!bounds || pois.length === 0) return;
  const rect = mapRect();
  for (let index = 0; index < markerNodes.length && index < pois.length; index++) {
    const poi = pois[index];
    const el = markerNodes[index];
    const sx = rect.x + poi.x * rect.size;
    const sy = rect.y + poi.y * rect.size;
    el.style.left = `${sx}px`;
    el.style.top = `${sy}px`;
    if (el.dataset.hit === 'true') el.classList.toggle('left', sx > width - 220);
  }
}

function clearMarkers() {
  markerKey = '';
  markerLayer.replaceChildren();
  markerNodes = [];
}

function buildMarkers() {
  const show = inMatch && bounds && pois.length > 0;
  const key = show ? JSON.stringify(pois.map((_poi, index) => hits[index]?.id ?? '')) : '';
  if (show && key === markerKey) {
    positionMarkers();
    return;
  }
  clearMarkers();
  if (!show) return;
  markerKey = key;
  for (let index = 0; index < pois.length; index++) {
    const hit = hits[index];
    const el = document.createElement('div');
    if (hit) {
      el.className = 'selection-example';
      el.dataset.hit = 'true';
      el.dataset.target = hit.label;
      el.dataset.radius = String(GREEN_RADIUS_M);
      el.setAttribute('aria-label', `${hit.label}, marker selected`);
      const brackets = svgElement('svg', {
        viewBox: '0 0 44 44',
        fill: 'none',
        stroke: 'var(--selected)',
        'stroke-width': '2.9',
        'stroke-linecap': 'round',
      });
      brackets.append(makePath('M14 2H2v12M30 2h12v12M2 30v12h12M42 30v12H30'));
      const label = document.createElement('div');
      label.className = 'selection-label';
      const title = document.createElement('strong');
      title.textContent = hit.label;
      const subtitle = document.createElement('span');
      const check = svgElement('svg', {
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.8',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      });
      check.append(makePath('m3 8 3 3 7-7'));
      subtitle.append(check, 'Marker selected');
      label.append(title, subtitle);
      el.append(brackets, label);
    } else {
      el.className = 'gps-example';
      el.dataset.hit = 'false';
      el.setAttribute('aria-label', 'GPS marker');
      const brackets = svgElement('svg', {
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'var(--gps)',
        'stroke-width': '2.5',
        'stroke-linecap': 'square',
      });
      brackets.append(makePath('M10 3H3v7M14 3h7v7M3 14v7h7M21 14v7h-7'));
      const label = document.createElement('span');
      label.textContent = 'GPS marker';
      el.append(brackets, label);
    }
    markerLayer.append(el);
    markerNodes.push(el);
  }
  positionMarkers();
}

function render() {
  rafId = 0;
  if (!width || !height || liveEl.hidden) return;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#252b2d';
  ctx.fillRect(0, 0, width, height);
  const rect = mapRect();
  if (mapImage && mapImage.complete && mapImage.naturalWidth > 0) {
    ctx.drawImage(mapImage, rect.x, rect.y, rect.size, rect.size);
  } else {
    ctx.fillStyle = '#1a1e20';
    ctx.fillRect(rect.x, rect.y, rect.size, rect.size);
  }
  if (bounds) {
    drawLiveObjects(ctx, rect, 0);
    drawTargets(ctx, rect);
    drawBlastRadii(ctx, rect);
    drawLiveObjects(ctx, rect, 1);
  }
  ctx.restore();
  positionMarkers();
}

function scheduleRender() {
  if (rafId) return;
  rafId = requestAnimationFrame(render);
}

function ensureMapImage(generation) {
  const staticUrl = layout && layout.imageUrl ? layout.imageUrl : '';
  const key = staticUrl ? `static:${staticUrl}` : `live:${activeMapKey || 'na'}:${generation ?? 'live'}`;
  if (mapImageKey === key && (mapImage || mapImageLoading)) return;
  if (mapImageFailedKey === key && Date.now() - mapImageFailedAt < 3000) return;
  mapImageKey = key;
  mapImageLoading = true;
  const image = new Image();
  image.onload = () => {
    if (mapImageKey !== key) return;
    mapImage = image;
    mapImageLoading = false;
    mapImageFailedKey = '';
    if (canvas) {
      canvas.dataset.mapImage = 'loaded';
      canvas.dataset.mapSource = staticUrl ? 'majorlier' : 'game';
    }
    scheduleRender();
  };
  image.onerror = () => {
    if (mapImageKey !== key) return;
    mapImageLoading = false;
    mapImageFailedKey = key;
    mapImageFailedAt = Date.now();
    mapImageKey = '';
    if (canvas) canvas.dataset.mapImage = 'failed';
    scheduleRender();
  };
  image.src = staticUrl || `/map.img?gen=${encodeURIComponent(generation ?? 'live')}&t=${Date.now()}`;
}

function computePois() {
  if (!bounds) return [];
  const list = [];
  for (let index = 0; index < objects.length; index++) {
    const object = objects[index];
    if (!isPointOfInterest(object)) continue;
    const pos = objectPosition(object);
    if (!pos) continue;
    const world = pointToWorld(bounds, pos.x, pos.y);
    list.push({ id: index, x: pos.x, y: pos.y, xKm: world.xKm, zKm: world.zKm });
  }
  return list;
}

function computeHits() {
  if (!layout || !Array.isArray(layout.targets) || layout.targets.length === 0) return pois.map(() => null);
  const enemyTeam = myTeam === 1 ? 2 : myTeam === 2 ? 1 : 0;
  const targets = layout.targets.filter(item => turnsGreen(item) && (!enemyTeam || item.team === enemyTeam));
  return pois.map(poi => {
    const hit = findBlastHit({ xKm: poi.xKm, zKm: poi.zKm }, targets, GREEN_RADIUS_M);
    return hit ? hit.target : null;
  });
}

function showWaiting(title, copy) {
  waitingTitle.textContent = title;
  waitingCopy.textContent = copy;
  liveEl.hidden = true;
  waitingEl.hidden = false;
}

function setLive(show) {
  liveEl.hidden = !show;
  waitingEl.hidden = show;
  if (show) resizeCanvas();
}

const WAITING_FOR_GAME = ['Waiting for War Thunder', 'Open War Thunder on your computer. The live map will appear when its local interface is reachable.', 'Waiting for game'];

// Says what is missing, so it is clear which end to look at.
function offlineReason(error) {
  if (error?.status === 401) return ['Pair this device again', 'The viewer was restarted on the computer. Click Mobile there and scan the new QR code. On the computer itself, use the sign-in link in the viewer’s window.', 'Not paired'];
  if (!error || error.status) return WAITING_FOR_GAME;
  return ['Can’t reach the viewer', 'Check that the viewer’s window is still open on the computer and that this device is on the same Wi-Fi.', 'Viewer unreachable'];
}

function goOffline(initial, error) {
  const [title, copy, status] = offlineReason(error);
  lastSnapshot = '';
  connected = false;
  inMatch = false;
  teamHint = 0;
  layout = null;
  myTeam = 0;
  bounds = null;
  objects = [];
  pois = [];
  hits = [];
  clearMarkers();
  showWaiting(title, copy);
  statusEl.textContent = initial ? 'Connecting' : status;
  dotEl.classList.remove('live');
}

async function fetchText(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const response = await fetch(path, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(path) {
  return JSON.parse(await fetchText(path));
}

async function loadLayouts() {
  try {
    const data = await fetchJson('/viewer/maps');
    layouts = Array.isArray(data.layouts) ? data.layouts : [];
    lastSnapshot = '';
  } catch {
    // Without this data there are no targets, so keep trying.
    setTimeout(loadLayouts, 3000);
    return;
  }
  preloadIcons();
  scheduleRender();
}

function pollFailed(error) {
  const now = Date.now();
  failingSince ||= now;
  if (!connected || error?.status === 401 || now - failingSince >= OFFLINE_AFTER_MS) goOffline(false, error);
  else statusEl.textContent = 'Reconnecting';
}

async function poll() {
  if (polling || document.hidden) return;
  polling = true;
  try {
    let text;
    try { text = await fetchText('/viewer/live'); } catch (error) { pollFailed(error); return; }
    failingSince = 0;
    connected = true;
    if (inMatch && text === lastSnapshot) {
      statusEl.textContent = 'Map available';
      ensureMapImage(mapInfo?.map_generation);
      return;
    }
    const { info, objects: liveObjects, indicators } = JSON.parse(text);
    if (typeof indicators?.type === 'string' && indicators.type) {
      const hint = inferTeamFromCraft(indicators.type);
      if (hint) teamHint = hint;
    }
    const objectList = Array.isArray(liveObjects) ? liveObjects : [];
    const infoBounds = boundsFromMapInfo(info);
    const incomingGeneration = infoBounds && info && info.map_generation !== undefined ? info.map_generation : undefined;
    const previousGeneration = mapInfo && mapInfo.map_generation !== undefined ? mapInfo.map_generation : undefined;
    const generationChanged = Boolean(incomingGeneration !== undefined && previousGeneration !== undefined && incomingGeneration !== previousGeneration);
    const previousLayout = generationChanged ? null : layout;
    const previousTeam = generationChanged ? 0 : myTeam;
    const previousBounds = generationChanged ? null : bounds;
    let activeBounds = infoBounds;
    let activeLayout = null;
    let team = 0;

    if (infoBounds) {
      if (objectList.length > 0) {
        const match = matchLayout({ bounds: infoBounds, objects: objectList, layouts, playerTeamHint: teamHint });
        if (match) {
          activeLayout = match.layout;
          team = match.myTeam;
        }
      } else if (previousLayout && previousBounds && previousLayout.minKm === infoBounds.minXKm && previousLayout.spanKm === infoBounds.spanXKm) {
        activeLayout = previousLayout;
        team = previousTeam;
      }
    } else if (objectList.length > 0) {
      const match = matchLayout({ bounds: null, objects: objectList, layouts, playerTeamHint: teamHint });
      if (match) {
        activeLayout = match.layout;
        team = match.myTeam;
        activeBounds = boundsFromLayout(match.layout);
      } else if (previousLayout && previousBounds) {
        activeLayout = previousLayout;
        team = previousTeam;
        activeBounds = previousBounds;
      } else if (objectList.length >= 4) {
        activeBounds = {
          minXKm: -65.536, maxXKm: 65.536,
          minZKm: -65.536, maxZKm: 65.536,
          spanXKm: 131.072, spanZKm: 131.072,
        };
      }
    }

    if (!activeBounds) {
      inMatch = false;
      layout = null;
      myTeam = 0;
      bounds = null;
      objects = [];
      pois = [];
      hits = [];
      clearMarkers();
      showWaiting('Waiting for battle', 'War Thunder is running. The live map will appear when you enter a battle.');
      statusEl.textContent = 'Waiting for battle';
      dotEl.classList.remove('live');
      mapModeEl.textContent = 'Live War Thunder';
      mapNameEl.textContent = '—';
      return;
    }

    layout = activeLayout;
    myTeam = team;
    bounds = activeBounds;
    if (infoBounds) mapInfo = info;
    objects = objectList;
    const generation = mapInfo && mapInfo.map_generation !== undefined ? mapInfo.map_generation : undefined;
    const nextMapKey = `${generation ?? 'na'}:${layout ? `${layout.id}${layout.mirror ? '-m' : ''}` : 'live'}`;
    if (nextMapKey !== activeMapKey) {
      activeMapKey = nextMapKey;
      view = { scale: 1, tx: 0, ty: 0 };
      if (syncMode === 'mirror') {
        const pending = pendingSharedView && pendingSharedView.mapKey === activeMapKey
          ? pendingSharedView
          : sharedView && sharedView.mapKey === activeMapKey ? sharedView : null;
        if (pending) applySharedView(pending);
        else if (ws && ws.readyState === WebSocket.OPEN) queueSync(true);
      }
    }
    if (layout) {
      mapModeEl.textContent = layout.mirror ? 'Nuclear Escalation · Mirror' : 'Nuclear Escalation';
      mapNameEl.textContent = layout.label;
    } else {
      mapModeEl.textContent = 'Live War Thunder';
      mapNameEl.textContent = infoBounds ? 'Live map' : 'Live War Thunder';
    }
    inMatch = true;
    ensureMapImage(generation);
    pois = computePois();
    hits = computeHits();
    buildMarkers();
    setLive(true);
    statusEl.textContent = 'Map available';
    dotEl.classList.add('live');
    scheduleRender();
    lastSnapshot = text;
  } catch {
    pollFailed();
  } finally {
    polling = false;
    clearTimeout(pollTimer);
    const delay = inMatch ? POLL_MS : connected ? 1000 : 1200;
    pollTimer = setTimeout(poll, delay);
  }
}

function pinchState(a, b) {
  return {
    mode: 'pinch',
    midX: (a.x + b.x) / 2,
    midY: (a.y + b.y) / 2,
    dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}

function pointerCoordinates(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

canvas.addEventListener('pointerdown', event => {
  if (!inMatch) return;
  event.preventDefault();
  canvas.setPointerCapture(event.pointerId);
  const point = pointerCoordinates(event);
  pointers.set(event.pointerId, point);
  if (pointers.size === 1) {
    gesture = { mode: 'pan', id: event.pointerId, startX: point.x, startY: point.y, tx: view.tx, ty: view.ty };
  } else if (pointers.size === 2) {
    const values = [...pointers.values()];
    gesture = pinchState(values[0], values[1]);
  }
  canvas.classList.add('dragging');
});

canvas.addEventListener('pointermove', event => {
  if (!pointers.has(event.pointerId)) return;
  const point = pointerCoordinates(event);
  pointers.set(event.pointerId, point);
  if (pointers.size === 1 && gesture?.mode === 'pan' && gesture.id === event.pointerId) {
    view.tx = gesture.tx + (point.x - gesture.startX);
    view.ty = gesture.ty + (point.y - gesture.startY);
    clampView();
    scheduleRender();
    queueSync();
  } else if (pointers.size === 2) {
    const values = [...pointers.values()];
    const next = pinchState(values[0], values[1]);
    if (gesture?.mode !== 'pinch') {
      gesture = next;
      return;
    }
    view.tx += next.midX - gesture.midX;
    view.ty += next.midY - gesture.midY;
    zoomAtInternal(next.dist / gesture.dist, next.midX, next.midY);
    clampView();
    gesture = next;
    scheduleRender();
    queueSync();
  }
});

function endPointer(event) {
  if (!pointers.has(event.pointerId)) return;
  pointers.delete(event.pointerId);
  if (pointers.size === 0) {
    gesture = null;
    canvas.classList.remove('dragging');
  } else if (pointers.size === 1) {
    const [id, point] = [...pointers.entries()][0];
    gesture = { mode: 'pan', id, startX: point.x, startY: point.y, tx: view.tx, ty: view.ty };
  }
}

canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('lostpointercapture', endPointer);

canvas.addEventListener('wheel', event => {
  event.preventDefault();
  if (!inMatch) return;
  const point = pointerCoordinates(event);
  zoomAt(Math.exp(-event.deltaY * 0.0015), point.x, point.y);
}, { passive: false });

zoomInBtn.addEventListener('click', () => zoomAt(1.35, width / 2, height / 2));
zoomOutBtn.addEventListener('click', () => zoomAt(1 / 1.35, width / 2, height / 2));
fitBtn.addEventListener('click', () => {
  view = { scale: 1, tx: 0, ty: 0 };
  scheduleRender();
  queueSync();
});

retryBtn.addEventListener('click', () => {
  clearTimeout(pollTimer);
  failingSince = 0;
  statusEl.textContent = 'Connecting';
  poll();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    clearTimeout(pollTimer);
    poll();
  }
});

if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(resizeCanvas).observe(liveEl);
} else {
  window.addEventListener('resize', resizeCanvas);
}

if (!document.fullscreenEnabled) {
  fullscreenBtn.hidden = true;
} else {
  fullscreenBtn.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {}
  });
  document.addEventListener('fullscreenchange', () => fullscreenBtn.setAttribute('aria-label', document.fullscreenElement ? 'Exit full screen' : 'Full screen'));
}

async function copyText(text, button) {
  if (!text || !button) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try { document.execCommand('copy'); } catch {}
    area.remove();
  }
  const original = button.textContent;
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = original; }, 1200);
}

function renderMobileModal() {
  if (!networkInfo) {
    lanWarningEl.hidden = false;
    lanWarningEl.textContent = 'Network information unavailable.';
    qrImageEl.hidden = true;
    qrImageEl.removeAttribute('src');
    qrPlaceholderEl.hidden = false;
    qrPlaceholderEl.textContent = 'QR unavailable';
    pairUrlEl.textContent = '—';
    firewallCommandEl.textContent = '—';
    pairAddressesEl.hidden = true;
    allowLanBtn.hidden = true;
    return;
  }
  const info = networkInfo;
  firewallCommandEl.textContent = info.firewallCommand || '—';
  if (!info.lanEnabled) {
    lanWarningEl.hidden = false;
    lanWarningEl.textContent = 'Server is bound to local-only (' + info.bindHost + '). Close it and open the Start WT-Escalation file, or run node lite/server.mjs --lan, to enable QR pairing on this Wi-Fi.';
    qrImageEl.hidden = true;
    qrImageEl.removeAttribute('src');
    qrPlaceholderEl.hidden = false;
    qrPlaceholderEl.textContent = 'LAN pairing is off';
    pairUrlEl.textContent = info.localUrl;
    pairAddressesEl.hidden = true;
    allowLanBtn.hidden = true;
    firewallResultEl.textContent = '';
    return;
  }
  if (!Array.isArray(info.addresses) || info.addresses.length === 0) {
    lanWarningEl.hidden = false;
    lanWarningEl.textContent = 'No private IPv4 LAN address was detected on this computer.';
    qrImageEl.hidden = true;
    qrImageEl.removeAttribute('src');
    qrPlaceholderEl.hidden = false;
    qrPlaceholderEl.textContent = 'No LAN address';
    pairUrlEl.textContent = info.localUrl;
    pairAddressesEl.hidden = true;
    allowLanBtn.hidden = true;
    return;
  }
  lanWarningEl.hidden = true;
  if (!selectedPairIp || !info.addresses.some(address => address.ip === selectedPairIp)) {
    selectedPairIp = info.primaryIp || info.addresses[0].ip;
  }
  const active = info.addresses.find(address => address.ip === selectedPairIp) || info.addresses[0];
  pairUrlEl.textContent = active.url;
  pairAddressesEl.replaceChildren();
  if (info.addresses.length > 1) {
    pairAddressesEl.hidden = false;
    for (const address of info.addresses) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pair-address';
      button.textContent = address.iface + ': ' + address.ip + (address.recommended ? ' ★' : '');
      button.setAttribute('aria-pressed', String(address.ip === active.ip));
      button.addEventListener('click', () => {
        selectedPairIp = address.ip;
        renderMobileModal();
      });
      pairAddressesEl.append(button);
    }
  } else {
    pairAddressesEl.hidden = true;
  }
  qrImageEl.hidden = false;
  qrPlaceholderEl.hidden = true;
  qrImageEl.src = '/viewer/qr.svg?ip=' + encodeURIComponent(active.ip) + '&t=' + Date.now();
  allowLanBtn.hidden = !info.firewallCanAutoEnable || info.firewallStatus === 'allowed';
  firewallResultEl.textContent = info.firewallStatus === 'allowed' ? 'Port open on private Wi-Fi' : '';
}

async function openMobileModal() {
  mobileModal.hidden = false;
  mobileOpenBtn.setAttribute('aria-expanded', 'true');
  lanWarningEl.hidden = true;
  qrImageEl.hidden = true;
  qrImageEl.removeAttribute('src');
  qrPlaceholderEl.hidden = false;
  qrPlaceholderEl.textContent = 'Loading…';
  pairUrlEl.textContent = '—';
  firewallCommandEl.textContent = '—';
  firewallResultEl.textContent = '';
  try {
    networkInfo = await fetchJson('/viewer/network');
  } catch {
    networkInfo = null;
  }
  renderMobileModal();
}

function closeMobileModal() {
  mobileModal.hidden = true;
  mobileOpenBtn.setAttribute('aria-expanded', 'false');
}

mobileOpenBtn.addEventListener('click', () => { void openMobileModal(); });
mobileCloseBtn.addEventListener('click', closeMobileModal);
mobileModal.addEventListener('click', event => {
  if (event.target === mobileModal) closeMobileModal();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !mobileModal.hidden) closeMobileModal();
});
copyUrlBtn.addEventListener('click', () => { void copyText(pairUrlEl.textContent, copyUrlBtn); });
copyFirewallBtn.addEventListener('click', () => { void copyText(firewallCommandEl.textContent, copyFirewallBtn); });
allowLanBtn.addEventListener('click', async () => {
  allowLanBtn.disabled = true;
  firewallResultEl.textContent = 'Waiting for firewall prompt…';
  try {
    const response = await fetch('/viewer/network/firewall', { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (data.ok) {
      firewallResultEl.textContent = 'Port open on private Wi-Fi';
      allowLanBtn.hidden = true;
    } else {
      firewallResultEl.textContent = data.error || 'Could not enable LAN access.';
    }
  } catch {
    firewallResultEl.textContent = 'Could not reach the local server.';
  }
  allowLanBtn.disabled = false;
});
syncBtn.addEventListener('click', () => setSyncMode(syncMode === 'mirror' ? 'independent' : 'mirror'));

for (const event of ['pageshow', 'online']) {
  window.addEventListener(event, () => {
    if (!ws || ws.readyState > WebSocket.OPEN) connectWS();
    else requestSharedView();
  });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (!ws || ws.readyState > WebSocket.OPEN) connectWS();
  else requestSharedView();
});

updateSyncButton();
goOffline(true);
connectWS();
loadLayouts().finally(() => poll());
