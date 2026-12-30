// Read-only access to the game's own local web service (127.0.0.1:8111).
// Every request here is a plain GET. Nothing is ever sent to the game.
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

// How old an answer may be before the game is asked again. Several devices
// can watch at once without the game seeing more requests.
const MAX_AGE_MS = { '/map_obj.json': 150, '/map_info.json': 1000, '/indicators': 2000 };

export function createGameFeed(origin) {
  const shared = new Map();

  async function read(path, timeout = 4000) {
    const response = await fetch(new URL(path, origin), { redirect: 'error', signal: AbortSignal.timeout(timeout) });
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) throw new Error('Game response too large');
      chunks.push(chunk);
    }
    return { status: response.status, ok: response.ok, headers: response.headers, body: Buffer.concat(chunks) };
  }

  async function readJsonText(path) {
    const response = await read(path, 3000);
    if (!response.ok) throw new Error(`Game answered HTTP ${response.status}`);
    const text = response.body.toString('utf8');
    JSON.parse(text);
    return text;
  }

  function sharedJsonText(path) {
    const entry = shared.get(path);
    if (entry && (entry.pending || Date.now() - entry.at < MAX_AGE_MS[path])) return entry.promise;
    const next = { at: 0, pending: true, promise: null };
    next.promise = readJsonText(path).then(
      text => { next.pending = false; next.at = Date.now(); return text; },
      error => { shared.delete(path); throw error; },
    );
    shared.set(path, next);
    return next.promise;
  }

  // One answer with everything a device needs for a refresh.
  async function snapshot() {
    const [info, objects, indicators] = await Promise.allSettled(
      ['/map_info.json', '/map_obj.json', '/indicators'].map(sharedJsonText),
    );
    if (info.status === 'rejected') throw info.reason;
    if (objects.status === 'rejected') throw objects.reason;
    return `{"info":${info.value},"objects":${objects.value},"indicators":${indicators.status === 'fulfilled' ? indicators.value : 'null'}}`;
  }

  return { read, snapshot };
}
