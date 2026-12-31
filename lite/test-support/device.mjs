// Runs the real viewer script, exactly as the server delivers it, against a
// small stand-in for a browser page. One worker is one "device". It is not a
// browser: it checks the viewer's logic and data path, not Safari or Chrome.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export function openDevice({ url, cookie, width = 1180, height = 820, dpr = 2, canvasModule = '' }) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { url, cookie, width, height, dpr, canvasModule } });
  let nextId = 1;
  const waiting = new Map();
  const changes = [];
  const watchers = new Set();
  worker.on('message', message => {
    if (message.change) {
      changes.push(message.change);
      for (const check of [...watchers]) check();
      return;
    }
    const entry = waiting.get(message.id);
    if (!entry) return;
    waiting.delete(message.id);
    if (message.error) entry.reject(new Error(message.error)); else entry.resolve(message.result);
  });
  worker.on('error', error => { for (const entry of waiting.values()) entry.reject(error); waiting.clear(); });
  const call = (action, args = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, action, args });
  });
  return {
    changes,
    read: () => call('read'),
    click: selector => call('click', { selector }),
    wheel: args => call('wheel', args),
    drag: args => call('drag', args),
    aim: args => call('aim', args),
    dragAim: args => call('dragAim', args),
    pointer: args => call('pointer', args),
    hide: hidden => call('hide', { hidden }),
    picture: file => call('picture', { file }),
    resetTimings: () => call('resetTimings'),
    async until(match, timeout = 5000) {
      const started = Date.now();
      for (;;) {
        const state = await call('read');
        if (match(state)) return state;
        if (Date.now() - started > timeout) throw new Error('Device never reached the expected state: ' + JSON.stringify(state));
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    },
    // Resolves with the time the marker first showed the wanted state.
    markerChange(match, timeout = 5000) {
      const from = changes.length;
      return new Promise((resolve, reject) => {
        const check = () => {
          const found = changes.slice(from).find(change => match(change));
          if (!found) return;
          watchers.delete(check);
          clearTimeout(timer);
          resolve(found);
        };
        const timer = setTimeout(() => { watchers.delete(check); reject(new Error('Marker did not change')); }, timeout);
        watchers.add(check);
        check();
      });
    },
    close: () => worker.terminate(),
  };
}

if (!isMainThread && workerData?.url && parentPort) await runDevice();

// The canvas library used for pictures ignores <style> inside an SVG, which
// browsers support, so its class rules are written onto the elements.
function inlineSvgClasses(data) {
  let svg = data.toString('utf8');
  const rules = new Map();
  for (const [, selectors, body] of (/<style>([\s\S]*?)<\/style>/.exec(svg)?.[1] ?? '').matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    for (const selector of selectors.split(',')) {
      const name = selector.trim().slice(1);
      rules.set(name, (rules.get(name) ?? '') + body.replace(/\s+/g, ' ') + ';');
    }
  }
  svg = svg.replace(/class="([^"]+)"/g, (_match, names) => {
    const styles = new Map(names.split(' ').flatMap(name => (rules.get(name) ?? '').split(';')).map(rule => rule.split(':').map(part => part.trim())).filter(pair => pair.length === 2));
    return [...styles].map(([key, value]) => `${key}="${value}"`).join(' ');
  });
  return Buffer.from(svg);
}

async function runDevice() {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { url, cookie, width, height, dpr, canvasModule } = workerData;
  const canvasLib = canvasModule ? await import(canvasModule) : null;
  const base = new URL(url);
  const nativeFetch = globalThis.fetch;
  const NativeWebSocket = globalThis.WebSocket;
  const timings = { frames: [], ws: { sent: 0, received: 0 }, requests: {} };

  const noopContext = new Proxy({}, { get: (_target, key) => (key === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}), set: () => true });

  class Element {
    constructor(tag = 'div', id = '') {
      this.tagName = tag.toUpperCase(); this.id = id; this.children = []; this.dataset = {}; this.style = {};
      this.attributes = {}; this.listeners = {}; this.hidden = false; this.text = ''; this.className = ''; this.disabled = false;
      const element = this;
      this.classList = {
        list: new Set(),
        add(...names) { names.forEach(name => this.list.add(name)); },
        remove(...names) { names.forEach(name => this.list.delete(name)); },
        toggle(name, on) { if (on ?? !this.list.has(name)) this.list.add(name); else this.list.delete(name); },
        contains(name) { return this.list.has(name) || element.className.split(' ').includes(name); },
      };
    }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(child => (typeof child === 'string' ? child : child.textContent)).join(''); }
    append(...nodes) { for (const node of nodes) if (node instanceof Element) node.parent = this; this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    getAttribute(key) { return this.attributes[key] ?? null; }
    removeAttribute(key) { delete this.attributes[key]; if (key === 'src') this.src = ''; }
    addEventListener(name, handler) { (this.listeners[name] ??= []).push(handler); }
    emit(name, event = {}) { for (const handler of this.listeners[name] ?? []) handler({ type: name, preventDefault() {}, stopPropagation() {}, target: this, ...event }); }
    setPointerCapture() {}
    focus() {}
    blur() {}
    select() {}
    // Only the map has a size here; buttons take no room.
    getBoundingClientRect() { const [w, h] = ['map', 'live'].includes(this.id) ? [width, height] : [0, 0]; return { left: 0, top: 0, width: w, height: h, right: w, bottom: h }; }
  }
  function canvasElement(id = '') {
    const element = new Element('canvas', id);
    const real = canvasLib ? canvasLib.createCanvas(1, 1) : null;
    for (const side of ['width', 'height']) {
      let value = 1;
      Object.defineProperty(element, side, { get: () => (real ? real[side] : value), set: next => { if (real) real[side] = next; else value = next; } });
    }
    element.real = real;
    element.getContext = () => {
      if (!real) return noopContext;
      const context = real.getContext('2d');
      if (!context.wrapped) {
        const draw = context.drawImage.bind(context);
        context.drawImage = (source, ...rest) => draw(source.real ?? source, ...rest);
        context.wrapped = true;
      }
      return context;
    };
    return element;
  }

  const nodes = new Map();
  const listeners = {};
  const document = {
    hidden: false, visibilityState: 'visible', cookie: '', fullscreenEnabled: false, body: new Element('body'), documentElement: new Element('html'),
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, selector === '#map' ? canvasElement('map') : new Element('div', selector.slice(1)));
      return nodes.get(selector);
    },
    querySelectorAll: () => [],
    createElement: tag => (tag === 'canvas' ? canvasElement() : new Element(tag)),
    createElementNS: (_ns, tag) => new Element(tag),
    addEventListener(name, handler) { (listeners[name] ??= []).push(handler); },
    execCommand: () => true,
  };
  const storage = new Map();
  const window = {
    devicePixelRatio: dpr,
    location: { protocol: base.protocol, host: base.host, hash: base.hash, href: base.href, pathname: base.pathname },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    history: { replaceState() {} },
    addEventListener() {},
  };
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('document', document);
  define('window', window);
  define('location', window.location);
  define('history', window.history);
  define('navigator', { clipboard: { writeText: async () => {} } });
  define('requestAnimationFrame', callback => setTimeout(() => {
    const started = performance.now();
    callback(started);
    timings.frames.push(performance.now() - started);
  }, 16));
  define('ResizeObserver', class { observe() {} });
  define('fetch', (path, options = {}) => {
    const target = new URL(path, base);
    timings.requests[target.pathname] = (timings.requests[target.pathname] ?? 0) + 1;
    return nativeFetch(target, { ...options, cache: undefined, headers: { ...options.headers, Cookie: cookie } });
  });
  define('Image', class {
    complete = false; naturalWidth = 0;
    set src(value) { void this.load(value); }
    async load(value) {
      try {
        let data;
        if (value.startsWith('data:')) data = Buffer.from(decodeURIComponent(value.slice(value.indexOf(',') + 1)));
        else {
          const response = await globalThis.fetch(value);
          if (!response.ok) throw new Error('HTTP ' + response.status);
          data = Buffer.from(await response.arrayBuffer());
        }
        if (canvasLib) this.real = await canvasLib.loadImage(value.startsWith('data:image/svg') ? inlineSvgClasses(data) : data);
        this.complete = true;
        this.naturalWidth = this.real?.width ?? 1;
        this.naturalHeight = this.real?.height ?? 1;
        this.width = this.naturalWidth; this.height = this.naturalHeight;
        this.onload?.();
      } catch (error) { this.onerror?.(error); }
    }
  });
  define('WebSocket', class extends NativeWebSocket {
    constructor(address) {
      super(address, { headers: { Cookie: cookie, Origin: base.origin } });
      this.addEventListener('message', () => { timings.ws.received++; });
    }
    send(data) { timings.ws.sent++; super.send(data); }
  });

  const dir = mkdtempSync(join(tmpdir(), 'wt-device-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const name of ['viewer.js', 'core.js']) {
    const response = await globalThis.fetch('/viewer/' + name);
    if (!response.ok) throw new Error(`Could not load ${name}: HTTP ${response.status}`);
    writeFileSync(join(dir, name), await response.text());
  }
  await import(pathToFileURL(join(dir, 'viewer.js')).href);

  const markers = () => document.querySelector('#markers').children.map(node => ({
    green: node.dataset.hit === 'true', label: node.textContent, left: node.style.left, top: node.style.top,
  }));
  const aimNode = number => document.querySelector('#aim-points').children.find(node => node.dataset.number === String(number));
  const aims = () => document.querySelector('#aim-points').children.map(node => {
    const [, number, below] = node.children;
    const [label, remove] = below.children;
    return {
      n: Number(node.dataset.number), number: number.textContent, green: node.dataset.hit === 'true', label: label.textContent,
      x: parseFloat(node.style.left), y: parseFloat(node.style.top), selected: !remove.hidden,
    };
  }).sort((a, b) => a.n - b.n);
  const send = ({ on = '#map', aim, type, id = 1, x, y, pointerType = 'mouse' }) => (aim === undefined ? document.querySelector(on) : aimNode(aim))
    .emit(type, { pointerId: id, clientX: x, clientY: y, pointerType, button: 0 });
  let last = '';
  setInterval(() => {
    const now = markers();
    const key = JSON.stringify(now.map(item => [item.green, item.left, item.top]));
    if (key === last) return;
    last = key;
    parentPort.postMessage({ change: { at: Date.now(), green: now[0]?.green ?? false, count: now.length, left: now[0]?.left, top: now[0]?.top } });
  }, 1);

  const text = selector => document.querySelector(selector).textContent;
  const actions = {
    read: () => ({
      live: !document.querySelector('#live').hidden, status: text('#status'), map: text('#map-name'), mode: text('#map-mode'),
      waitingTitle: text('#waiting-title'), waitingCopy: text('#waiting-copy-text'), sync: text('#sync-mode'),
      modalOpen: !document.querySelector('#mobile-modal').hidden, qr: document.querySelector('#qr-image').src ?? '',
      pairUrl: text('#pair-url'), warning: document.querySelector('#lan-warning').hidden ? '' : text('#lan-warning'), allowLanHidden: document.querySelector('#allow-lan').hidden,
      icons: Number(document.querySelector('#map').dataset.icons ?? 0), mapImage: document.querySelector('#map').dataset.mapImage ?? '',
      markers: markers(), aims: aims(), note: text('#live-note'), timings,
    }),
    click: ({ selector }) => document.querySelector(selector).emit('click'),
    wheel: ({ x = width / 2, y = height / 2, deltaY }) => document.querySelector('#map').emit('wheel', { clientX: x, clientY: y, deltaY }),
    drag: ({ from, to }) => {
      const map = document.querySelector('#map');
      map.emit('pointerdown', { pointerId: 1, clientX: from[0], clientY: from[1] });
      map.emit('pointermove', { pointerId: 1, clientX: to[0], clientY: to[1] });
      map.emit('pointerup', { pointerId: 1 });
    },
    pointer: send,
    // Taps the point's Remove button, or drags the point the way a mouse or a finger does.
    aim: ({ remove }) => aimNode(remove).children[2].children[1].emit('click'),
    dragAim: ({ n, to, pointerType, steps = 6 }) => {
      const { x, y } = aims().find(item => item.n === n);
      send({ aim: n, type: 'pointerdown', x, y, pointerType });
      for (let step = 1; step <= steps; step++) send({ aim: n, type: 'pointermove', x: x + (to[0] - x) * step / steps, y: y + (to[1] - y) * step / steps, pointerType });
      send({ aim: n, type: 'pointerup', x: to[0], y: to[1], pointerType });
    },
    hide: ({ hidden }) => {
      document.hidden = hidden; document.visibilityState = hidden ? 'hidden' : 'visible';
      for (const handler of listeners.visibilitychange ?? []) handler();
    },
    picture: ({ file }) => { writeFileSync(file, document.querySelector('#map').real.toBuffer('image/png')); return { width: document.querySelector('#map').width }; },
    resetTimings: () => { timings.frames = []; timings.requests = {}; timings.ws = { sent: 0, received: 0 }; },
  };
  parentPort.on('message', async ({ id, action, args }) => {
    try { parentPort.postMessage({ id, result: await actions[action](args) }); } catch (error) { parentPort.postMessage({ id, error: error.stack }); }
  });
}
