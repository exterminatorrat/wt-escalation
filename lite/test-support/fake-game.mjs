// A made-up stand-in for the game's own localhost map service (127.0.0.1:8111).
// It serves invented positions, never anything recorded from a real match.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { MAP_CONFIGS, boundsFromLayout, buildLayout, worldToNormalized } from '../core.mjs';

const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export function readLayout(id, mirror = false) {
  const config = MAP_CONFIGS.find(item => item.id === id);
  const file = new URL(`../../assets/nt-map/${mirror ? config.mirrorFile : config.file}`, import.meta.url);
  return buildLayout(config, mirror, JSON.parse(readFileSync(file, 'utf8')));
}

export async function startFakeGame({ map = 'kamchatka', mirror = false, myTeam = 2, craft = myTeam === 1 ? 'su_35s' : 'f_15ex', port = 0 } = {}) {
  const layout = readLayout(map, mirror);
  const bounds = boundsFromLayout(layout);
  const enemies = layout.targets.filter(target => target.team !== myTeam);
  const state = { mode: 'battle', poi: null, generation: 1, craft, extra: [] };
  const counts = {};

  // Six decimals, as in published samples of the real feed. One step is 0.13 m or 0.26 m, depending on the map.
  const round = value => Math.round(value * 1e6) / 1e6;
  const point = (xKm, zKm) => { const pos = worldToNormalized(bounds, xKm, zKm); return { x: round(pos.x), y: round(pos.y) }; };
  const objects = () => {
    const list = layout.airfields.map(field => {
      const pos = point(field.xKm, field.zKm);
      return {
        type: 'airfield', icon: 'none', color: field.team === myTeam ? '#185AFF' : '#FA3200',
        sx: pos.x - 0.004, sy: pos.y, ex: pos.x + 0.004, ey: pos.y,
      };
    });
    list.push({ type: 'aircraft', icon: 'Player', color: '#faC81E', x: 0.52, y: 0.61, dx: 0.4, dy: -0.9 });
    list.push(...state.extra);
    if (state.poi) {
      const pos = point(state.poi.xKm, state.poi.zKm);
      list.push({ type: 'point_of_interest', icon: 'point_of_interest', color: '#fa0C00', x: pos.x, y: pos.y });
    }
    return list;
  };

  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://game.local').pathname;
    counts[path] = (counts[path] ?? 0) + 1;
    const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
    const inBattle = state.mode === 'battle';
    if (path === '/map_info.json') {
      json(inBattle
        ? { valid: true, map_generation: state.generation, map_min: [bounds.minXKm * 1000, bounds.minZKm * 1000], map_max: [bounds.maxXKm * 1000, bounds.maxZKm * 1000] }
        : { valid: false });
    } else if (path === '/map_obj.json') json(inBattle ? objects() : []);
    else if (path === '/indicators') json(inBattle ? { valid: true, type: state.craft } : { valid: false });
    else if (path === '/map.img') { res.setHeader('Content-Type', 'image/png'); res.end(ONE_PIXEL_PNG); }
    else if (path === '/') { res.setHeader('Content-Type', 'text/html'); res.end('<html>Made-up game map page</html>'); }
    else { res.statusCode = 404; res.end(); }
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));

  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    layout,
    enemies,
    state,
    counts,
    aimAt(target, metersEast = 0) { state.poi = { xKm: target.xKm + metersEast / 1000, zKm: target.zKm }; return Date.now(); },
    clearAim() { state.poi = null; },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}
