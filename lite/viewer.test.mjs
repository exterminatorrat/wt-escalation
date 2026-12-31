// Runs the real viewer page script on stand-in devices against a made-up game.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createViewer } from './server.mjs';
import { startFakeGame } from './test-support/fake-game.mjs';
import { openDevice } from './test-support/device.mjs';

let game; let viewer; let url; let pc; let ipad; let target;
const cookie = 'wt_viewer=s';
const onScreen = state => state.live && state.markers.length === 1;
const listen = (server, port = 0) => new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
const stop = server => new Promise(resolve => { server.closeWs(); server.closeAllConnections(); server.close(resolve); });

before(async () => {
  game = await startFakeGame();
  // An S-300 radar with no other target near the edge of its circle to the east.
  target = game.enemies.find(item => item.label === 'S-300 · Radar' && [9.8, 10.2, 50, 150].every(meters =>
    game.enemies.every(other => other === item || Math.hypot(other.xKm - item.xKm - meters / 1000, other.zKm - item.zKm) > 0.011)));
  viewer = createViewer({ upstream: game.origin, secret: 's' });
  await listen(viewer);
  url = `http://127.0.0.1:${viewer.address().port}/viewer`;
  game.aimAt(target, 150);
  pc = openDevice({ url, cookie, width: 1920, height: 1000, dpr: 1 });
  ipad = openDevice({ url, cookie, width: 1180, height: 820, dpr: 2 });
  await Promise.all([pc.until(onScreen, 10000), ipad.until(onScreen, 10000)]);
});
after(async () => { await pc?.close(); await ipad?.close(); await stop(viewer); await game.close(); });

test('the aiming point is yellow just outside 10 m of a target and green just inside, on both devices', async () => {
  for (const [meters, green] of [[10.2, false], [9.8, true], [10.2, false], [0, true], [50, false], [150, false]]) {
    game.aimAt(target, meters);
    for (const device of [pc, ipad]) {
      const state = await device.until(now => onScreen(now) && now.markers[0].green === green);
      assert.match(state.markers[0].label, green ? /S-300 · Radar/ : /Live aiming point/);
      assert.equal(state.map, 'Kamchatka');
    }
  }
});

test('friendly targets never turn the marker green', async () => {
  const friendly = game.layout.targets.find(item => item.team === 2 && game.enemies.every(enemy => Math.hypot(enemy.xKm - item.xKm, enemy.zKm - item.zKm) > 1));
  const moved = ipad.markerChange(change => change.count === 1);
  game.aimAt(friendly);
  assert.equal((await moved).green, false);
});

test('Sync shows the same place on screens of different sizes, and Solo does not follow', async () => {
  game.aimAt(target, 0);
  const place = async (device, width, height) => {
    const [marker] = (await device.read()).markers;
    return [parseFloat(marker.left) - width / 2, parseFloat(marker.top) - height / 2].map(value => value / Math.min(width, height));
  };
  await ipad.until(state => state.markers[0]?.green);
  for (let i = 0; i < 5; i++) await pc.wheel({ x: 700, y: 650, deltaY: -400 });
  await pc.drag({ from: [900, 500], to: [840, 470] });
  await new Promise(resolve => setTimeout(resolve, 500));
  const [a, b] = [await place(pc, 1920, 1000), await place(ipad, 1180, 820)];
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.005, `PC ${a} and iPad ${b} should match`);
  await ipad.click('#sync-mode');
  await pc.click('#fit');
  await new Promise(resolve => setTimeout(resolve, 400));
  const solo = await place(ipad, 1180, 820);
  assert.ok(Math.hypot(b[0] - solo[0], b[1] - solo[1]) < 1e-6);
  assert.equal((await ipad.read()).sync, 'Solo');
  await ipad.click('#sync-mode');
  await pc.click('#fit');
  await ipad.until(state => state.sync === 'Sync' && state.live);
});

// Where a target is on a device's screen: the live marker is aimed at it and read back.
async function onDevice(device, item) {
  game.aimAt(item);
  const { markers: [marker] } = await device.until(state => state.markers.length === 1 && state.markers[0].green
    && state.markers[0].label.startsWith(item.label) && near(state, item));
  return [parseFloat(marker.left), parseFloat(marker.top)];
}
// At the fitted view, where the test knows how the map lies on the screen.
function near(state, item) {
  const { minKm, spanKm } = game.layout;
  const side = Math.min(1180, 820);
  const x = 1180 / 2 - side / 2 + (item.xKm - minKm) / spanKm * side;
  const y = 820 / 2 - side / 2 + (minKm + spanKm - item.zKm) / spanKm * side;
  return Math.hypot(parseFloat(state.markers[0].left) - x, parseFloat(state.markers[0].top) - y) < 1;
}
const labels = state => state.aims.map(point => [point.n, point.green, point.label]);

test('several aiming points can be dragged onto targets and are green at the same time', async () => {
  await ipad.click('#fit');
  const pick = label => game.enemies.find(item => item.label === label);
  const wanted = [pick('Buk-M3 · Launcher'), pick('HQ-11 · Airfield'), pick('S-300 · Radar')];
  for (const [n, item] of wanted.entries()) {
    const to = await onDevice(ipad, item);
    const view = (await ipad.read()).markers[0];
    await ipad.click('#aim-add');
    assert.equal((await ipad.read()).aims.length, n + 1);
    // A finger covers what it points at, so a point stands a little above it.
    if (n === 1) await ipad.dragAim({ n, to: [to[0], to[1] + 48], pointerType: 'touch', steps: 12 });
    // Let go 0.2 px, or 32 m, beside the target: the point locks onto it.
    else await ipad.dragAim({ n, to: [to[0] + 0.2, to[1]], pointerType: 'mouse' });
    const now = await ipad.read();
    assert.deepEqual([now.markers[0].left, now.markers[0].top], [view.left, view.top], 'dragging a point must not move the map');
  }
  const state = await ipad.read();
  assert.deepEqual(labels(state), wanted.map((item, n) => [n, true, `${n} · ${item.label}`]));
  assert.deepEqual(state.aims.map(point => point.number), ['0', '1', '2']);

  // Sync shows them on the PC as well.
  assert.deepEqual(labels(await pc.until(other => other.aims.length === 3 && other.aims.every(point => point.green))), labels(state));

  // Away from every target a point is yellow again, and the others stay green.
  await ipad.dragAim({ n: 0, to: [200, 60], pointerType: 'mouse' });
  assert.deepEqual((await ipad.read()).aims.map(point => point.green), [false, true, true]);
});

test('aiming points can be removed one by one or all at once, and Solo keeps its own', async () => {
  await ipad.aim({ remove: 1 });
  assert.deepEqual((await ipad.read()).aims.map(point => point.n), [0, 2]);
  await pc.until(state => state.aims.length === 2);
  await ipad.click('#aim-add');
  assert.deepEqual((await ipad.read()).aims.map(point => point.n), [0, 1, 2]);
  await pc.until(state => state.aims.length === 3);

  await ipad.click('#sync-mode');
  await ipad.click('#aim-clear');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await ipad.read()).aims.length, 0);
  assert.equal((await pc.read()).aims.length, 3);
  await ipad.click('#sync-mode');
  await ipad.until(state => state.sync === 'Sync' && state.aims.length === 3);
  await pc.click('#aim-clear');
  await ipad.until(state => state.aims.length === 0);
});

test('if the game sends several aiming points, each is shown with its number', async () => {
  const { minKm, spanKm } = game.layout;
  const at = item => ({ x: (item.xKm - minKm) / spanKm, y: (minKm + spanKm - item.zKm) / spanKm });
  game.state.poi = null;
  game.state.extra = [target, { xKm: 0, zKm: 0 }].map(item => ({ type: 'point_of_interest', icon: 'point_of_interest', color: '#fa0C00', ...at(item) }));
  const state = await ipad.until(now => now.markers.length === 2);
  assert.deepEqual(state.markers.map(marker => marker.green), [true, false]);
  assert.match(state.markers[0].label, /^0 · S-300 · Radar/);
  assert.match(state.markers[1].label, /Live aiming point 1/);
  game.state.extra = [];
  game.aimAt(target, 0);
  await ipad.until(now => now.markers.length === 1 && now.markers[0].green);
});

test('two devices on different maps do not answer each other without end', async () => {
  const other = new WebSocket(url.replace('http', 'ws').replace('/viewer', '/ws'), { headers: { Cookie: cookie } });
  await new Promise(resolve => { other.onopen = resolve; });
  let answers = 0;
  const show = scale => other.send(JSON.stringify({ type: 'setView', payload: { mapKey: 'another-map', scale, tx: 0, ty: 0 } }));
  other.onmessage = event => { if (JSON.parse(event.data).payload.mapKey !== 'another-map') { answers++; show(1 + answers / 10); } };
  show(2);
  await new Promise(resolve => setTimeout(resolve, 500));
  other.close();
  assert.ok(answers <= 4, `${answers} answers`);
});

test('a hidden viewer stops asking the game, and catches up when shown', async () => {
  await pc.hide(true);
  await ipad.hide(true);
  await new Promise(resolve => setTimeout(resolve, 400));
  const before = game.counts['/map_obj.json'];
  await new Promise(resolve => setTimeout(resolve, 800));
  assert.equal(game.counts['/map_obj.json'], before);
  game.aimAt(target, 0);
  await pc.hide(false);
  await ipad.hide(false);
  await ipad.until(state => state.live && state.markers[0]?.green);
});

test('the waiting screen says what is missing, and the map comes back by itself', async () => {
  game.state.mode = 'hangar';
  assert.match((await ipad.until(state => !state.live)).waitingTitle, /Waiting for battle/);
  game.state.mode = 'battle';
  await ipad.until(state => state.live);

  const port = viewer.address().port;
  await stop(viewer);
  assert.match((await ipad.until(state => !state.live)).waitingTitle, /reach the viewer/);
  viewer = createViewer({ upstream: game.origin, secret: 'restarted' });
  await listen(viewer, port);
  assert.match((await ipad.until(state => /Pair/.test(state.waitingTitle))).waitingCopy, /scan the new QR code/);
  await stop(viewer);
  viewer = createViewer({ upstream: game.origin, secret: 's' });
  await listen(viewer, port);
  await ipad.until(state => state.live && state.markers[0]?.green);
  await game.close();
  assert.match((await ipad.until(state => !state.live)).waitingTitle, /Waiting for War Thunder/);
});

test('the Mobile panel explains how to turn on pairing', async () => {
  await pc.click('#mobile-open');
  const state = await pc.until(now => now.modalOpen && now.warning);
  assert.match(state.warning, /Start WT-Escalation/);
  assert.equal(state.allowLanHidden, true);
});
