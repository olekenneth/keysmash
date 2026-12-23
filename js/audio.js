// The sounds, made with Web Audio: short, soft and quiet by default. Every note is stopped when it
// has rung out, and everything goes through one volume control and a limiter.

// A pentatonic scale: any run of notes sounds fine, so the pitch can climb with the streak.
const SCALE = [0, 2, 4, 7, 9];
const note = (step) => 392 * 2 ** ((12 * Math.floor(step / SCALE.length) + SCALE[step % SCALE.length]) / 12);

export function createAudio() {
  let ctx = null;
  let master = null;
  let volume = 0.5;
  let muted = false;

  function ensure() {
    if (ctx) return ctx;
    const AC = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.ratio.value = 12;
    master.connect(limiter);
    limiter.connect(ctx.destination);
    apply();
    return ctx;
  }

  function apply() {
    if (master) master.gain.value = muted ? 0 : volume * 0.5;
  }

  /** One note: a quick attack and a decay to silence, then the oscillator is stopped. */
  function tone(freq, { type = "triangle", dur = 0.12, gain = 0.25, at = 0, slide = 0, cutoff = 0 } = {}) {
    if (muted || !ensure() || ctx.state !== "running") return;
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let out = g;
    if (cutoff) {
      const f = ctx.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = cutoff;
      g.connect(f);
      out = f;
    }
    osc.connect(g);
    out.connect(master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  return {
    /** Browsers only let sound start after a key or a click: call this from one. */
    unlock() {
      const c = ensure();
      if (c && c.state === "suspended") c.resume().catch(() => {});
    },
    setVolume(v) {
      volume = Math.max(0, Math.min(1, v));
      apply();
    },
    setMuted(m) {
      muted = !!m;
      apply();
    },
    hit: (combo = 0) => tone(note(Math.min(14, Math.floor(combo / 4))), { dur: 0.07, gain: 0.16 }),
    clear(combo = 0) {
      const base = Math.min(12, Math.floor(combo / 4));
      tone(note(base), { dur: 0.1, gain: 0.2 });
      tone(note(base + 2), { dur: 0.16, gain: 0.2, at: 0.05 });
    },
    /** A flawless word in a streak: one soft note, higher the further the streak has come towards its next length. */
    word: (step = 0) => tone(note(Math.max(0, Math.min(16, step))), { type: "triangle", dur: 0.09, gain: 0.09 }),
    /** A streak that was something is gone. */
    broke: () => tone(220, { type: "sawtooth", dur: 0.28, gain: 0.16, slide: 0.3, cutoff: 1200 }),
    miss: () => tone(130, { type: "sine", dur: 0.14, gain: 0.3, slide: 0.55 }),
    life() {
      tone(330, { type: "sawtooth", dur: 0.35, gain: 0.22, slide: 0.35, cutoff: 900 });
      tone(165, { type: "sine", dur: 0.4, gain: 0.3, slide: 0.5, at: 0.05 });
    },
    level() {
      [0, 2, 4].forEach((s, i) => tone(note(5 + s), { dur: 0.16, gain: 0.2, at: i * 0.07 }));
    },
    wave() {
      [0, 1, 2, 3].forEach((i) => tone(note(3), { type: "square", dur: 0.06, gain: 0.1, at: i * 0.09, cutoff: 1800 }));
    },
    bomb() {
      [0, 1, 2, 3, 4, 5].forEach((i) => tone(note(4 + i), { dur: 0.12, gain: 0.18, at: i * 0.035 }));
    },
    over() {
      [4, 2, 0].forEach((s, i) => tone(note(s) / 2, { type: "triangle", dur: 0.4, gain: 0.25, at: i * 0.18 }));
    },
    record() {
      [0, 2, 4, 5, 7].forEach((s, i) => tone(note(5 + s), { dur: 0.2, gain: 0.2, at: i * 0.08 }));
    },
  };
}
