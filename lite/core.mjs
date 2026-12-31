// How close the aiming point must be to a target for the marker to turn green.
// A chosen distance, not a weapon's kill radius.
export const GREEN_RADIUS_M = 10;

// Numbered aiming points placed in the viewer. The game numbers its own from 0 too.
export const MAX_AIM_POINTS = 32;

export const ERA_ORDER = [
  'rank-40-50', 'rank-39-39', 'rank-37-38',
  'rank-35-36', 'rank-34-34', 'rank-31-33', 'rank-31-36',
  'rank-28-30', 'rank-27-27', 'rank-27-30', 'rank-0-26',
];

export const MAP_CONFIGS = [
  { id: 'city', label: 'South Eastern City', minKm: -65.536, spanKm: 131.072, file: 'map_data_city.json', mirrorFile: 'map_data_city_mirror.json', imageFile: 'air_south_eastern_city_map.png' },
  { id: 'archipelago', label: 'Archipelago', minKm: -131.072, spanKm: 262.144, file: 'map_data.json', mirrorFile: 'map_data_mirror.json', imageFile: 'map_4k.png' },
  { id: 'kamchatka', label: 'Kamchatka', minKm: -65.536, spanKm: 131.072, file: 'map_data_kamchatka.json', mirrorFile: 'map_data_kamchatka_mirror.json', imageFile: 'air_kamchatka_map.png' },
  { id: 'northern_islands', label: 'Northern Islands', minKm: -131.072, spanKm: 262.144, file: 'map_data_northern_islands.json', mirrorFile: 'map_data_northern_islands_mirror.json', imageFile: 'air_northern_islands_map.png' },
];

const lower = value => String(value ?? '').toLowerCase();

function pickEraUnits(unitsByEra) {
  if (!unitsByEra) return [];
  for (const era of ERA_ORDER) {
    const units = unitsByEra[era];
    if (Array.isArray(units) && units.length > 0) return units;
  }
  return [];
}

function extractSiteNum(name) {
  const match = /(\d+)$/.exec(String(name ?? ''));
  return match ? match[1] : '';
}

function baseCategoryToKind(category, nameLower) {
  if (category === 'assembly_area') return 'Assembly Area';
  if (category === 'fuel_factory') return 'Fuel Depot';
  if (category === 'ammo_factory') return 'Ammo Depot';
  if (category === 'strongpoint') return 'Strongpoint';
  if (nameLower.includes('tactical_missile')) return 'TBM';
  return 'Base';
}

function classifySamSystem(units, siteName) {
  for (const unit of units) {
    const name = lower(unit.name);
    if (name.includes('samp_t')) return 'SAMP/T';
    if (name.includes('5p85se') || name.includes('5n63s') || name.includes('5n64s')) return 'S-300';
    if (name.includes('type_03') || name.includes('chusam')) return 'Type 03';
    if (name.includes('buk_m3')) return 'Buk-M3';
    if (name.includes('buk_m1') || name.includes('9a310m1')) return 'Buk-M1';
    if (name.includes('9a310') || name.includes('9s18')) return 'Buk';
    if (name.includes('m901') || name.includes('mpq_53')) return 'Patriot';
    if (name.includes('s_75')) return 'S-75';
    if (name.includes('m192')) return 'I-HAWK';
  }
  return lower(siteName).includes('long') ? 'LR-SAM' : 'SAM';
}

function coverShortName(unitClass) {
  const name = lower(unitClass);
  if (name.includes('pantsyr') || name.includes('pantsir')) return 'Pantsir-S1';
  if (name.includes('crotale')) return 'Crotale NG';
  if (name.includes('2s6')) return '2S6 Tungsten';
  if (name.includes('flarakrad')) return 'FlaRakRad';
  if (name.includes('hq_11')) return 'HQ-11';
  return unitClass || 'SHORAD';
}

function aewShortLabel(unitClass) {
  const name = lower(unitClass);
  if (name.includes('tps_59')) return 'TPS-59 AEW';
  if (name.includes('55j6')) return '55Zh6 Nebo AEW';
  return 'AEW Radar';
}

function roleLabel(role, system, coverLabel) {
  if (role === 'T') return `${system} · Radar`;
  if (role === 'S') return `${system} · Search radar`;
  if (role === 'L') return `${system} · Launcher`;
  if (role === 'C') return `${coverLabel || system} · SHORAD`;
  return system;
}

function sortTargets(targets) {
  return targets.sort((a, b) => {
    if (a.site !== b.site) return a.site < b.site ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function buildLayout(config, mirror, entries) {
  const layout = {
    id: config.id,
    label: config.label,
    mirror: Boolean(mirror),
    minKm: config.minKm,
    spanKm: config.spanKm,
    imageUrl: `/viewer/map-image/${config.imageFile}`,
    airfields: [],
    targets: [],
  };
  const covers = [];
  const samEntries = [];

  for (const entry of entries) {
    const nameLower = lower(entry.name);
    const classLower = lower(entry.unit_class);
    const xKm = Number(entry.world_pos?.[0] ?? 0) / 1000;
    const zKm = Number(entry.world_pos?.[2] ?? 0) / 1000;

    if (nameLower.includes('sam_cover_foundation') || nameLower.includes('spaa_cover_foundation')) {
      const units = pickEraUnits(entry.units_by_era);
      covers.push({
        name: entry.name,
        team: entry.team,
        xKm,
        zKm,
        cls: units[0]?.name || entry.unit_class || '',
        used: false,
      });
      continue;
    }

    if (classLower.includes('dyn_sam_site') || classLower.includes('long_sam_site') || classLower.includes('short_sam_site') ||
        nameLower.includes('short_sam_site') || nameLower.includes('long_sam_site')) {
      samEntries.push(entry);
      continue;
    }

    if (entry.category === 'airfield') {
      layout.airfields.push({ name: entry.name, team: entry.team, xKm, zKm });
      pickEraUnits(entry.units_by_era).forEach((unit, index) => {
        if (lower(unit.name) !== 'cn_hq_11') return;
        layout.targets.push({
          id: `${entry.name}:C:${unit.number ?? index}`,
          site: entry.name,
          team: entry.team,
          role: 'C',
          kind: 'shorad',
          system: 'HQ-11',
          label: 'HQ-11 · Airfield',
          airfield: true,
          xKm: Number(unit.world_pos?.[0] ?? 0) / 1000,
          zKm: Number(unit.world_pos?.[2] ?? 0) / 1000,
        });
      });
      continue;
    }

    if (classLower.includes('aew_radar') || (nameLower.includes('longrange_radar') && !nameLower.includes('place'))) {
      const label = aewShortLabel(entry.unit_class);
      layout.targets.push({
        id: entry.name,
        site: entry.name,
        team: entry.team,
        role: 'AEW',
        kind: 'radar',
        system: label,
        label,
        xKm,
        zKm,
      });
      continue;
    }

    if (entry.category === 'assembly_area' || entry.category === 'fuel_factory' ||
        entry.category === 'ammo_factory' || entry.category === 'strongpoint' ||
        nameLower.includes('tactical_missile')) {
      const kindLabel = baseCategoryToKind(entry.category, nameLower);
      const num = extractSiteNum(entry.name);
      layout.targets.push({
        id: entry.name,
        site: entry.name,
        team: entry.team,
        role: 'B',
        kind: 'base',
        system: kindLabel,
        label: num ? `${kindLabel} #${num}` : kindLabel,
        xKm,
        zKm,
      });
    }
  }

  for (const entry of samEntries) {
    const xKm = Number(entry.world_pos?.[0] ?? 0) / 1000;
    const zKm = Number(entry.world_pos?.[2] ?? 0) / 1000;
    const eraUnits = pickEraUnits(entry.units_by_era);
    const system = classifySamSystem(eraUnits, entry.name);

    for (let index = 0; index < eraUnits.length; index++) {
      const unit = eraUnits[index];
      const roleName = lower(unit.role);
      const role = roleName === 'launcher' ? 'L' : roleName === 'tracker_radar' ? 'T' : roleName === 'detector_radar' ? 'S' : '';
      if (!role) continue;
      layout.targets.push({
        id: `${entry.name}:${role}:${unit.number ?? index}`,
        site: entry.name,
        team: entry.team,
        role,
        kind: role === 'L' ? 'launcher' : 'radar',
        system,
        label: roleLabel(role, system),
        xKm: Number(unit.world_pos?.[0] ?? 0) / 1000,
        zKm: Number(unit.world_pos?.[2] ?? 0) / 1000,
      });
    }

    for (const cover of covers) {
      if (cover.used || cover.team !== entry.team) continue;
      if (Math.hypot(cover.xKm - xKm, cover.zKm - zKm) > 1.2) continue;
      cover.used = true;
      const coverLabel = coverShortName(cover.cls);
      layout.targets.push({
        id: `${entry.name}:C:${cover.name}`,
        site: entry.name,
        team: entry.team,
        role: 'C',
        kind: 'shorad',
        system,
        label: roleLabel('C', system, coverLabel),
        xKm: cover.xKm,
        zKm: cover.zKm,
      });
    }
  }

  layout.targets = sortTargets(layout.targets);
  layout.airfields.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return layout;
}

export function boundsFromMapInfo(info) {
  if (!info || info.valid === false) return null;
  const min = info.map_min;
  const max = info.map_max;
  if (!Array.isArray(min) || !Array.isArray(max) || min.length < 2 || max.length < 2) return null;
  const minXKm = Number(min[0]) / 1000;
  const minZKm = Number(min[1]) / 1000;
  const maxXKm = Number(max[0]) / 1000;
  const maxZKm = Number(max[1]) / 1000;
  if (![minXKm, minZKm, maxXKm, maxZKm].every(Number.isFinite) || maxXKm <= minXKm || maxZKm <= minZKm) return null;
  return {
    minXKm,
    maxXKm,
    minZKm,
    maxZKm,
    spanXKm: maxXKm - minXKm,
    spanZKm: maxZKm - minZKm,
  };
}

export function boundsFromLayout(layout) {
  const maxKm = layout.minKm + layout.spanKm;
  return {
    minXKm: layout.minKm,
    maxXKm: maxKm,
    minZKm: layout.minKm,
    maxZKm: maxKm,
    spanXKm: layout.spanKm,
    spanZKm: layout.spanKm,
  };
}

export function pointToWorld(bounds, x, y) {
  return {
    xKm: bounds.minXKm + x * bounds.spanXKm,
    zKm: bounds.maxZKm - y * bounds.spanZKm,
  };
}

export function worldToNormalized(bounds, xKm, zKm) {
  return {
    x: (xKm - bounds.minXKm) / bounds.spanXKm,
    y: (bounds.maxZKm - zKm) / bounds.spanZKm,
  };
}

export function objectPosition(obj) {
  let x = Number(obj.x);
  let y = Number(obj.y);
  const hasSegment = obj.sx !== undefined || obj.sy !== undefined || obj.ex !== undefined || obj.ey !== undefined;
  if ((!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0 && hasSegment)) && hasSegment) {
    const sx = Number(obj.sx);
    const sy = Number(obj.sy);
    const ex = Number(obj.ex);
    const ey = Number(obj.ey);
    if ([sx, sy, ex, ey].every(Number.isFinite) && !(sx === 0 && sy === 0 && ex === 0 && ey === 0)) {
      x = (sx + ex) / 2;
      y = (sy + ey) / 2;
    }
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function parseHexRgb(color) {
  const hex = String(color ?? '').trim().replace(/^#/, '');
  if (hex.length === 3) {
    const r = parseInt(hex[0] + hex[0], 16);
    const g = parseInt(hex[1] + hex[1], 16);
    const b = parseInt(hex[2] + hex[2], 16);
    return [r, g, b].every(Number.isFinite) ? [r, g, b] : null;
  }
  if (hex.length >= 6) {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return [r, g, b].every(Number.isFinite) ? [r, g, b] : null;
  }
  return null;
}

export function classifyLiveSide(color, icon) {
  if (lower(icon).trim() === 'player') return 'player';
  const rgb = parseHexRgb(color);
  if (rgb) {
    const [r, g, b] = rgb;
    if (b > 150 && b > r + 40) return 'friendly';
    if (g > 150 && g > r + 35 && g > b + 35) return 'squad';
    if (r > 150 && r > b + 40) return 'enemy';
    if (r > g && r > b) return 'enemy';
  }
  return 'friendly';
}

export function classifyLiveCategory(type, icon) {
  const t = lower(type).trim();
  const ic = lower(icon).trim();
  if (ic === 'player') return 'player';
  if (t === 'point_of_interest' || ic === 'point_of_interest') return 'spi';
  if (t === 'airfield') return 'airfield';
  if (t === 'bombing_point' || t === 'defending_point' || t === 'capture_zone') return 'stronghold';
  if (t === 'aircraft') {
    if (ic.includes('bomb')) return 'air_bomber';
    if (ic.includes('assault') || ic.includes('attack') || ic.includes('strike')) return 'air_attacker';
    if (ic.includes('heli')) return 'air_heli';
    return 'air_fighter';
  }
  if (ic.includes('carrier') || ic.includes('aircraftcarrier')) return 'ship_carrier';
  if (['destroyer', 'cruiser', 'frigate', 'battleship', 'corvette', 'gunboat', 'torpedo', 'boat', 'vessel', 'ship'].some(token => ic.includes(token))) return 'ship_warship';
  if (ic.includes('radar') || ic.includes('ewr') || ic.includes('aew')) return 'radar';
  if (['sam', 'spaa', 'airdef', 'aaa', 'flak', 'pantsir', 'crotale'].some(token => ic.includes(token))) return 'aa';
  if (ic.includes('fuelstorage') || ic.includes('fuel')) return 'warehouse_fuel';
  if (['ammostorage', 'ammo', 'warehouse', 'depot', 'supply'].some(token => ic.includes(token))) return 'warehouse_ammo';
  if (['tankstorage', 'hangar', 'motorpool'].some(token => ic.includes(token))) return 'warehouse_tank';
  if (['stronghold', 'strongpoint', 'bunker', 'pillbox', 'fortif', 'base', 'command'].some(token => ic.includes(token)) || ic === 'hq') return 'stronghold';
  if (['mlrs', 'artillery', 'howitzer', 'spg', 'rocket'].some(token => ic.includes(token))) return 'artillery';
  if (['wheeled', 'truck', 'car', 'convoy', 'apc'].some(token => ic.includes(token))) return 'wheeled';
  if (['tank', 'ifv', 'mbt', 'tracked', 'armored'].some(token => ic.includes(token))) return 'armor';
  return 'other';
}

export function isPointOfInterest(obj) {
  const type = lower(obj?.type).trim();
  const icon = lower(obj?.icon).trim();
  return type === 'point_of_interest' || icon === 'point_of_interest';
}

export function inferTeamFromCraft(craft) {
  const name = lower(craft).trim();
  if (!name) return 0;
  for (const token of ['_china', '_cn', '_plaa', '_ussr', '_ru', 'f_16a_block_20_mlu', 'mirage_2000_5ei']) {
    if (name.includes(token)) return 1;
  }
  for (const token of ['_germany', '_ger', '_usa', '_uk', '_britain', '_france', '_italy', '_japan', '_sweden', '_israel', '_hungary', '_finland', '_poland', '_belgium', '_netherlands', '_norway', '_canada', '_australia', '_spain', '_switzerland', '_south_africa', 'mig_29g', 'mig_29_9_12_g', 'su_30mkm', 'su_22um3k']) {
    if (name.includes(token)) return 2;
  }
  for (const prefix of ['f_', 'f-', 'fa_', 'fa-', 'ef_2000', 'ef-2000', 'eurofighter', 'typhoon', 'rafale', 'mirage', 'saab_', 'jas39', 'jas_39', 'gripen', 'tornado', 'harrier', 'av_8', 'av-8', 'a_10', 'a-10', 'a_7', 'a-7', 'a_6', 'a-6', 'a_4', 'a-4', 'kfir', 'ah_', 'ah-', 'tiger_', 'lynx', 'rooivalk', 'a129', 'mangusta', 'mh_60', 'f14', 'f15', 'f16', 'f18', 'f20', 'f22', 'f35', 'b_52', 'b_1', 'b_2']) {
    if (name.startsWith(prefix)) return 2;
  }
  for (const prefix of ['su_', 'su-', 'mig_', 'mig-', 'j_', 'j-', 'jh_', 'jh-', 'jf_', 'jf-', 'q_5', 'q-5', 'yak_', 'yak-', 'ka_', 'ka-', 'mi_', 'mi-', 'z_10', 'z-10', 'z_19', 'z-19', 'z_9', 'tu_', 'il_']) {
    if (name.startsWith(prefix)) return 1;
  }
  return 0;
}

function anchorPosition(layout, target) {
  return worldToNormalized(boundsFromLayout(layout), target.xKm, target.zKm);
}

function isDummyAnchor(pos) {
  return (pos.x === 0 && pos.y === 0) || (Math.abs(pos.x - 0.5) < 0.001 && Math.abs(pos.y - 0.5) < 0.001);
}

export function matchLayout({ bounds, objects, layouts, playerTeamHint = 0 }) {
  if (!Array.isArray(layouts) || layouts.length === 0 || !Array.isArray(objects) || objects.length === 0) return null;
  const candidates = bounds
    ? layouts.filter(layout =>
        Math.abs(layout.spanKm - bounds.spanXKm) <= 1.5 &&
        Math.abs(layout.spanKm - bounds.spanZKm) <= 1.5 &&
        Math.abs(layout.minKm - bounds.minXKm) <= 1.5 &&
        Math.abs(layout.minKm - bounds.minZKm) <= 1.5)
    : layouts;
  if (candidates.length === 0) return null;

  const airAnchors = [];
  const secondaryAnchors = [];
  for (const obj of objects) {
    if (isPointOfInterest(obj)) continue;
    const pos = objectPosition(obj);
    if (!pos || isDummyAnchor(pos)) continue;
    const category = classifyLiveCategory(obj.type, obj.icon);
    const side = classifyLiveSide(obj.color, obj.icon);
    if (obj.type === 'airfield' || category === 'airfield') {
      airAnchors.push({ x: pos.x, y: pos.y, side });
    } else if (['aa', 'radar', 'ship_warship', 'ship_carrier', 'stronghold', 'warehouse_fuel', 'warehouse_ammo', 'warehouse_tank'].includes(category)) {
      if (secondaryAnchors.length < 60) secondaryAnchors.push({ x: pos.x, y: pos.y, side });
    }
  }
  if (airAnchors.length === 0 && secondaryAnchors.length === 0) return null;

  let bestScore = -1;
  let bestPosHits = 0;
  let bestSecHits = 0;
  let best = null;

  for (const layout of candidates) {
    const tol = 3.0 / layout.spanKm;
    const afNorm = layout.airfields.map(af => anchorPosition(layout, af));
    // Airfields already count above, so what stands on them must not count twice.
    const siteTargets = layout.targets.filter(target => !target.airfield);
    const targetNorm = siteTargets.map(target => anchorPosition(layout, target));
    for (const myTeam of [2, 1]) {
      let posHits = 0;
      let colorHits = 0;
      for (const anchor of airAnchors) {
        for (let index = 0; index < layout.airfields.length; index++) {
          const af = layout.airfields[index];
          const norm = afNorm[index];
          if (Math.hypot(norm.x - anchor.x, norm.y - anchor.y) <= tol) {
            posHits++;
            const friendly = anchor.side === 'friendly' || anchor.side === 'squad' || anchor.side === 'player';
            if ((af.team === myTeam) === friendly) colorHits++;
            break;
          }
        }
      }
      let secHits = 0;
      let secColorHits = 0;
      for (const anchor of secondaryAnchors) {
        let hit = false;
        let sideOk = false;
        for (let index = 0; index < siteTargets.length; index++) {
          const target = siteTargets[index];
          const norm = targetNorm[index];
          if (Math.hypot(norm.x - anchor.x, norm.y - anchor.y) <= tol) {
            hit = true;
            const friendly = anchor.side === 'friendly' || anchor.side === 'squad' || anchor.side === 'player';
            sideOk = (target.team === myTeam && friendly) || (target.team !== myTeam && anchor.side === 'enemy');
            break;
          }
        }
        if (hit) {
          secHits++;
          if (sideOk) secColorHits++;
        }
      }
      let score = posHits * 10 + colorHits * 4 + secHits + secColorHits;
      if (playerTeamHint === 1 || playerTeamHint === 2) {
        if (myTeam === playerTeamHint) score += 20;
      } else if (myTeam === 2) {
        score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestPosHits = posHits;
        bestSecHits = secHits;
        best = { layout, myTeam };
      }
    }
  }

  if (!best) return null;
  if (bounds) {
    if (bestPosHits >= 2 || (bestPosHits >= 1 && bestSecHits >= 3)) return best;
  } else if (bestPosHits >= 3 || (bestPosHits >= 2 && bestSecHits >= 3)) {
    return best;
  }
  return null;
}

export function distanceMeters(a, b) {
  return Math.hypot((a.xKm - b.xKm) * 1000, (a.zKm - b.zKm) * 1000);
}

export function findBlastHit(point, targets, radiusM = GREEN_RADIUS_M) {
  let best = null;
  let bestDistance = radiusM;
  for (const target of targets) {
    const distance = distanceMeters(point, target);
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = target;
    }
  }
  return best ? { target: best, distM: bestDistance } : null;
}

// The target that an aiming point locks onto while it is dragged: the nearest
// one in reach. When targets are crowded together on screen, one that no other
// point holds yet comes first, so several points can share a site.
export function findSnapTarget(point, targets, reachM, takenIds = new Set()) {
  const free = findBlastHit(point, targets.filter(target => !takenIds.has(target.id)), reachM);
  return (free ?? findBlastHit(point, targets, reachM))?.target ?? null;
}

export function nextAimNumber(points) {
  const used = new Set(points.map(point => point.n));
  for (let n = 0; n < MAX_AIM_POINTS; n++) if (!used.has(n)) return n;
  return -1;
}

// Keeps only well-formed points. Seven decimals are 3 cm or less on every map.
export function cleanAimPoints(raw) {
  if (!Array.isArray(raw)) return null;
  const points = new Map();
  for (const item of raw.slice(0, MAX_AIM_POINTS)) {
    const { n, x, y } = item ?? {};
    if (!Number.isInteger(n) || n < 0 || n >= MAX_AIM_POINTS || points.has(n)) continue;
    if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) continue;
    points.set(n, { n, x: Math.round(x * 1e7) / 1e7, y: Math.round(y * 1e7) / 1e7 });
  }
  return [...points.values()].sort((a, b) => a.n - b.n);
}
