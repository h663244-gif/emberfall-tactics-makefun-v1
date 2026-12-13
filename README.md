[![make.fun · best-turn-based-tactics-game-20261213-1600](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600?utm_source=github&utm_medium=readme&utm_campaign=best-turn-based-tactics-game-20261213-1600)
[![rank](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/h663244-gif/emberfall-tactics-makefun-v1/rank.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-turn-based-tactics-game-20261213-1600)
[![reward](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/h663244-gif/emberfall-tactics-makefun-v1/reward.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600?utm_source=github&utm_medium=readme&utm_campaign=best-turn-based-tactics-game-20261213-1600)

# Emberfall Tactics

A complete, original turn-based tactics game that plays offline in a desktop browser.
Four heroes — a knight, an archer, a pyromancer and a cleric — fight through three
chapters (a river ford, an ashwood ambush and a stone court) to bring down Warlord Grum.

![Cover](screenshots/1-cover.jpg)

## How to play

- **Select a hero** to see their blue movement tiles and red attack-range tiles.
- Click a blue tile to move, then click an enemy in the red tiles to attack — or attack
  without moving. The panel shows a combat forecast (damage / hit % / crit %) before you commit.
- **Terrain matters:** forest gives +2 DEF and 15% cover, hills give +1 DEF and +1 range
  to bows and spells, and the river can only be crossed at the bridge.
- Defenders **counterattack** if you end inside their range. Maera's fireball blasts a
  3×3 area; Brother Ansel mends allies for 12 HP.
- Watch the **turn-order strip** (fastest first — ash wolves move before your knight).
- **End Turn** (E) hands over to the enemy AI, which hunts your wounded and uses cover.
- Keyboard: arrows/WASD + Enter, Tab cycles heroes, 1–4 select directly, M sound, R restart.
- Win a chapter by defeating every enemy; clear all three to free Emberfall.

## Features

- 3 hand-made maps of rising difficulty, 9 unit classes (goblins, orcs, hex shamans,
  ash wolves and a brute warlord), seeded deterministic combat.
- Pure rules engine (`game/src/engine.js`) shared by the browser game and headless tests:
  Dijkstra movement over terrain costs, forecasts, counterattacks, initiative order and
  a scoring enemy AI.
- All art drawn in canvas (painted figures, parchment panels, terrain), all sound
  synthesized with WebAudio — zero network requests, zero external assets.
- Damage numbers, hit flashes, projectile and movement animation, victory/defeat screens.

## Run it

```sh
node serve.ts          # then open http://localhost:8080
# or simply open game/index.html in Chrome
```

`main.ts` (Node 22) packages `game/` + `screenshots/` and writes the make.fun
`dossier.json` using the vendored library in `vendor/makefun-game.ts`:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

Screenshots are deterministic renders of the game's own code (`shots.json` lists the
`?shot=` scenes). MIT licensed — see `LICENSE`.
