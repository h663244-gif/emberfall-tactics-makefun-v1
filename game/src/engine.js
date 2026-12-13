// Emberfall Tactics — pure rules engine. No DOM, no canvas: the same functions drive the
// browser game and the headless rule tests, so what is tested is what is played.
import { COLS, ROWS, TERRAIN, CLASSES } from './data.js';

export const key = (x, y) => x + ',' + y;
export const inBounds = (x, y) => x >= 0 && y >= 0 && x < COLS && y < ROWS;
export const manhattan = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

// Deterministic RNG (mulberry32) so a seed always replays the same battle.
export function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return function next() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function terrainAt(level, x, y) {
  return TERRAIN[level.map[y][x]] || TERRAIN['.'];
}

let nextId = 1;
export function makeUnit(spec, side) {
  const c = CLASSES[spec.cls];
  return {
    id: nextId++,
    cls: spec.cls,
    name: spec.name,
    side, // 'player' | 'enemy'
    x: spec.at[0],
    y: spec.at[1],
    hp: c.hp,
    maxHp: c.hp,
    acted: false,
    moved: false,
  };
}

export function unitAt(units, x, y) {
  return units.find((u) => u.hp > 0 && u.x === x && u.y === y) || null;
}

// Effective [min, max] attack range, including the hill bonus for ranged classes.
export function attackRange(level, unit) {
  const c = CLASSES[unit.cls];
  const bonus = c.rng[1] > 1 ? terrainAt(level, unit.x, unit.y).range : 0;
  return [c.rng[0], c.rng[1] + bonus];
}

export function inRange(level, unit, tx, ty) {
  const [lo, hi] = attackRange(level, unit);
  const d = Math.abs(unit.x - tx) + Math.abs(unit.y - ty);
  return d >= lo && d <= hi;
}

// Dijkstra over terrain costs. Enemies block passage entirely; allies may be passed
// through but not stopped on. Returns a Map key -> {x, y, cost, prev} including the start.
export function reachable(level, units, unit) {
  const mov = CLASSES[unit.cls].mov;
  const best = new Map();
  const start = { x: unit.x, y: unit.y, cost: 0, prev: null };
  best.set(key(unit.x, unit.y), start);
  const queue = [start];
  while (queue.length) {
    queue.sort((a, b) => a.cost - b.cost);
    const cur = queue.shift();
    if (best.get(key(cur.x, cur.y)) !== cur) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      if (!inBounds(nx, ny)) continue;
      const terr = terrainAt(level, nx, ny);
      if (!terr.pass) continue;
      const occ = unitAt(units, nx, ny);
      if (occ && occ.side !== unit.side) continue; // cannot move through an opponent
      const cost = cur.cost + terr.cost;
      if (cost > mov) continue;
      const k = key(nx, ny);
      const old = best.get(k);
      if (!old || cost < old.cost) {
        const node = { x: nx, y: ny, cost, prev: cur };
        best.set(k, node);
        queue.push(node);
      }
    }
  }
  // Tiles occupied by anyone (other than the mover's own start) are not legal stops.
  for (const [k, node] of [...best]) {
    const occ = unitAt(units, node.x, node.y);
    if (occ && occ.id !== unit.id) best.delete(k);
  }
  return best;
}

export function pathTo(reach, x, y) {
  const node = reach.get(key(x, y));
  if (!node) return null;
  const path = [];
  for (let n = node; n; n = n.prev) path.unshift({ x: n.x, y: n.y });
  return path;
}

// Every tile the unit could attack from its current position (for the red overlay),
// plus healable ally tiles for the cleric (returned separately by the caller).
export function attackTiles(level, unit) {
  const tiles = [];
  const [lo, hi] = attackRange(level, unit);
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const d = Math.abs(unit.x - x) + Math.abs(unit.y - y);
      if (d >= lo && d <= hi) tiles.push({ x, y });
    }
  }
  return tiles;
}

// Combat forecast: the exact numbers the UI shows before the player commits.
export function forecast(level, attacker, defender) {
  const a = CLASSES[attacker.cls];
  const d = CLASSES[defender.cls];
  const terr = terrainAt(level, defender.x, defender.y);
  const hit = Math.max(35, Math.min(100, 92 - terr.avoid - Math.max(0, d.spd - a.spd) * 2));
  const dmg = Math.max(1, a.atk - d.def - terr.def);
  const crit = Math.max(0, 5 + (a.spd - d.spd));
  return { hit, dmg, crit, kills: dmg >= defender.hp };
}

// Resolve one strike. Returns {hit, crit, dmg}. Damage varies by -1..+1 around forecast.
export function strike(level, attacker, defender, rng) {
  const f = forecast(level, attacker, defender);
  if (rng() * 100 >= f.hit) return { hit: false, crit: false, dmg: 0 };
  const crit = rng() * 100 < f.crit;
  let dmg = f.dmg + Math.floor(rng() * 3) - 1;
  if (crit) dmg = Math.round(dmg * 1.6);
  dmg = Math.max(1, dmg);
  defender.hp = Math.max(0, defender.hp - dmg);
  return { hit: true, crit, dmg };
}

export function canCounter(level, defender, attacker) {
  return defender.hp > 0 && inRange(level, defender, attacker.x, attacker.y);
}

// Initiative order for the turn-order strip: fastest first, party wins ties.
export function turnOrder(units) {
  return units
    .filter((u) => u.hp > 0)
    .slice()
    .sort((a, b) => CLASSES[b.cls].spd - CLASSES[a.cls].spd || (a.side === b.side ? a.id - b.id : a.side === 'player' ? -1 : 1));
}

export function sideAlive(units, side) {
  return units.some((u) => u.side === side && u.hp > 0);
}

// Enemy AI: choose a destination + target for one enemy unit.
// Preference: a kill > most damage > healing is not an enemy trick > closing distance,
// with a small bonus for ending on defensive terrain and for hitting fragile targets.
export function planEnemy(level, units, enemy) {
  const reach = reachable(level, units, enemy);
  const heroes = units.filter((u) => u.side === 'player' && u.hp > 0);
  if (!heroes.length) return null;
  let best = null;
  for (const node of reach.values()) {
    const ghost = { ...enemy, x: node.x, y: node.y };
    for (const hero of heroes) {
      if (!inRange(level, ghost, hero.x, hero.y)) continue;
      const f = forecast(level, ghost, hero);
      let score = f.dmg * (f.hit / 100) * 10;
      if (f.kills) score += 500;
      score += (hero.maxHp - hero.hp) * 0.6; // finish the wounded
      score += terrainAt(level, node.x, node.y).def * 6;
      score -= node.cost * 0.5;
      // Avoid standing where a counterattack would kill us, unless we kill first.
      if (!f.kills && canCounter(level, hero, ghost)) {
        const back = forecast(level, hero, ghost);
        if (back.dmg >= enemy.hp) score -= 220;
        else score -= back.dmg * 2;
      }
      if (!best || score > best.score) best = { score, moveTo: { x: node.x, y: node.y }, targetId: hero.id };
    }
  }
  if (best) return best;
  // Nobody in reach: advance toward the nearest hero, preferring cover on ties.
  let bestMove = null;
  for (const node of reach.values()) {
    const nearest = Math.min(...heroes.map((h) => Math.abs(h.x - node.x) + Math.abs(h.y - node.y)));
    const score = -nearest * 10 + terrainAt(level, node.x, node.y).def * 4 - node.cost * 0.3;
    if (!bestMove || score > bestMove.score) bestMove = { score, moveTo: { x: node.x, y: node.y }, targetId: null };
  }
  return bestMove;
}
