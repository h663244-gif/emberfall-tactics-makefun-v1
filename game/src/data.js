// Emberfall Tactics — static game data: terrain, unit classes and the three campaign maps.
// Everything here is original: names, numbers and maps were invented for this game.

export const COLS = 10;
export const ROWS = 8;

// Terrain legend used by the map strings below.
// cost: movement points to enter; def: damage soaked by a defender standing here;
// avoid: hit-chance penalty for attackers shooting into it; range: bonus max range
// for ranged units standing here; pass: whether a unit may enter at all.
export const TERRAIN = {
  '.': { name: 'Meadow', cost: 1, def: 0, avoid: 0, range: 0, pass: true },
  R: { name: 'Road', cost: 1, def: 0, avoid: 0, range: 0, pass: true },
  B: { name: 'Bridge', cost: 1, def: 0, avoid: 0, range: 0, pass: true },
  F: { name: 'Forest', cost: 2, def: 2, avoid: 15, range: 0, pass: true },
  H: { name: 'Hill', cost: 2, def: 1, avoid: 5, range: 1, pass: true },
  S: { name: 'Stone court', cost: 1, def: 1, avoid: 0, range: 0, pass: true },
  W: { name: 'River', cost: 99, def: 0, avoid: 0, range: 0, pass: false },
};

// Unit classes. rng is [min, max] Manhattan distance. ability text is shown on the unit card.
export const CLASSES = {
  knight: {
    label: 'Knight', hp: 36, mov: 4, rng: [1, 1], atk: 12, def: 4, spd: 5,
    cloak: '#3d5a99', trim: '#c9d6f2', skin: '#e8b98d', hair: '#5a4632',
    ability: 'Shieldwall: soaks 4 damage from every hit.',
  },
  archer: {
    label: 'Archer', hp: 26, mov: 5, rng: [2, 3], atk: 10, def: 2, spd: 8,
    cloak: '#3f7a4a', trim: '#d8e8b0', skin: '#d99e6f', hair: '#2e2118',
    ability: 'Longbow: strikes at range 2-3, +1 from a hill.',
  },
  mage: {
    label: 'Pyromancer', hp: 24, mov: 4, rng: [2, 3], atk: 13, def: 1, spd: 6, aoe: true,
    cloak: '#8a3b2e', trim: '#f2c14e', skin: '#f0c39a', hair: '#7a2d1d',
    ability: 'Fireball: blasts a 3x3 area at range 2-3.',
  },
  cleric: {
    label: 'Cleric', hp: 26, mov: 5, rng: [1, 1], atk: 7, def: 3, spd: 7, heal: 12, healRng: [1, 2],
    cloak: '#e6ddc8', trim: '#c9973f', skin: '#c98a5e', hair: '#1f1a14',
    ability: 'Mend: heals an ally for 12 at range 1-2.',
  },
  goblin: {
    label: 'Goblin skirmisher', hp: 18, mov: 5, rng: [1, 1], atk: 7, def: 1, spd: 9,
    cloak: '#5c6e35', trim: '#a8b56a', skin: '#8fae5a', hair: '#33401f',
    ability: 'Quick feet and a rusty dagger.',
  },
  orc: {
    label: 'Orc marauder', hp: 27, mov: 4, rng: [1, 1], atk: 9, def: 3, spd: 4,
    cloak: '#6e4a2f', trim: '#c08a4e', skin: '#6f9a52', hair: '#241a10',
    ability: 'A heavy axe and a heavier temper.',
  },
  shaman: {
    label: 'Hex shaman', hp: 20, mov: 4, rng: [2, 3], atk: 9, def: 1, spd: 6,
    cloak: '#4a3566', trim: '#b79ae0', skin: '#7d9a5e', hair: '#171126',
    ability: 'Hex bolts at range 2-3.',
  },
  wolf: {
    label: 'Ash wolf', hp: 19, mov: 7, rng: [1, 1], atk: 7, def: 1, spd: 11,
    cloak: '#55565e', trim: '#c9ccd6', skin: '#8b8e99', hair: '#33343c',
    ability: 'Seven tiles of teeth. Moves first.',
  },
  brute: {
    label: 'Warlord Grum', hp: 42, mov: 3, rng: [1, 1], atk: 13, def: 5, spd: 3,
    cloak: '#7a2d22', trim: '#e0a33e', skin: '#5f8a48', hair: '#140f0a',
    ability: 'The brute who burned Emberfall. End him.',
  },
};

// The party keeps its names across the campaign; hit points refill between maps.
export const PARTY = [
  { cls: 'knight', name: 'Ser Branna' },
  { cls: 'archer', name: 'Tilo' },
  { cls: 'mage', name: 'Maera' },
  { cls: 'cleric', name: 'Brother Ansel' },
];

export const LEVELS = [
  {
    name: 'Chapter I — The Ember Ford',
    objective: 'Defeat all enemies',
    intro: 'Raiders hold the far bank. Cross the bridge and break them.',
    map: [
      '..F.WW.F..',
      '.F..WW..F.',
      '.H..WW.F..',
      'RRRRBBRRRR',
      '..F.WW.H..',
      '.F..WW..F.',
      '....WW....',
      '..F.WW.F..',
    ],
    party: [[1, 3], [0, 2], [0, 5], [1, 4]],
    foes: [
      { cls: 'goblin', name: 'Snag', at: [7, 2] },
      { cls: 'goblin', name: 'Pik', at: [8, 5] },
      { cls: 'orc', name: 'Durg', at: [8, 3] },
      { cls: 'shaman', name: 'Old Vex', at: [9, 4] },
      { cls: 'goblin', name: 'Mott', at: [7, 6] },
    ],
  },
  {
    name: 'Chapter II — Ashwood Ambush',
    objective: 'Defeat all enemies',
    intro: 'The ashwood is thick with wolves and worse. Forest grants cover.',
    map: [
      'FF..F..FF.',
      'F.F....F.F',
      '..FFHHF...',
      '.F.HHHH.F.',
      '...F..F.FF',
      'FF.F..F...',
      '.F..FF.FF.',
      '..F....F..',
    ],
    party: [[0, 3], [1, 4], [0, 5], [1, 2]],
    foes: [
      { cls: 'wolf', name: 'Cinder', at: [8, 1] },
      { cls: 'wolf', name: 'Soot', at: [8, 6] },
      { cls: 'goblin', name: 'Retch', at: [6, 3] },
      { cls: 'goblin', name: 'Gnab', at: [7, 4] },
      { cls: 'orc', name: 'Harg', at: [9, 3] },
      { cls: 'shaman', name: 'Mother Ulm', at: [9, 5] },
      { cls: 'orc', name: 'Bok', at: [6, 6] },
    ],
  },
  {
    name: 'Chapter III — Throne of Cinders',
    objective: 'Defeat Warlord Grum',
    intro: 'Grum waits on the stone court. Hills stretch bow and spell alike.',
    map: [
      '.H..SS..H.',
      '....SS....',
      '.F..SS..F.',
      '....SSSS..',
      '.H.SSSSH..',
      '....SS....',
      '.F..SS..F.',
      '..H....H..',
    ],
    party: [[0, 3], [1, 2], [0, 5], [1, 4]],
    foes: [
      { cls: 'brute', name: 'Warlord Grum', at: [8, 3] },
      { cls: 'orc', name: 'Skarn', at: [7, 2] },
      { cls: 'orc', name: 'Varg', at: [7, 5] },
      { cls: 'shaman', name: 'Sister Pyre', at: [9, 4] },
      { cls: 'wolf', name: 'Ember', at: [6, 1] },
      { cls: 'wolf', name: 'Ash', at: [6, 6] },
    ],
  },
];
