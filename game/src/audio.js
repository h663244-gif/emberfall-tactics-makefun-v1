// Emberfall Tactics — tiny WebAudio synth. No audio files, no network: every sound is
// an oscillator envelope shaped to feel like parchment, steel and fire.
let ctx = null;
let muted = false;

export function setMuted(value) {
  muted = value;
}
export function isMuted() {
  return muted;
}

function ensure() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  return ctx;
}

function tone({ freq = 440, end = null, type = 'sine', dur = 0.15, gain = 0.12, delay = 0 }) {
  if (muted) return;
  const ac = ensure();
  if (!ac) return;
  if (ac.state === 'suspended') ac.resume();
  const t0 = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (end) osc.frequency.exponentialRampToValueAtTime(Math.max(30, end), t0 + dur);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

function noise({ dur = 0.2, gain = 0.1, delay = 0, low = 400, high = 2400 }) {
  if (muted) return;
  const ac = ensure();
  if (!ac) return;
  if (ac.state === 'suspended') ac.resume();
  const t0 = ac.currentTime + delay;
  const len = Math.max(1, Math.floor(ac.sampleRate * dur));
  const buffer = ac.createBuffer(1, len, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const filter = ac.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime((low + high) / 2, t0);
  filter.Q.value = 0.7;
  const g = ac.createGain();
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter).connect(g).connect(ac.destination);
  src.start(t0);
}

export const sfx = {
  select() { tone({ freq: 660, end: 880, type: 'triangle', dur: 0.09, gain: 0.07 }); },
  move() { noise({ dur: 0.16, gain: 0.05, low: 300, high: 900 }); },
  sword() {
    noise({ dur: 0.14, gain: 0.14, low: 1800, high: 5200 });
    tone({ freq: 190, end: 70, type: 'square', dur: 0.12, gain: 0.06, delay: 0.03 });
  },
  bow() {
    tone({ freq: 900, end: 300, type: 'sawtooth', dur: 0.12, gain: 0.04 });
    noise({ dur: 0.1, gain: 0.08, low: 1200, high: 4000, delay: 0.1 });
  },
  fireball() {
    noise({ dur: 0.45, gain: 0.16, low: 120, high: 1400 });
    tone({ freq: 140, end: 45, type: 'sine', dur: 0.4, gain: 0.16 });
  },
  heal() {
    tone({ freq: 523, type: 'sine', dur: 0.3, gain: 0.08 });
    tone({ freq: 659, type: 'sine', dur: 0.3, gain: 0.08, delay: 0.09 });
    tone({ freq: 784, type: 'sine', dur: 0.42, gain: 0.09, delay: 0.18 });
  },
  hurt() { tone({ freq: 220, end: 110, type: 'square', dur: 0.14, gain: 0.07 }); },
  miss() { noise({ dur: 0.12, gain: 0.06, low: 2000, high: 6000 }); },
  death() {
    tone({ freq: 330, end: 55, type: 'triangle', dur: 0.5, gain: 0.12 });
    noise({ dur: 0.3, gain: 0.06, low: 200, high: 800, delay: 0.05 });
  },
  turn() {
    tone({ freq: 392, type: 'triangle', dur: 0.14, gain: 0.08 });
    tone({ freq: 587, type: 'triangle', dur: 0.2, gain: 0.08, delay: 0.1 });
  },
  victory() {
    [523, 659, 784, 1046].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.4, gain: 0.1, delay: i * 0.13 }));
  },
  defeat() {
    [392, 330, 262, 196].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.45, gain: 0.1, delay: i * 0.16 }));
  },
};
