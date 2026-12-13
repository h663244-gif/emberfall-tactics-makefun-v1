// Emberfall Tactics — canvas renderer, input and battle flow.
// A complete original turn-based tactics game: three chapters, four heroes, terrain that
// matters (forest cover, hill range, a river only the bridge crosses), counterattacks,
// an area fireball, healing, an enemy AI that hunts the wounded, and a turn-order strip.
// Fully offline: every pixel is drawn here, every sound is synthesized in audio.js.
import { COLS, ROWS, TERRAIN, CLASSES, PARTY, LEVELS } from './data.js';
import {
  key, inBounds, makeRng, terrainAt, makeUnit, unitAt, attackRange, inRange,
  reachable, pathTo, attackTiles, forecast, strike, canCounter, turnOrder,
  sideAlive, planEnemy,
} from './engine.js';
import { sfx, setMuted, isMuted } from './audio.js';

const W = 1280;
const H = 720;
const TILE = 74;
const BX = 36;
const BY = 92;
const PANEL_X = 796;
const PANEL_W = 448;

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');
const SEED = Number(params.get('seed') || 7);

// ---------------------------------------------------------------- state
let rng = makeRng(SEED);
let levelIndex = 0;
let level = LEVELS[0];
let units = [];
let round = 1;
let phase = 'title'; // title | player | enemy | won | lost
let selectedId = null;
let reach = null; // Map from reachable() for the selected unit
let mode = 'move'; // move | attack (after moving, choosing a target or Wait)
let hover = null; // {x, y} tile under the pointer / keyboard cursor
let cursor = { x: 1, y: 3 };
let log = [];
let buttons = [];
let floaters = []; // damage numbers {x, y, text, color, t0}
let flashes = new Map(); // unitId -> t0 of hit flash
let projectiles = [];
let moveAnim = null; // {unit, path, t0, dur}
let busy = false; // animation / enemy phase lock
let campaignDone = false;

const now = () => (SHOT ? 4000 : performance.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, SHOT ? 0 : ms));
const selected = () => units.find((u) => u.id === selectedId && u.hp > 0) || null;
const tileCenter = (x, y) => ({ x: BX + x * TILE + TILE / 2, y: BY + y * TILE + TILE / 2 });

function say(text) {
  log.unshift(text);
  log = log.slice(0, 3);
  statusEl.textContent = text;
}

function startLevel(index) {
  levelIndex = index;
  level = LEVELS[index];
  rng = makeRng(SEED + index * 131);
  units = [
    ...PARTY.map((p, i) => makeUnit({ cls: p.cls, name: p.name, at: level.party[i] }, 'player')),
    ...level.foes.map((f) => makeUnit(f, 'enemy')),
  ];
  round = 1;
  phase = 'player';
  selectedId = null;
  reach = null;
  mode = 'move';
  floaters = [];
  projectiles = [];
  moveAnim = null;
  busy = false;
  cursor = { x: level.party[0][0], y: level.party[0][1] };
  say(level.intro);
}

function selectUnit(unit) {
  selectedId = unit.id;
  mode = 'move';
  reach = reachable(level, units, unit);
  cursor = { x: unit.x, y: unit.y };
  sfx.select();
}

function deselect() {
  selectedId = null;
  reach = null;
  mode = 'move';
}

function finishUnit(unit) {
  unit.acted = true;
  deselect();
  checkEnd();
  if (phase === 'player' && units.filter((u) => u.side === 'player' && u.hp > 0).every((u) => u.acted)) {
    say('Every hero has acted. Press End Turn (E).');
  }
}

function checkEnd() {
  if (phase !== 'player' && phase !== 'enemy') return false;
  if (!sideAlive(units, 'enemy')) {
    phase = 'won';
    campaignDone = levelIndex === LEVELS.length - 1;
    sfx.victory();
    say(campaignDone ? 'Emberfall is free. The campaign is won!' : 'Victory! The chapter is yours.');
    return true;
  }
  if (!sideAlive(units, 'player')) {
    phase = 'lost';
    sfx.defeat();
    say('The party has fallen. Retry the chapter.');
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- combat
function addFloater(unit, text, color) {
  const c = tileCenter(unit.x, unit.y);
  floaters.push({ x: c.x, y: c.y - 34, text, color, t0: now() });
}

async function animateMove(unit, path) {
  if (!path || path.length < 2) return;
  moveAnim = { unit, path, t0: performance.now(), dur: 150 * (path.length - 1) };
  sfx.move();
  await sleep(moveAnim.dur + 30);
  unit.x = path[path.length - 1].x;
  unit.y = path[path.length - 1].y;
  moveAnim = null;
}

async function animateShot(from, to, kind) {
  const a = tileCenter(from.x, from.y);
  const b = tileCenter(to.x, to.y);
  projectiles.push({ x0: a.x, y0: a.y - 18, x1: b.x, y1: b.y - 14, t0: performance.now(), dur: 300, kind });
  await sleep(320);
  projectiles = [];
}

function applyStrike(attacker, defender) {
  const res = strike(level, attacker, defender, rng);
  flashes.set(defender.id, now());
  if (!res.hit) {
    addFloater(defender, 'MISS', '#e8e2d4');
    sfx.miss();
    say(`${attacker.name} misses ${defender.name}.`);
  } else {
    addFloater(defender, (res.crit ? 'CRIT ' : '') + '-' + res.dmg, res.crit ? '#ffd34e' : '#ff7a5c');
    sfx.hurt();
    say(`${attacker.name} hits ${defender.name} for ${res.dmg}${res.crit ? ' (critical!)' : ''}.`);
    if (defender.hp <= 0) {
      addFloater(defender, 'FALLEN', '#ffffff');
      sfx.death();
      say(`${defender.name} has fallen.`);
    }
  }
  return res;
}

async function doAttack(attacker, defender) {
  busy = true;
  const cls = CLASSES[attacker.cls];
  if (cls.aoe) {
    sfx.fireball();
    await animateShot(attacker, defender, 'fire');
    // Fireball: every enemy in the 3x3 around the target tile burns.
    const victims = units.filter(
      (u) => u.side !== attacker.side && u.hp > 0 && Math.abs(u.x - defender.x) <= 1 && Math.abs(u.y - defender.y) <= 1,
    );
    for (const v of victims) applyStrike(attacker, v);
    flashes.set(defender.id, now());
  } else if (cls.rng[1] > 1) {
    sfx.bow();
    await animateShot(attacker, defender, attacker.cls === 'shaman' ? 'hex' : 'arrow');
    applyStrike(attacker, defender);
  } else {
    sfx.sword();
    await sleep(160);
    applyStrike(attacker, defender);
  }
  await sleep(340);
  // Counterattack if the defender survived and the attacker is in their range.
  if (defender.hp > 0 && canCounter(level, defender, attacker) && !cls.aoe) {
    const dcls = CLASSES[defender.cls];
    if (dcls.rng[1] > 1) { sfx.bow(); await animateShot(defender, attacker, 'arrow'); }
    else { sfx.sword(); await sleep(160); }
    say(`${defender.name} counterattacks!`);
    applyStrike(defender, attacker);
    await sleep(340);
  }
  busy = false;
}

async function doHeal(cleric, ally) {
  busy = true;
  sfx.heal();
  const amount = Math.min(CLASSES.cleric.heal, ally.maxHp - ally.hp);
  ally.hp += amount;
  addFloater(ally, '+' + amount, '#8fe388');
  flashes.set(ally.id, now());
  say(`${cleric.name} mends ${ally.name} for ${amount}.`);
  await sleep(420);
  busy = false;
}

// ---------------------------------------------------------------- enemy phase
async function enemyPhase() {
  phase = 'enemy';
  deselect();
  sfx.turn();
  say('Enemy turn — hold the line!');
  await sleep(650);
  const order = turnOrder(units).filter((u) => u.side === 'enemy');
  for (const enemy of order) {
    if (enemy.hp <= 0 || phase !== 'enemy') continue;
    const plan = planEnemy(level, units, enemy);
    if (!plan) break;
    if (plan.moveTo.x !== enemy.x || plan.moveTo.y !== enemy.y) {
      const path = pathTo(reachable(level, units, enemy), plan.moveTo.x, plan.moveTo.y);
      await animateMove(enemy, path);
    }
    enemy.acted = true;
    if (plan.targetId) {
      const target = units.find((u) => u.id === plan.targetId);
      if (target && target.hp > 0 && inRange(level, enemy, target.x, target.y)) {
        await doAttack(enemy, target);
      }
    }
    if (checkEnd()) return;
    await sleep(240);
  }
  if (checkEnd()) return;
  round += 1;
  for (const u of units) { u.acted = false; u.moved = false; }
  phase = 'player';
  sfx.turn();
  say(`Round ${round}. Your move, commander.`);
}

function endTurn() {
  if (phase !== 'player' || busy) return;
  enemyPhase();
}

// ---------------------------------------------------------------- input
function healTargets(unit) {
  const c = CLASSES[unit.cls];
  if (!c.heal) return [];
  return units.filter((u) => u.side === unit.side && u.hp > 0 && u.hp < u.maxHp && u.id !== unit.id &&
    Math.abs(u.x - unit.x) + Math.abs(u.y - unit.y) >= c.healRng[0] &&
    Math.abs(u.x - unit.x) + Math.abs(u.y - unit.y) <= c.healRng[1]);
}

async function clickTile(x, y) {
  if (busy || phase !== 'player' || !inBounds(x, y)) return;
  cursor = { x, y };
  const clicked = unitAt(units, x, y);
  const sel = selected();

  if (sel && !sel.acted) {
    // Attack an enemy in range (works before or after moving).
    if (clicked && clicked.side === 'enemy' && inRange(level, sel, x, y)) {
      await doAttack(sel, clicked);
      finishUnit(sel);
      return;
    }
    // Cleric mends an ally.
    if (clicked && clicked.side === 'player' && healTargets(sel).some((u) => u.id === clicked.id)) {
      await doHeal(sel, clicked);
      finishUnit(sel);
      return;
    }
    // Mage fireballs any tile in range that is not a plain move destination.
    if (CLASSES[sel.cls].aoe && inRange(level, sel, x, y) && !(mode === 'move' && reach && reach.has(key(x, y)) && !clicked)) {
      await doAttack(sel, { x, y, name: 'the ground', side: 'enemy', hp: 1, id: -1 });
      finishUnit(sel);
      return;
    }
    // Move along the blue tiles.
    if (mode === 'move' && reach && reach.has(key(x, y)) && (x !== sel.x || y !== sel.y)) {
      busy = true;
      const path = pathTo(reach, x, y);
      await animateMove(sel, path);
      sel.moved = true;
      busy = false;
      reach = null;
      mode = 'attack';
      const canAct =
        units.some((u) => u.side === 'enemy' && u.hp > 0 && inRange(level, sel, u.x, u.y)) ||
        healTargets(sel).length > 0;
      if (!canAct) {
        say(`${sel.name} advances and waits.`);
        finishUnit(sel);
      } else {
        say(`${sel.name}: choose a target, or Wait.`);
      }
      return;
    }
    if (clicked && clicked.id === sel.id) {
      if (mode === 'attack') { finishUnit(sel); return; }
      deselect();
      return;
    }
  }
  if (clicked && clicked.side === 'player' && !clicked.acted) {
    selectUnit(clicked);
  } else if (clicked && clicked.side === 'player' && clicked.acted) {
    say(`${clicked.name} has already acted this round.`);
  }
}

function pointerTile(event) {
  const rect = canvas.getBoundingClientRect();
  const px = ((event.clientX - rect.left) / rect.width) * W;
  const py = ((event.clientY - rect.top) / rect.height) * H;
  return { px, py, x: Math.floor((px - BX) / TILE), y: Math.floor((py - BY) / TILE) };
}

canvas.addEventListener('pointermove', (event) => {
  const p = pointerTile(event);
  hover = inBounds(p.x, p.y) ? { x: p.x, y: p.y } : null;
  if (hover) cursor = hover;
});
canvas.addEventListener('pointerdown', (event) => {
  const p = pointerTile(event);
  for (let i = buttons.length - 1; i >= 0; i--) {
    const b = buttons[i];
    if (p.px >= b.x && p.px <= b.x + b.w && p.py >= b.y && p.py <= b.y + b.h) {
      b.action();
      return;
    }
  }
  clickTile(p.x, p.y);
});

window.addEventListener('keydown', (event) => {
  const k = event.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) event.preventDefault();
  if (phase === 'title') {
    if (k === 'enter' || k === ' ') startLevel(levelIndex);
    return;
  }
  if (k === 'arrowup' || k === 'w') cursor.y = Math.max(0, cursor.y - 1);
  else if (k === 'arrowdown' || k === 's') cursor.y = Math.min(ROWS - 1, cursor.y + 1);
  else if (k === 'arrowleft' || k === 'a') cursor.x = Math.max(0, cursor.x - 1);
  else if (k === 'arrowright' || k === 'd') cursor.x = Math.min(COLS - 1, cursor.x + 1);
  else if (k === 'enter' || k === ' ') { clickTile(cursor.x, cursor.y); return; }
  else if (k === 'escape') { deselect(); return; }
  else if (k === 'e') { endTurn(); return; }
  else if (k === 'm') { setMuted(!isMuted()); say(isMuted() ? 'Sound off.' : 'Sound on.'); return; }
  else if (k === 'r') { startLevel(levelIndex); return; }
  else if (k === 'tab') {
    event.preventDefault();
    const ready = units.filter((u) => u.side === 'player' && u.hp > 0 && !u.acted);
    if (ready.length) selectUnit(ready[0]);
    return;
  } else if (['1', '2', '3', '4'].includes(k)) {
    const hero = units.filter((u) => u.side === 'player')[Number(k) - 1];
    if (hero && hero.hp > 0 && !hero.acted) selectUnit(hero);
    return;
  } else return;
  hover = { ...cursor };
});

// ---------------------------------------------------------------- drawing helpers
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function text(str, x, y, size, color, align = 'left', weight = '600', font = 'Georgia, "Times New Roman", serif') {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px ${font}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}

function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function drawTerrain(x, y, t) {
  const px = BX + x * TILE;
  const py = BY + y * TILE;
  const kind = level.map[y][x];
  const checker = (x + y) % 2 === 0;
  let base = checker ? '#7d9a4e' : '#74924a';
  if (kind === 'F') base = checker ? '#5d7f3e' : '#55763a';
  if (kind === 'H') base = checker ? '#a08b57' : '#97824f';
  if (kind === 'W') base = checker ? '#3e6f8e' : '#38667f';
  if (kind === 'R' || kind === 'B') base = checker ? '#c2a878' : '#b89e6e';
  if (kind === 'S') base = checker ? '#8d8578' : '#837b6e';
  ctx.fillStyle = base;
  ctx.fillRect(px, py, TILE, TILE);
  // Parchment grain: deterministic speckles so the board never looks flat.
  ctx.fillStyle = 'rgba(255,244,214,0.10)';
  for (let i = 0; i < 5; i++) {
    const gx = px + 6 + hash(x * 7 + i, y * 3) * (TILE - 12);
    const gy = py + 6 + hash(x * 3, y * 7 + i) * (TILE - 12);
    ctx.fillRect(gx, gy, 3, 2);
  }
  ctx.strokeStyle = 'rgba(46,32,18,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(px + 0.5, py + 0.5, TILE - 1, TILE - 1);

  const cx = px + TILE / 2;
  const cy = py + TILE / 2;
  if (kind === 'F') {
    for (const [ox, oy, s] of [[-16, 6, 1], [14, 10, 0.85], [0, -12, 1.1]]) {
      ctx.fillStyle = '#4a3421';
      ctx.fillRect(cx + ox - 2.5 * s, cy + oy + 8 * s, 5 * s, 10 * s);
      for (const [r, dy, col] of [[17, 2, '#2f5d33'], [13, -8, '#38703d'], [9, -17, '#47854a']]) {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(cx + ox, cy + oy + dy * s, r * s, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(255,230,160,0.25)';
      ctx.beginPath();
      ctx.arc(cx + ox - 5 * s, cy + oy - 14 * s, 4 * s, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'H') {
    ctx.fillStyle = '#b39d63';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 12, 30, 17, 0, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = '#c4ad72';
    ctx.beginPath();
    ctx.ellipse(cx - 4, cy + 8, 21, 12, 0, Math.PI, 0);
    ctx.fill();
    ctx.strokeStyle = 'rgba(90,70,35,0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - 14, cy + 2);
    ctx.lineTo(cx - 4, cy - 8);
    ctx.lineTo(cx + 5, cy + 1);
    ctx.stroke();
    text('▲', cx + 22, cy - 20, 13, 'rgba(255,240,200,0.85)', 'center');
  } else if (kind === 'W') {
    ctx.strokeStyle = 'rgba(210,238,250,0.65)';
    ctx.lineWidth = 2.4;
    for (let i = 0; i < 3; i++) {
      const wy = py + 18 + i * 19;
      const phaseOff = Math.sin(t / 700 + x + i * 1.7) * 4;
      ctx.beginPath();
      for (let s = 0; s <= 4; s++) {
        const wx = px + 8 + s * 14 + phaseOff;
        const yy = wy + Math.sin(s * 1.6 + t / 500) * 2.4;
        if (s === 0) ctx.moveTo(wx, yy); else ctx.lineTo(wx, yy);
      }
      ctx.stroke();
    }
  } else if (kind === 'R') {
    ctx.fillStyle = 'rgba(120,92,52,0.35)';
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.ellipse(px + 12 + hash(x + i, y) * 50, py + 12 + hash(x, y + i) * 50, 6, 4, hash(i, x), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'B') {
    ctx.fillStyle = '#8a6238';
    ctx.fillRect(px, py + 8, TILE, TILE - 16);
    ctx.fillStyle = '#a1764a';
    for (let i = 0; i < 5; i++) ctx.fillRect(px + 3 + i * 15, py + 11, 11, TILE - 22);
    ctx.strokeStyle = '#5e3f22';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(px, py + 10); ctx.lineTo(px + TILE, py + 10);
    ctx.moveTo(px, py + TILE - 10); ctx.lineTo(px + TILE, py + TILE - 10);
    ctx.stroke();
  } else if (kind === 'S') {
    ctx.strokeStyle = 'rgba(50,44,36,0.5)';
    ctx.lineWidth = 2;
    ctx.strokeRect(px + 7, py + 7, TILE - 14, TILE - 14);
    ctx.beginPath();
    ctx.moveTo(px + TILE / 2, py + 7); ctx.lineTo(px + TILE / 2, py + TILE - 7);
    ctx.stroke();
  }
}

// One hero or monster, drawn as a little painted figure. scale ~1 on the board.
function drawFigure(u, cx, cy, scale, t) {
  const c = CLASSES[u.cls];
  const s = scale * (u.cls === 'brute' ? 1.18 : 1);
  const bob = SHOT ? 0 : Math.sin(t / 480 + u.id * 1.7) * 1.6;
  ctx.save();
  ctx.translate(cx, cy + bob);
  ctx.scale(s, s);
  // Shadow + team ring.
  ctx.fillStyle = 'rgba(30,20,10,0.35)';
  ctx.beginPath(); ctx.ellipse(0, 26, 21, 7, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = u.side === 'player' ? '#57a8ff' : '#ff5c47';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.ellipse(0, 25, 22, 8, 0, 0, Math.PI * 2); ctx.stroke();

  if (u.cls === 'wolf') {
    ctx.fillStyle = c.cloak;
    ctx.beginPath(); ctx.ellipse(-2, 8, 24, 13, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(20, -2, 12, 10, 0, 0, Math.PI * 2); ctx.fill(); // head
    ctx.fillStyle = c.trim;
    ctx.beginPath(); ctx.ellipse(29, 2, 7, 5, 0, 0, Math.PI * 2); ctx.fill(); // muzzle
    ctx.fillStyle = c.cloak;
    for (const ex of [13, 23]) { // ears
      ctx.beginPath(); ctx.moveTo(ex, -9); ctx.lineTo(ex + 4, -20); ctx.lineTo(ex + 8, -8); ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = c.cloak; ctx.lineWidth = 6; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-24, 4); ctx.quadraticCurveTo(-36, -6, -32, -16); ctx.stroke(); // tail
    ctx.lineWidth = 5;
    for (const lx of [-16, -6, 10, 18]) { ctx.beginPath(); ctx.moveTo(lx, 16); ctx.lineTo(lx, 27); ctx.stroke(); }
    ctx.fillStyle = '#ffb347';
    ctx.beginPath(); ctx.arc(23, -4, 2.4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    for (const fx of [27, 31]) { ctx.beginPath(); ctx.moveTo(fx, 5); ctx.lineTo(fx + 2, 10); ctx.lineTo(fx + 4, 5); ctx.closePath(); ctx.fill(); }
    ctx.restore();
    return;
  }

  // Cloak / body.
  const grad = ctx.createLinearGradient(0, -16, 0, 28);
  grad.addColorStop(0, c.cloak);
  grad.addColorStop(1, shade(c.cloak, -42));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(-15, 27);
  ctx.quadraticCurveTo(-17, 2, -10, -12);
  ctx.lineTo(10, -12);
  ctx.quadraticCurveTo(17, 2, 15, 27);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(30,18,8,0.55)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // Belt + trim sash.
  ctx.fillStyle = c.trim;
  ctx.fillRect(-11, 8, 22, 4);
  ctx.beginPath();
  ctx.moveTo(-10, -12); ctx.lineTo(10, -12); ctx.lineTo(6, -4); ctx.lineTo(-6, -4); ctx.closePath();
  ctx.globalAlpha = 0.85; ctx.fill(); ctx.globalAlpha = 1;

  // Head.
  ctx.fillStyle = c.skin;
  ctx.beginPath(); ctx.arc(0, -21, 10.5, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(30,18,8,0.4)'; ctx.lineWidth = 1.2; ctx.stroke();
  // Eyes.
  ctx.fillStyle = '#241a10';
  ctx.beginPath(); ctx.arc(-3.6, -21, 1.5, 0, Math.PI * 2); ctx.arc(3.6, -21, 1.5, 0, Math.PI * 2); ctx.fill();

  if (u.cls === 'knight') {
    ctx.fillStyle = '#aebdd4';
    ctx.beginPath(); ctx.arc(0, -23, 11.5, Math.PI, 0); ctx.fill();
    ctx.fillRect(-11.5, -24, 23, 4);
    ctx.fillStyle = '#c73e2e'; // plume
    ctx.beginPath(); ctx.ellipse(0, -36, 4, 8, 0.3, 0, Math.PI * 2); ctx.fill();
    // Shield.
    ctx.fillStyle = '#3d5a99';
    ctx.beginPath();
    ctx.moveTo(-24, -6); ctx.lineTo(-11, -6); ctx.lineTo(-11, 8);
    ctx.quadraticCurveTo(-17, 18, -24, 8); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#e8c96a'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#e8c96a';
    ctx.beginPath(); ctx.arc(-17.5, 2, 3.4, 0, Math.PI * 2); ctx.fill();
    drawSword(17, 2, -0.5);
  } else if (u.cls === 'archer') {
    ctx.fillStyle = '#2f5d33'; // hood
    ctx.beginPath(); ctx.arc(0, -22, 12.5, Math.PI * 0.95, Math.PI * 2.05); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-12, -22); ctx.lineTo(-9, -8); ctx.lineTo(-5, -16); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(12, -22); ctx.lineTo(9, -8); ctx.lineTo(5, -16); ctx.closePath(); ctx.fill();
    // Bow.
    ctx.strokeStyle = '#7a4e26'; ctx.lineWidth = 3.4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(16, 0, 17, -1.25, 1.25); ctx.stroke();
    ctx.strokeStyle = 'rgba(240,235,220,0.9)'; ctx.lineWidth = 1.2;
    const bx = 16 + Math.cos(1.25) * 17;
    ctx.beginPath(); ctx.moveTo(bx, -Math.sin(1.25) * 17); ctx.lineTo(bx, Math.sin(1.25) * 17); ctx.stroke();
    ctx.strokeStyle = '#d8c9a0'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(bx - 12, 0); ctx.lineTo(bx + 6, 0); ctx.stroke();
  } else if (u.cls === 'mage') {
    ctx.fillStyle = '#6e2b1f'; // pointed hat
    ctx.beginPath(); ctx.moveTo(-13, -26); ctx.lineTo(3, -52); ctx.lineTo(13, -26); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#f2c14e';
    ctx.beginPath(); ctx.ellipse(0, -26, 14, 3.6, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = c.hair;
    ctx.fillRect(-11, -22, 4, 14); ctx.fillRect(7, -22, 4, 14);
    drawStaff(18, '#f2762e', t);
  } else if (u.cls === 'cleric') {
    ctx.fillStyle = '#d9cdb2'; // hood
    ctx.beginPath(); ctx.arc(0, -22, 12.5, Math.PI * 0.9, Math.PI * 2.1); ctx.fill();
    ctx.fillStyle = '#c9973f';
    ctx.beginPath(); ctx.arc(0, -34, 3.2, 0, Math.PI * 2); ctx.fill();
    drawStaff(18, '#ffe9a8', t);
    ctx.strokeStyle = '#c9973f'; ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(-17, -2); ctx.lineTo(-17, 12); ctx.moveTo(-22, 3); ctx.lineTo(-12, 3); ctx.stroke();
  } else if (u.cls === 'goblin') {
    ctx.fillStyle = c.skin; // long ears
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(dir * 8, -24); ctx.lineTo(dir * 24, -30); ctx.lineTo(dir * 9, -16);
      ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = '#33401f';
    ctx.beginPath(); ctx.arc(0, -28, 8, Math.PI, 0); ctx.fill();
    drawSword(16, 6, 0.7, 0.72);
  } else if (u.cls === 'orc' || u.cls === 'brute') {
    ctx.fillStyle = c.hair;
    ctx.beginPath(); ctx.arc(0, -27, 9.5, Math.PI, 0); ctx.fill();
    ctx.fillStyle = '#f2ead2'; // tusks
    for (const dir of [-1, 1]) {
      ctx.beginPath(); ctx.moveTo(dir * 6, -13); ctx.lineTo(dir * 8, -19); ctx.lineTo(dir * 3.4, -13); ctx.closePath(); ctx.fill();
    }
    if (u.cls === 'brute') { // horned helm + pauldrons
      ctx.strokeStyle = '#e6dcc4'; ctx.lineWidth = 4.4; ctx.lineCap = 'round';
      for (const dir of [-1, 1]) {
        ctx.beginPath(); ctx.moveTo(dir * 9, -30); ctx.quadraticCurveTo(dir * 22, -34, dir * 24, -22); ctx.stroke();
      }
      ctx.fillStyle = '#5c4a33';
      ctx.beginPath(); ctx.arc(-14, -10, 8, 0, Math.PI * 2); ctx.arc(14, -10, 8, 0, Math.PI * 2); ctx.fill();
    }
    drawAxe(18, 0, u.cls === 'brute' ? 1.25 : 1);
  } else if (u.cls === 'shaman') {
    ctx.fillStyle = '#e6dcc4'; // bone mask
    ctx.beginPath(); ctx.ellipse(0, -21, 9, 11, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#241a30';
    ctx.beginPath(); ctx.arc(-3.6, -23, 2.2, 0, Math.PI * 2); ctx.arc(3.6, -23, 2.2, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#8a7a5c'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(-4, -14); ctx.lineTo(4, -14); ctx.stroke();
    ctx.fillStyle = '#b79ae0';
    for (let i = -1; i <= 1; i++) { ctx.beginPath(); ctx.arc(i * 7, -34, 2.6, 0, Math.PI * 2); ctx.fill(); }
    drawStaff(18, '#b79ae0', t);
  }
  ctx.restore();
}

function drawSword(x, y, angle, scale = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  ctx.fillStyle = '#dfe6f2';
  ctx.beginPath(); ctx.moveTo(-2.4, 0); ctx.lineTo(0, -26); ctx.lineTo(2.4, 0); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#c9973f';
  ctx.fillRect(-6, 0, 12, 3.4);
  ctx.fillStyle = '#5e3f22';
  ctx.fillRect(-2, 3.4, 4, 8);
  ctx.restore();
}

function drawAxe(x, y, scale = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(0.35);
  ctx.scale(scale, scale);
  ctx.strokeStyle = '#6e4a26'; ctx.lineWidth = 4; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(0, 16); ctx.lineTo(0, -20); ctx.stroke();
  ctx.fillStyle = '#b9c2cf';
  ctx.beginPath();
  ctx.moveTo(0, -22); ctx.quadraticCurveTo(16, -20, 15, -6); ctx.quadraticCurveTo(8, -12, 0, -11);
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

function drawStaff(x, orbColor, t) {
  ctx.strokeStyle = '#6e4a26'; ctx.lineWidth = 3.6; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x, 24); ctx.lineTo(x, -26); ctx.stroke();
  const pulse = SHOT ? 1 : 1 + Math.sin(t / 300) * 0.14;
  const grad = ctx.createRadialGradient(x, -31, 1, x, -31, 10 * pulse);
  grad.addColorStop(0, '#fff6dd');
  grad.addColorStop(0.45, orbColor);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.arc(x, -31, 10 * pulse, 0, Math.PI * 2); ctx.fill();
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, (n >> 16) + amt));
  const g = Math.max(0, Math.min(255, ((n >> 8) & 0xff) + amt));
  const b = Math.max(0, Math.min(255, (n & 0xff) + amt));
  return `rgb(${r},${g},${b})`;
}

function drawUnitOnBoard(u, t) {
  let cx = BX + u.x * TILE + TILE / 2;
  let cy = BY + u.y * TILE + TILE / 2 + 4;
  if (moveAnim && moveAnim.unit.id === u.id) {
    const p = Math.min(1, (performance.now() - moveAnim.t0) / moveAnim.dur);
    const total = moveAnim.path.length - 1;
    const seg = Math.min(total - 1, Math.floor(p * total));
    const local = p * total - seg;
    const a = tileCenter(moveAnim.path[seg].x, moveAnim.path[seg].y);
    const b = tileCenter(moveAnim.path[seg + 1].x, moveAnim.path[seg + 1].y);
    cx = a.x + (b.x - a.x) * local;
    cy = a.y + (b.y - a.y) * local + 4 - Math.sin(local * Math.PI) * 5;
  }
  if (u.acted && u.side === 'player' && phase === 'player') ctx.globalAlpha = 0.62;
  drawFigure(u, cx, cy, 0.94, t);
  ctx.globalAlpha = 1;
  // Hit flash.
  const ft = flashes.get(u.id);
  if (ft && now() - ft < 260) {
    ctx.globalAlpha = 0.55 * (1 - (now() - ft) / 260);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(cx, cy - 8, 27, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
  }
  // HP bar + number.
  const bw = 46;
  const bx = cx - bw / 2;
  const by = cy + 30;
  ctx.fillStyle = 'rgba(20,12,6,0.78)';
  rr(bx - 1.5, by - 1.5, bw + 3, 10, 4); ctx.fill();
  const frac = Math.max(0, u.hp / u.maxHp);
  ctx.fillStyle = frac > 0.5 ? '#6fce62' : frac > 0.25 ? '#f2c14e' : '#e84c3d';
  if (frac > 0) { rr(bx, by, bw * frac, 7, 3); ctx.fill(); }
  text(`${u.hp}`, cx, by + 3.5, 10, '#ffffff', 'center', '700', 'Verdana, sans-serif');
  if (u.acted && phase === 'player') {
    ctx.strokeStyle = '#ffe9a8'; ctx.lineWidth = 2.6; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx + 18, cy - 34); ctx.lineTo(cx + 23, cy - 28); ctx.lineTo(cx + 31, cy - 39); ctx.stroke();
  }
}

// ---------------------------------------------------------------- scene
function drawButton(x, y, w, h, label, action, style = 'normal') {
  const hovered = hoverPx && hoverPx.x >= x && hoverPx.x <= x + w && hoverPx.y >= y && hoverPx.y <= y + h;
  const grad = ctx.createLinearGradient(0, y, 0, y + h);
  if (style === 'primary') { grad.addColorStop(0, hovered ? '#d98a3d' : '#c4742c'); grad.addColorStop(1, '#9a5518'); }
  else { grad.addColorStop(0, hovered ? '#5a4630' : '#4a3826'); grad.addColorStop(1, '#38281a'); }
  ctx.fillStyle = grad;
  rr(x, y, w, h, 9); ctx.fill();
  ctx.strokeStyle = '#e8c96a'; ctx.lineWidth = 1.6; ctx.stroke();
  text(label, x + w / 2, y + h / 2 + 1, Math.min(19, h * 0.44), '#fff3d6', 'center', '700');
  buttons.push({ x, y, w, h, action });
}

let hoverPx = null;
canvas.addEventListener('pointermove', (event) => {
  const rect = canvas.getBoundingClientRect();
  hoverPx = { x: ((event.clientX - rect.left) / rect.width) * W, y: ((event.clientY - rect.top) / rect.height) * H };
});

function drawTopBar() {
  const grad = ctx.createLinearGradient(0, 0, 0, 80);
  grad.addColorStop(0, '#3a2617');
  grad.addColorStop(1, '#2a1a0f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, 80);
  ctx.fillStyle = '#c9973f';
  ctx.fillRect(0, 79, W, 2.4);
  text('EMBERFALL TACTICS', 36, 30, 27, '#f2c14e', 'left', '800');
  text(level.name, 36, 59, 16.5, '#e8dcc0', 'left', '600');
  text('Objective: ' + level.objective, 470, 30, 18, '#fff3d6', 'left', '700');
  const foesLeft = units.filter((u) => u.side === 'enemy' && u.hp > 0).length;
  const heroesLeft = units.filter((u) => u.side === 'player' && u.hp > 0).length;
  text(`Heroes ${heroesLeft}  ·  Enemies ${foesLeft}`, 470, 59, 15.5, '#cbb98f', 'left', '600');
  // Round + phase pills.
  ctx.fillStyle = '#1d130c';
  rr(812, 16, 118, 48, 10); ctx.fill();
  ctx.strokeStyle = '#8a6a35'; ctx.lineWidth = 1.4; ctx.stroke();
  text('ROUND ' + round, 871, 40, 19, '#ffe9a8', 'center', '800');
  ctx.fillStyle = phase === 'enemy' ? '#7a2d22' : '#2e5d8a';
  rr(942, 16, 132, 48, 10); ctx.fill();
  ctx.strokeStyle = '#e8c96a'; ctx.stroke();
  text(phase === 'enemy' ? 'ENEMY TURN' : phase === 'won' ? 'VICTORY' : phase === 'lost' ? 'DEFEAT' : 'YOUR TURN', 1008, 40, 16.5, '#ffffff', 'center', '800');
  drawButton(1086, 16, 158, 48, 'End Turn (E)', endTurn, 'primary');
}

function drawBoard(t) {
  // Board frame.
  ctx.fillStyle = '#241708';
  rr(BX - 10, BY - 10, COLS * TILE + 20, ROWS * TILE + 20, 14); ctx.fill();
  ctx.strokeStyle = '#c9973f'; ctx.lineWidth = 2.4; ctx.stroke();
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) drawTerrain(x, y, t);

  const sel = selected();
  if (sel && phase === 'player') {
    // Blue movement tiles first, then the red attack ring on top so both read clearly
    // where they overlap: blue fill = can move there, red frame = can strike there.
    if (mode === 'move' && reach) {
      for (const node of reach.values()) {
        if (node.x === sel.x && node.y === sel.y) continue;
        ctx.fillStyle = 'rgba(64,140,255,0.45)';
        ctx.fillRect(BX + node.x * TILE + 2, BY + node.y * TILE + 2, TILE - 4, TILE - 4);
        ctx.strokeStyle = 'rgba(150,200,255,0.9)';
        ctx.lineWidth = 1.8;
        ctx.strokeRect(BX + node.x * TILE + 3, BY + node.y * TILE + 3, TILE - 6, TILE - 6);
        ctx.fillStyle = 'rgba(220,238,255,0.95)';
        ctx.beginPath();
        ctx.arc(BX + node.x * TILE + TILE / 2, BY + node.y * TILE + TILE / 2, 4.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (const tile of attackTiles(level, sel)) {
      if (tile.x === sel.x && tile.y === sel.y) continue;
      const alsoMove = mode === 'move' && reach && reach.has(key(tile.x, tile.y));
      if (!alsoMove) {
        ctx.fillStyle = 'rgba(232,60,44,0.38)';
        ctx.fillRect(BX + tile.x * TILE + 2, BY + tile.y * TILE + 2, TILE - 4, TILE - 4);
      }
      ctx.strokeStyle = 'rgba(255,84,60,0.95)';
      ctx.lineWidth = 2.6;
      ctx.strokeRect(BX + tile.x * TILE + 3.5, BY + tile.y * TILE + 3.5, TILE - 7, TILE - 7);
    }
    // Healable allies glow green.
    for (const ally of healTargets(sel)) {
      ctx.fillStyle = 'rgba(90,220,110,0.38)';
      ctx.fillRect(BX + ally.x * TILE + 2, BY + ally.y * TILE + 2, TILE - 4, TILE - 4);
      text('+', BX + ally.x * TILE + TILE - 13, BY + ally.y * TILE + 13, 22, '#c8ffc8', 'center', '800');
    }
    // Fireball splash preview around the hovered tile.
    if (CLASSES[sel.cls].aoe && hover && inRange(level, sel, hover.x, hover.y)) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = hover.x + dx;
        const y = hover.y + dy;
        if (!inBounds(x, y)) continue;
        ctx.fillStyle = 'rgba(255,140,40,0.45)';
        ctx.fillRect(BX + x * TILE + 2, BY + y * TILE + 2, TILE - 4, TILE - 4);
        ctx.strokeStyle = '#ffb347'; ctx.lineWidth = 2.2;
        ctx.strokeRect(BX + x * TILE + 3, BY + y * TILE + 3, TILE - 6, TILE - 6);
      }
      const c = tileCenter(hover.x, hover.y);
      text('FIREBALL 3×3', c.x, BY + hover.y * TILE - 8, 14, '#ffd34e', 'center', '800');
    }
    // Selected ring.
    const c = tileCenter(sel.x, sel.y);
    ctx.strokeStyle = '#ffd34e';
    ctx.lineWidth = 3.4;
    ctx.beginPath(); ctx.ellipse(c.x, c.y + 29, 27, 10, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeRect(BX + sel.x * TILE + 2, BY + sel.y * TILE + 2, TILE - 4, TILE - 4);
  }

  // Keyboard / hover cursor corners.
  if (phase === 'player' && cursor) {
    const px = BX + cursor.x * TILE;
    const py = BY + cursor.y * TILE;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    const L = 15;
    for (const [cx, cy, dx, dy] of [[px + 3, py + 3, 1, 1], [px + TILE - 3, py + 3, -1, 1], [px + 3, py + TILE - 3, 1, -1], [px + TILE - 3, py + TILE - 3, -1, -1]]) {
      ctx.beginPath(); ctx.moveTo(cx + dx * L, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + dy * L); ctx.stroke();
    }
  }

  const sorted = units.filter((u) => u.hp > 0).slice().sort((a, b) => a.y - b.y);
  for (const u of sorted) drawUnitOnBoard(u, t);

  // Projectiles.
  for (const p of projectiles) {
    const k = Math.min(1, (performance.now() - p.t0) / p.dur);
    const x = p.x0 + (p.x1 - p.x0) * k;
    const y = p.y0 + (p.y1 - p.y0) * k - Math.sin(k * Math.PI) * 34;
    if (p.kind === 'arrow') {
      ctx.strokeStyle = '#f2e2b8'; ctx.lineWidth = 3; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x - 12, y + 5); ctx.lineTo(x + 8, y - 3); ctx.stroke();
    } else {
      const grad = ctx.createRadialGradient(x, y, 1, x, y, p.kind === 'fire' ? 22 : 15);
      grad.addColorStop(0, '#fff6dd');
      grad.addColorStop(0.5, p.kind === 'fire' ? '#f2762e' : '#b79ae0');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(x, y, p.kind === 'fire' ? 22 : 15, 0, Math.PI * 2); ctx.fill();
    }
  }

  // Damage numbers.
  floaters = floaters.filter((f) => now() - f.t0 < 1250);
  for (const f of floaters) {
    const k = (now() - f.t0) / 1250;
    ctx.globalAlpha = 1 - k * k;
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(30,16,6,0.85)';
    ctx.font = '800 25px Georgia, serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const fy = f.y - k * 40;
    ctx.strokeText(f.text, f.x, fy);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, fy);
    ctx.globalAlpha = 1;
  }
}

function statChip(x, y, label, value, color) {
  ctx.fillStyle = 'rgba(255,250,235,0.62)';
  rr(x, y, 96, 44, 8); ctx.fill();
  ctx.strokeStyle = 'rgba(138,106,53,0.75)'; ctx.lineWidth = 1.2; ctx.stroke();
  text(label, x + 48, y + 13, 11.5, '#6a5230', 'center', '700', 'Verdana, sans-serif');
  text(String(value), x + 48, y + 31, 19, color, 'center', '800');
}

function drawPanel(t) {
  const grad = ctx.createLinearGradient(PANEL_X, BY, PANEL_X, BY + 592);
  grad.addColorStop(0, '#f0e2c4');
  grad.addColorStop(1, '#e2d0a8');
  ctx.fillStyle = grad;
  rr(PANEL_X, BY - 10, PANEL_W, 612, 14); ctx.fill();
  ctx.strokeStyle = '#c9973f'; ctx.lineWidth = 2.4; ctx.stroke();

  const sel = selected();
  const hovered = hover ? unitAt(units, hover.x, hover.y) : null;
  const focus = sel || hovered;
  let y = BY + 6;
  if (focus) {
    const c = CLASSES[focus.cls];
    // Portrait medallion.
    ctx.fillStyle = focus.side === 'player' ? '#2e4a73' : '#6e2b1f';
    ctx.beginPath(); ctx.arc(PANEL_X + 58, y + 52, 46, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#c9973f'; ctx.lineWidth = 3; ctx.stroke();
    ctx.save();
    ctx.beginPath(); ctx.arc(PANEL_X + 58, y + 52, 44, 0, Math.PI * 2); ctx.clip();
    drawFigure(focus, PANEL_X + 58, y + 66, 1.28, t);
    ctx.restore();
    text(focus.name, PANEL_X + 118, y + 24, 25, '#33220f', 'left', '800');
    text(c.label + (focus.side === 'player' ? '  ·  Hero' : '  ·  Enemy'), PANEL_X + 118, y + 50, 16, focus.side === 'player' ? '#2e5d8a' : '#a33b2a', 'left', '700');
    // HP bar.
    const bw = 300;
    ctx.fillStyle = 'rgba(40,26,12,0.85)';
    rr(PANEL_X + 118, y + 66, bw, 20, 7); ctx.fill();
    const frac = Math.max(0, focus.hp / focus.maxHp);
    ctx.fillStyle = frac > 0.5 ? '#58b84e' : frac > 0.25 ? '#e0a33e' : '#d63c2a';
    if (frac > 0) { rr(PANEL_X + 120, y + 68, (bw - 4) * frac, 16, 6); ctx.fill(); }
    text(`HP ${focus.hp} / ${focus.maxHp}`, PANEL_X + 118 + bw / 2, y + 76.5, 14.5, '#ffffff', 'center', '800', 'Verdana, sans-serif');
    const [lo, hi] = attackRange(level, focus);
    const terr = terrainAt(level, focus.x, focus.y);
    statChip(PANEL_X + 18, y + 112, 'MOVE', c.mov, '#2e5d8a');
    statChip(PANEL_X + 122, y + 112, 'RANGE', lo === hi ? lo : `${lo}-${hi}`, '#a33b2a');
    statChip(PANEL_X + 226, y + 112, 'ATTACK', c.atk, '#8a4a12');
    statChip(PANEL_X + 330, y + 112, 'DEFENSE', c.def + terr.def, '#3f6b35');
    text(c.ability, PANEL_X + 224, y + 176, 15, '#5a4630', 'center', 'italic 600');
    text(`Standing on ${terr.name}${terr.def ? ` (+${terr.def} DEF)` : ''}${terr.avoid ? `, ${terr.avoid}% cover` : ''}${terr.range && c.rng[1] > 1 ? ', +1 range' : ''}`,
      PANEL_X + 224, y + 198, 14, '#7a6238', 'center', '600');
    y += 216;
  } else {
    text('Select a hero', PANEL_X + 224, y + 34, 26, '#33220f', 'center', '800');
    text('Blue tiles = movement · Red tiles = attack range', PANEL_X + 224, y + 66, 15.5, '#5a4630', 'center', '600');
    text('Forest: +2 DEF, 15% cover · Hill: +1 DEF, +1 range', PANEL_X + 224, y + 92, 15.5, '#5a4630', 'center', '600');
    text('River is impassable — cross at the bridge.', PANEL_X + 224, y + 118, 15.5, '#5a4630', 'center', '600');
    text('Defenders counterattack if you are in their range.', PANEL_X + 224, y + 144, 15.5, '#5a4630', 'center', '600');
    y += 216;
  }

  // Forecast box when a target is hovered.
  let forecastShown = false;
  if (sel && hover) {
    const target = unitAt(units, hover.x, hover.y);
    if (!CLASSES[sel.cls].aoe && target && target.side === 'enemy' && inRange(level, sel, hover.x, hover.y)) {
      const f = forecast(level, sel, target);
      const back = canCounter(level, target, sel) ? forecast(level, target, sel) : null;
      ctx.fillStyle = '#33220f';
      rr(PANEL_X + 18, y, PANEL_W - 36, 62, 10); ctx.fill();
      ctx.strokeStyle = '#e8c96a'; ctx.lineWidth = 1.6; ctx.stroke();
      text(`${sel.name} → ${target.name}: ${f.dmg} dmg · ${f.hit}% hit · ${f.crit}% crit${f.kills ? ' · LETHAL' : ''}`,
        PANEL_X + 224, y + 19, 15.5, '#ffd34e', 'center', '800');
      text(back ? `Counter: ${back.dmg} dmg · ${back.hit}% hit` : 'No counterattack — safe strike',
        PANEL_X + 224, y + 43, 15, '#e8dcc0', 'center', '600');
      forecastShown = true;
    } else if (CLASSES[sel.cls].aoe && inRange(level, sel, hover.x, hover.y)) {
      const victims = units.filter((u) => u.side === 'enemy' && u.hp > 0 &&
        Math.abs(u.x - hover.x) <= 1 && Math.abs(u.y - hover.y) <= 1);
      ctx.fillStyle = '#33220f';
      rr(PANEL_X + 18, y, PANEL_W - 36, 62, 10); ctx.fill();
      ctx.strokeStyle = '#ffb347'; ctx.lineWidth = 1.6; ctx.stroke();
      text(`Fireball 3x3 — ${victims.length} ${victims.length === 1 ? 'enemy' : 'enemies'} in the blast`,
        PANEL_X + 224, y + 19, 16.5, '#ffb347', 'center', '800');
      text(victims.length ? victims.map((v) => v.name).join(', ') : 'Click a red tile to loose it', PANEL_X + 224, y + 43, 15, '#e8dcc0', 'center', '600');
      forecastShown = true;
    }
  }
  if (!forecastShown) {
    // Terrain legend.
    ctx.fillStyle = 'rgba(51,34,15,0.10)';
    rr(PANEL_X + 18, y, PANEL_W - 36, 62, 10); ctx.fill();
    const legend = [['#5d7f3e', 'Forest +2 DEF'], ['#a08b57', 'Hill +1 RNG'], ['#3e6f8e', 'River ✕'], ['#c2a878', 'Road / Bridge']];
    legend.forEach(([col, label], i) => {
      const lx = PANEL_X + 34 + (i % 2) * 212;
      const ly = y + 18 + Math.floor(i / 2) * 28;
      ctx.fillStyle = col;
      rr(lx, ly - 9, 20, 18, 4); ctx.fill();
      text(label, lx + 28, ly, 14.5, '#4a3820', 'left', '700');
    });
  }
  y += 74;

  // Turn order strip.
  text('TURN ORDER  ·  fastest acts first', PANEL_X + 224, y + 8, 15, '#7a4a12', 'center', '800', 'Verdana, sans-serif');
  y += 24;
  const order = turnOrder(units);
  const reserve = sel && mode === 'attack' && phase === 'player' ? 50 : 0;
  const rowH = Math.min(31, (BY + 592 - reserve - y) / Math.max(1, order.length));
  order.forEach((u, i) => {
    const ry = y + i * rowH;
    const active = phase === 'player' ? u.side === 'player' && !u.acted : u.side === 'enemy';
    ctx.fillStyle = sel && sel.id === u.id ? 'rgba(255,211,78,0.5)' : active ? 'rgba(255,255,255,0.4)' : 'rgba(51,34,15,0.07)';
    rr(PANEL_X + 18, ry, PANEL_W - 36, rowH - 3, 7); ctx.fill();
    ctx.globalAlpha = u.acted ? 0.45 : 1;
    ctx.fillStyle = u.side === 'player' ? '#2e5d8a' : '#a33b2a';
    ctx.beginPath(); ctx.arc(PANEL_X + 38, ry + (rowH - 3) / 2, 9, 0, Math.PI * 2); ctx.fill();
    text(String(i + 1), PANEL_X + 38, ry + (rowH - 3) / 2 + 0.5, 11, '#ffffff', 'center', '800', 'Verdana, sans-serif');
    text(u.name, PANEL_X + 54, ry + (rowH - 3) / 2, 15.5, '#33220f', 'left', '700');
    text(CLASSES[u.cls].label, PANEL_X + 196, ry + (rowH - 3) / 2, 13.5, '#7a6238', 'left', '600');
    text('SPD ' + CLASSES[u.cls].spd, PANEL_X + 330, ry + (rowH - 3) / 2, 13, '#7a6238', 'left', '700', 'Verdana, sans-serif');
    // Mini HP.
    const bw = 62;
    ctx.fillStyle = 'rgba(40,26,12,0.8)';
    rr(PANEL_X + 372, ry + (rowH - 3) / 2 - 5, bw, 10, 4); ctx.fill();
    const frac = Math.max(0, u.hp / u.maxHp);
    ctx.fillStyle = frac > 0.5 ? '#58b84e' : frac > 0.25 ? '#e0a33e' : '#d63c2a';
    if (frac > 0) { rr(PANEL_X + 373, ry + (rowH - 3) / 2 - 4, (bw - 2) * frac, 8, 3); ctx.fill(); }
    ctx.globalAlpha = 1;
    if (u.acted) text('✓', PANEL_X + 446 - 18, ry + (rowH - 3) / 2, 15, '#3f6b35', 'center', '800');
  });

  // Wait button while choosing a target.
  if (sel && mode === 'attack' && phase === 'player') {
    drawButton(PANEL_X + 130, BY + 592 - 44, 188, 40, 'Wait (finish)', () => finishUnit(sel));
  }
}

function drawBottomBar() {
  ctx.fillStyle = '#241708';
  ctx.fillRect(0, H - 30, W, 30);
  text('Click hero → blue move · red attack   |   Arrows/WASD + Enter · Tab next hero · E end turn · M sound · R restart',
    36, H - 15, 13.5, '#cbb98f', 'left', '600', 'Verdana, sans-serif');
  if (log[0]) text(log[0], W - 36, H - 15, 13.5, '#ffe9a8', 'right', '700', 'Verdana, sans-serif');
}

function drawOverlayPanel(title, lines, actions, figures = null) {
  ctx.fillStyle = 'rgba(16,9,4,0.62)';
  ctx.fillRect(0, 0, W, H);
  const pw = 760;
  const ph = figures ? 500 : 470;
  const px = (W - pw) / 2;
  const py = (H - ph) / 2;
  const grad = ctx.createLinearGradient(0, py, 0, py + ph);
  grad.addColorStop(0, '#f4e7c8');
  grad.addColorStop(1, '#e0cb9e');
  ctx.fillStyle = grad;
  rr(px, py, pw, ph, 20); ctx.fill();
  ctx.strokeStyle = '#c9973f'; ctx.lineWidth = 3.4; ctx.stroke();
  ctx.strokeStyle = 'rgba(138,106,53,0.7)'; ctx.lineWidth = 1.4;
  rr(px + 12, py + 12, pw - 24, ph - 24, 14); ctx.stroke();
  text(title, W / 2, py + 62, 46, '#7a2d16', 'center', '800');
  lines.forEach((line, i) => {
    text(line, W / 2, py + 122 + i * 31, 18.5, '#4a3820', 'center', i === 0 ? 'italic 700' : '600');
  });
  if (figures && figures.length) {
    const fy = py + 122 + lines.length * 31 + 46;
    figures.forEach((u, i) => {
      const fx = W / 2 + (i - (figures.length - 1) / 2) * 128;
      drawFigure(u, fx, fy, 1.35, 0);
      text(u.name, fx, fy + 52, 15, '#4a3820', 'center', '700');
    });
  }
  const bw = 240;
  const total = actions.length * bw + (actions.length - 1) * 22;
  actions.forEach((a, i) => {
    drawButton(W / 2 - total / 2 + i * (bw + 22), py + ph - 92, bw, 56, a.label, a.action, i === 0 ? 'primary' : 'normal');
  });
}

function drawTitle(t) {
  // Live board behind the title, heroes posed on chapter one.
  drawTopBar();
  drawBoard(t);
  drawPanel(t);
  drawOverlayPanel('EMBERFALL TACTICS', [
    'Four heroes. Three chapters. One warlord to bring down.',
    '',
    'Select a hero: blue tiles are movement, red tiles are attack range.',
    'Forest gives cover, hills stretch bows and spells, the river',
    'can only be crossed at the bridge. Defenders counterattack.',
    'Maera\'s fireball blasts 3×3 · Brother Ansel mends the wounded.',
    'Watch the turn-order strip — the fastest units strike first.',
  ], [
    { label: 'Begin Chapter I', action: () => startLevel(0) },
    { label: 'Chapter II', action: () => startLevel(1) },
    { label: 'Chapter III', action: () => startLevel(2) },
  ]);
}

function drawEnd(t) {
  drawTopBar();
  drawBoard(t);
  drawPanel(t);
  if (phase === 'won') {
    drawOverlayPanel(campaignDone ? 'EMBERFALL IS FREE' : 'VICTORY', [
      campaignDone ? 'Warlord Grum has fallen. The ford, the ashwood and' : `${level.name} is won in ${round} rounds.`,
      campaignDone ? 'the stone court belong to Emberfall again.' : 'The party catches its breath — wounds mend between chapters.',
      '',
      `Heroes standing: ${units.filter((u) => u.side === 'player' && u.hp > 0).map((u) => u.name).join(', ')}`,
    ], campaignDone
      ? [{ label: 'Play Again', action: () => startLevel(0) }, { label: 'Title', action: () => { phase = 'title'; startLevel(0); phase = 'title'; } }]
      : [
          { label: 'Next Chapter', action: () => startLevel(levelIndex + 1) },
          { label: 'Replay Chapter', action: () => startLevel(levelIndex) },
        ], units.filter((u) => u.side === 'player' && u.hp > 0));
  } else {
    drawOverlayPanel('THE PARTY FALLS', [
      'The embers gutter… but a commander learns.',
      '',
      'Use forest cover, strike from hills, mend early,',
      'and never end a turn inside a brute\'s reach.',
    ], [
      { label: 'Retry Chapter', action: () => startLevel(levelIndex) },
      { label: 'Title', action: () => { startLevel(0); phase = 'title'; } },
    ]);
  }
}

function render(t) {
  buttons = [];
  // Parchment backdrop with ember glow.
  const grad = ctx.createRadialGradient(W / 2, H / 2, 120, W / 2, H / 2, 900);
  grad.addColorStop(0, '#43301c');
  grad.addColorStop(1, '#1d130c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  if (phase === 'title') drawTitle(t);
  else if (phase === 'won' || phase === 'lost') drawEnd(t);
  else {
    drawTopBar();
    drawBoard(t);
    drawPanel(t);
  }
  drawBottomBar();
}

function frame(t) {
  render(t);
  requestAnimationFrame(frame);
}

function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- screenshot scenes
// Deterministic posed states (?shot=cover|battle|detail|victory) so the entry's
// screenshots are real renders of this exact code, reproducible from shots.json.
function poseShot() {
  const byName = (name) => units.find((u) => u.name === name);
  if (SHOT === 'cover') {
    startLevel(0);
    round = 2;
    const archer = byName('Tilo'); archer.x = 3; archer.y = 2;
    const knight = byName('Ser Branna'); knight.x = 3; knight.y = 3;
    const mage = byName('Maera'); mage.x = 2; mage.y = 5;
    const cleric = byName('Brother Ansel'); cleric.x = 3; cleric.y = 4;
    byName('Snag').hp = 12;
    knight.hp = 29;
    selectUnit(archer);
    hover = { x: 7, y: 2 };
    cursor = { x: 3, y: 2 };
    say('Tilo takes the hill road — blue to move, red to loose.');
  } else if (SHOT === 'battle') {
    startLevel(1);
    round = 3;
    const mage = byName('Maera'); mage.x = 4; mage.y = 3;
    const knight = byName('Ser Branna'); knight.x = 5; knight.y = 4; knight.hp = 21;
    const archer = byName('Tilo'); archer.x = 3; archer.y = 2; archer.hp = 17;
    const cleric = byName('Brother Ansel'); cleric.x = 4; cleric.y = 5; cleric.acted = true;
    byName('Retch').hp = 9;
    byName('Gnab').hp = 14;
    byName('Cinder').x = 6; byName('Cinder').y = 1; byName('Cinder').hp = 13;
    selectUnit(mage);
    hover = { x: 6, y: 3 };
    cursor = { x: 6, y: 3 };
    const c1 = tileCenter(7, 4);
    floaters.push({ x: c1.x, y: c1.y - 42, text: '-9', color: '#ff7a5c', t0: now() - 200 });
    const c2 = tileCenter(5, 4);
    floaters.push({ x: c2.x - 6, y: c2.y - 44, text: 'CRIT -13', color: '#ffd34e', t0: now() - 350 });
    say('Maera gathers fire — two foes inside the blast.');
  } else if (SHOT === 'detail') {
    startLevel(0);
    round = 4;
    const knight = byName('Ser Branna'); knight.x = 7; knight.y = 3; knight.hp = 26;
    const archer = byName('Tilo'); archer.x = 6; archer.y = 1;
    const mage = byName('Maera'); mage.x = 5; mage.y = 5;
    const cleric = byName('Brother Ansel'); cleric.x = 6; cleric.y = 4; cleric.acted = true;
    byName('Durg').hp = 19;
    byName('Snag').hp = 0;
    selectUnit(knight);
    mode = 'attack';
    reach = null;
    hover = { x: 8, y: 3 };
    cursor = { x: 8, y: 3 };
    say('Ser Branna faces Durg — check the forecast, then strike.');
  } else if (SHOT === 'victory') {
    startLevel(2);
    round = 6;
    for (const u of units) if (u.side === 'enemy') u.hp = 0;
    const knight = byName('Ser Branna'); knight.x = 7; knight.y = 3; knight.hp = 18;
    const archer = byName('Tilo'); archer.x = 5; archer.y = 2; archer.hp = 20;
    const mage = byName('Maera'); mage.x = 5; mage.y = 5; mage.hp = 22;
    const cleric = byName('Brother Ansel'); cleric.x = 6; cleric.y = 4; cleric.hp = 24;
    phase = 'won';
    campaignDone = true;
    say('Warlord Grum has fallen. Emberfall is free!');
  } else {
    startLevel(0);
    phase = 'title';
  }
}

poseShot();
requestAnimationFrame(frame);
