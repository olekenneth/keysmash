// Draws the rain on a canvas. Reads the state of js/engine.js and the events it returns; changes
// nothing in it. Particles, floating points and the shake live here, as they are only for show.

import { lowest } from "./engine.js";

export const THEMES = {
  clean: { name: "Clean", bg: "#000000", fg: "#35e06f", dim: "#1c6b38", bright: "#d9ffe6", accent: "#7df9ff", danger: "#ff5a5a", gold: "#ffd34d", glyphs: false },
  matrix: { name: "Matrix", bg: "#020a04", fg: "#22ff66", dim: "#0f7a33", bright: "#eafff0", accent: "#b6ff00", danger: "#ff4d6d", gold: "#fff275", glyphs: true },
  amber: { name: "Amber", bg: "#0d0800", fg: "#ffb000", dim: "#7a5200", bright: "#fff1cc", accent: "#ff7a00", danger: "#ff4d4d", gold: "#ffffff", glyphs: false },
  synth: { name: "Synth", bg: "#120b26", fg: "#ff6ad5", dim: "#6b3fa0", bright: "#fff0fb", accent: "#5ef2ff", danger: "#ff4d6d", gold: "#ffe66d", glyphs: false },
  paper: { name: "Paper", bg: "#f6f3ea", fg: "#22313f", dim: "#9aa5ad", bright: "#000000", accent: "#0b6bcb", danger: "#c62828", gold: "#b7791f", glyphs: false },
};

const FONT = `ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace`;
const GLYPHS = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉ0123456789";
const TRAIL = 7;

export function createRenderer(canvas) {
  const ctx = canvas.getContext("2d");
  let theme = THEMES.clean;
  let w = 0, h = 0, cell = 22, font = 22, cols = 30, left = 0, top = 0, boardW = 0, boardH = 0;
  let particles = [];
  let floats = [];
  let shake = 0;
  let flash = 0;
  let backdrop = [];
  const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  /** Fits the board to the space it has (CSS pixels). Returns how many character cells wide it is. */
  function resize(width, height) {
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    w = width;
    h = height;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    font = Math.max(16, Math.min(28, Math.floor(Math.min(w / 18, h / 22))));
    ctx.font = `${font}px ${FONT}`;
    cell = Math.ceil(ctx.measureText("M").width) + 2;
    cols = Math.max(14, Math.min(40, Math.floor((w - 24) / cell)));
    boardW = cols * cell;
    boardH = h - 16;
    left = Math.round((w - boardW) / 2);
    top = 8;
    backdrop = Array.from({ length: Math.ceil(cols / 2) }, (_, i) => ({ x: i * 2 + (i % 2), y: Math.random(), v: 0.03 + Math.random() * 0.08 }));
    return cols;
  }

  const px = (d) => left + d.x * cell;
  const py = (d) => top + font + d.y * (boardH - font);

  function burst(d, color, n = 10) {
    if (reduced) return;
    const cx = px(d) + (d.text.length * cell) / 2;
    const cy = py(d) - font / 2;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = 60 + Math.random() * 180;
      particles.push({ x: cx + (Math.random() - 0.5) * d.text.length * cell, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, life: 0.5 + Math.random() * 0.3, age: 0, color, ch: d.text[Math.floor(Math.random() * d.text.length)] });
    }
  }

  /** Takes the events of a step or a key and turns them into effects. */
  function react(events) {
    for (const e of events) {
      if (e.type === "clear") {
        burst(e.drop, e.drop.gold ? theme.gold : theme.fg, 6 + e.drop.text.length * 2);
        floats.push({ x: px(e.drop) + (e.drop.text.length * cell) / 2, y: py(e.drop) - font, text: `+${e.gained}`, age: 0, color: e.drop.gold ? theme.gold : theme.bright });
      } else if (e.type === "bomb") {
        for (const d of e.swept) burst(d, theme.gold, 8);
        flash = 0.25;
      } else if (e.type === "life") {
        for (const d of e.swept) burst(d, theme.danger, 6);
        shake = reduced ? 0 : 0.35;
        flash = -0.35;
      } else if (e.type === "miss") {
        shake = Math.max(shake, reduced ? 0 : 0.08);
      } else if (e.type === "level") {
        floats = floats.filter((f) => !f.level);
        floats.push({ x: w / 2, y: h * 0.4, text: `LEVEL ${e.level}`, age: 0, color: theme.accent, big: true, level: true });
      } else if (e.type === "wave") {
        floats.push({ x: w / 2, y: h * 0.4 + font * 2, text: "WAVE!", age: 0, color: theme.gold, big: true });
      }
    }
    // Nothing is drawn while a tab is in the background or the clock is moved by hand: do not let effects pile up.
    if (particles.length > 400) particles = particles.slice(-400);
    if (floats.length > 16) floats = floats.slice(-16);
  }

  function draw(s, dt) {
    const sec = dt / 1000;
    ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    if (shake > 0) {
      ctx.translate((Math.random() - 0.5) * shake * 30, (Math.random() - 0.5) * shake * 30);
      shake = Math.max(0, shake - sec);
    }
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";

    // Backdrop of the Matrix theme: faint columns of glyphs, slower than the game.
    if (theme.glyphs && !reduced) {
      ctx.font = `${font}px ${FONT}`;
      ctx.globalAlpha = 0.13;
      ctx.fillStyle = theme.dim;
      for (const b of backdrop) {
        b.y += b.v * sec;
        if (b.y > 1.3) b.y = -0.2;
        for (let i = 0; i < 9; i++) {
          const yy = top + (b.y - i * 0.035) * boardH;
          if (yy > top && yy < top + boardH) ctx.fillText(GLYPHS[(Math.floor(yy / font) * 7 + b.x * 13 + i) % GLYPHS.length], left + b.x * cell, yy);
        }
      }
      ctx.globalAlpha = 1;
    }

    // The board: side lines, the ground and the danger zone above it.
    const danger = ctx.createLinearGradient(0, top + boardH * 0.75, 0, top + boardH);
    danger.addColorStop(0, "transparent");
    danger.addColorStop(1, theme.danger + "38");
    ctx.fillStyle = danger;
    ctx.fillRect(left, top + boardH * 0.75, boardW, boardH * 0.25);
    ctx.strokeStyle = theme.dim;
    ctx.lineWidth = 1;
    ctx.strokeRect(left - 4.5, top - 0.5, boardW + 9, boardH + 1);
    ctx.strokeStyle = theme.danger;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left - 4, top + boardH);
    ctx.lineTo(left + boardW + 4, top + boardH);
    ctx.stroke();

    if (s) {
      const low = lowest(s);
      ctx.font = `${font}px ${FONT}`;
      for (const d of s.drops) {
        const x = px(d), y = py(d);
        const isTarget = d.id === s.target;
        const base = d.gold ? theme.gold : theme.fg;
        // The tail above a drop: the trace of the original game, where a letter filled its column.
        for (let t = 1; t <= TRAIL; t++) {
          const ty = y - t * font;
          if (ty < top + font) break;
          ctx.globalAlpha = 0.34 * (1 - t / (TRAIL + 1));
          ctx.fillStyle = d.gold ? theme.gold : theme.dim;
          for (let i = d.typed; i < d.text.length; i++) {
            const c = theme.glyphs ? GLYPHS[(d.id * 31 + t * 7 + i * 3 + Math.floor(s.time / 120)) % GLYPHS.length] : d.text[i];
            if (d.text.length === 1 || theme.glyphs || t <= 2) ctx.fillText(c, x + i * cell, ty);
          }
        }
        ctx.globalAlpha = 1;
        if (d === low || isTarget) {
          // The frame says: this one first.
          ctx.shadowColor = isTarget ? theme.accent : base;
          ctx.shadowBlur = 14;
          ctx.strokeStyle = isTarget ? theme.accent : theme.bright;
          ctx.lineWidth = isTarget ? 2 : 1.5;
          ctx.strokeRect(x - 3.5, y - font - 1.5, d.text.length * cell + 5, font + 9);
          ctx.shadowBlur = 0;
        }
        for (let i = 0; i < d.text.length; i++) {
          const c = d.text[i] === " " ? "␣" : d.text[i];
          if (i < d.typed) {
            ctx.globalAlpha = 0.3;
            ctx.fillStyle = theme.dim;
          } else {
            ctx.globalAlpha = 1;
            ctx.fillStyle = d === low || isTarget ? (i === d.typed ? theme.bright : base) : base;
          }
          ctx.fillText(c, x + i * cell, y);
        }
        ctx.globalAlpha = 1;
        if (isTarget) {
          ctx.fillStyle = theme.accent;
          ctx.fillRect(x + d.typed * cell, y + 4, cell - 2, 2);
        }
      }
    }

    // Effects
    ctx.font = `${Math.round(font * 0.7)}px ${FONT}`;
    particles = particles.filter((p) => (p.age += sec) < p.life);
    for (const p of particles) {
      p.vy += 500 * sec;
      p.x += p.vx * sec;
      p.y += p.vy * sec;
      ctx.globalAlpha = 1 - p.age / p.life;
      ctx.fillStyle = p.color;
      ctx.fillText(p.ch, p.x, p.y);
    }
    floats = floats.filter((f) => (f.age += sec) < (f.big ? 1.4 : 0.8));
    ctx.textAlign = "center";
    for (const f of floats) {
      const life = f.big ? 1.4 : 0.8;
      ctx.globalAlpha = Math.min(1, 2 * (1 - f.age / life));
      ctx.fillStyle = f.color;
      ctx.font = `${f.big ? "bold " : ""}${Math.round(font * (f.big ? 1.6 : 0.8))}px ${FONT}`;
      ctx.fillText(f.text, f.x, f.y - f.age * (f.big ? 20 : 50));
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    if (flash !== 0) {
      ctx.fillStyle = flash > 0 ? theme.gold : theme.danger;
      ctx.globalAlpha = Math.abs(flash);
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 1;
      flash = flash > 0 ? Math.max(0, flash - sec) : Math.min(0, flash + sec);
    }
  }

  return {
    resize,
    draw,
    react,
    setTheme(id) {
      theme = THEMES[id] ?? THEMES.clean;
      return theme;
    },
    reset() {
      particles = [];
      floats = [];
      shake = 0;
      flash = 0;
    },
    get cols() {
      return cols;
    },
  };
}
