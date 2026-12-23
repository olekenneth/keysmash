// Draws the game on a canvas: the falling keycaps, the ground, the effects and the keyboard at
// the bottom. Reads the state of js/engine.js and the events it returns; changes nothing in it.
//
// Everything that falls is a keycap, coloured by the finger that types it. A cleared drop is
// smashed: its caps fly off. Typed caps of a word are pressed down.

import { lowest, streakMeter } from "./engine.js";
import { fingerOf, keyboardRows } from "./layouts.js";

// fingers: left little finger to left index finger, then right index finger to right little finger.
export const THEMES = {
  arcade: {
    name: "Arcade", dark: true, bg: "#0b0c22", bg2: "#1c1246", glow: ["#5b3cff", "#ff3d8b"], text: "#f5f3ff", dim: "#8d8ab8", panel: "#17183a", line: "#2f2f63",
    accent: "#5ef2ff", danger: "#ff4d6d", gold: "#ffd34d", ink: "#14132c", neutral: "#cfd1ee",
    fingers: ["#ff5d8f", "#ff9f43", "#ffd93d", "#6bdc7b", "#3fd9ff", "#6b8cff", "#b07bff", "#ff6bd6"],
  },
  mono: {
    name: "Mono", dark: true, bg: "#0f1012", bg2: "#1b1c20", glow: ["#3a3d46", "#2a2c33"], text: "#f2f0e9", dim: "#8a8a86", panel: "#1a1b1f", line: "#33343a",
    accent: "#ffb454", danger: "#ff5a5a", gold: "#ffd34d", ink: "#17181b", neutral: "#e9e6dc",
    fingers: ["#e9e6dc", "#e9e6dc", "#e9e6dc", "#e9e6dc", "#e9e6dc", "#e9e6dc", "#e9e6dc", "#e9e6dc"],
  },
  light: {
    name: "Light", dark: false, bg: "#f4efe6", bg2: "#e9e1f5", glow: ["#ffd1e1", "#c9e7ff"], text: "#1d1b2f", dim: "#77738f", panel: "#ffffff", line: "#d9d3e6",
    accent: "#3b5bff", danger: "#e0284f", gold: "#e0a100", ink: "#1d1b2f", neutral: "#b9bdd6",
    fingers: ["#ff8fb0", "#ffb86b", "#f6d44a", "#7fd98c", "#5fd0f2", "#8aa2ff", "#bd96ff", "#ff93e0"],
  },
  matrix: {
    name: "Matrix", dark: true, bg: "#020a04", bg2: "#06200f", glow: ["#0c5a2a", "#0a3d1c"], text: "#e6ffee", dim: "#4f9d6b", panel: "#06180c", line: "#124a26",
    accent: "#b6ff00", danger: "#ff4d6d", gold: "#fff275", ink: "#02120a", neutral: "#7dffb0",
    fingers: ["#22ff66", "#3dff7c", "#62ff94", "#8affad", "#8affad", "#62ff94", "#3dff7c", "#22ff66"],
  },
};
export const DEFAULT_THEME = "arcade";

const MONO = `"JetBrains Mono", ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace`;
const DISPLAY = `"Space Grotesk", ui-rounded, system-ui, -apple-system, "Segoe UI", sans-serif`;

function mix(hex, to, amount) {
  const n = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = n(hex), b = n(to);
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * amount).toString(16).padStart(2, "0")).join("")}`;
}
const lighter = (hex, amount) => mix(hex, "#ffffff", amount);
const darker = (hex, amount) => mix(hex, "#000000", amount);

function roundRect(g, x, y, w, h, r) {
  const k = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + k, y);
  g.arcTo(x + w, y, x + w, y + h, k);
  g.arcTo(x + w, y + h, x, y + h, k);
  g.arcTo(x, y + h, x, y, k);
  g.arcTo(x, y, x + w, y, k);
  g.closePath();
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext("2d");
  let theme = THEMES[DEFAULT_THEME];
  let layoutId = "qwerty";
  let dpr = 1;
  let w = 0, h = 0, cell = 36, cols = 24, left = 0, top = 0, boardW = 0, ground = 0;
  let kb = null; // geometry of the on-screen keyboard, or null when it is not shown
  let clock = 0;
  let particles = [];
  let floats = [];
  let banner = null;
  let shake = 0;
  let flash = 0;
  const pressed = new Map(); // key -> the time it was pressed, for the keyboard
  const sprites = new Map();
  const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  // The fonts arrive after the first frame: draw the caps again when they have.
  globalThis.document?.fonts?.ready.then(() => sprites.clear());

  const colorOf = (ch) => {
    const f = fingerOf(layoutId, ch);
    return f < 0 ? theme.neutral : theme.fingers[f];
  };

  /**
   * A keycap as a small image, made once and reused. mode: "up", "down" (pressed) or "flat" (on the keyboard).
   * `ink` is the colour of the letter when it is not the theme's dark one.
   */
  function cap(ch, color, size, mode, ink = theme.ink) {
    const id = `${ch}|${color}|${size}|${mode}|${ink}`;
    let c = sprites.get(id);
    if (c) return c;
    const depth = mode === "flat" ? Math.max(2, Math.round(size * 0.08)) : Math.max(3, Math.round(size * 0.15));
    c = document.createElement("canvas");
    c.width = Math.ceil(size * dpr);
    c.height = Math.ceil((size + depth) * dpr);
    c.depth = depth;
    const g = c.getContext("2d");
    g.scale(dpr, dpr);
    const r = size * 0.24;
    const legend = (y, fill) => {
      g.fillStyle = fill;
      g.font = `700 ${Math.round(size * (ch.length > 1 ? 0.34 : 0.56))}px ${MONO}`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(ch === " " ? "␣" : ch, size / 2, y + size * 0.52);
    };
    if (mode === "down") {
      roundRect(g, 1, depth, size - 2, size - 1, r);
      g.fillStyle = mix(color, theme.bg, 0.72);
      g.fill();
      legend(depth, mix(color, theme.bg, 0.25));
    } else {
      roundRect(g, 1, depth, size - 2, size - 1, r);
      g.fillStyle = darker(color, 0.42);
      g.fill();
      const grad = g.createLinearGradient(0, 0, 0, size);
      grad.addColorStop(0, lighter(color, 0.22));
      grad.addColorStop(1, color);
      roundRect(g, 1, 0, size - 2, size - 1, r);
      g.fillStyle = grad;
      g.fill();
      roundRect(g, 2.5, 1.5, size - 5, size - 4, r - 1.5);
      g.strokeStyle = "rgba(255,255,255,0.4)";
      g.lineWidth = 1;
      g.stroke();
      legend(0, ink);
    }
    sprites.set(id, c);
    return c;
  }

  const blit = (sprite, x, y, size) => ctx.drawImage(sprite, x, y, size, size + sprite.depth);

  /** Fits everything to the space it has (CSS pixels). Returns how many caps wide the board is. */
  function resize(width, height, { keyboard = true } = {}) {
    dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    w = width;
    h = height;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    sprites.clear();
    kb = null;
    if (keyboard && h >= 430 && w >= 520) {
      const key = Math.max(26, Math.min(46, Math.floor(h * 0.066), Math.floor((w - 32) / 13)));
      const gap = Math.max(3, Math.round(key * 0.12));
      const height = key * 4 + gap * 4 + Math.round(key * 0.72) + 14;
      kb = { key, gap, height, top: h - height };
    }
    ground = kb ? kb.top - 12 : h - 10;
    top = 6;
    cell = Math.max(24, Math.min(44, Math.floor(Math.min(w / 14, (ground - top) / 11))));
    cols = Math.max(12, Math.min(26, Math.floor((w - 20) / cell)));
    boardW = cols * cell;
    left = Math.round((w - boardW) / 2);
    return cols;
  }

  // Where a drop is drawn: its caps stand on the ground when y reaches 1.
  const place = (d) => {
    const size = d.text.length > cols ? Math.floor(boardW / d.text.length) : cell;
    const x = d.text.length > cols ? left : left + d.x * cell;
    const y = top + d.y * (ground - top - size - 4);
    return { x, y, size };
  };

  function smash(d, color) {
    const { x, y, size } = place(d);
    if (reduced) return;
    [...d.text].forEach((ch, i) => {
      const c = color ?? (d.gold ? theme.gold : colorOf(ch));
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
      const v = 220 + Math.random() * 260;
      particles.push({ sprite: cap(d.cs ? ch : ch.toUpperCase(), c, size - 2, "up"), size: size - 2, x: x + i * size + size / 2, y: y + size / 2, vx: Math.cos(a) * v, vy: Math.sin(a) * v, rot: 0, vr: (Math.random() - 0.5) * 14, age: 0, life: 0.75 + Math.random() * 0.3 });
      for (let k = 0; k < 4; k++) {
        const b = Math.random() * Math.PI * 2;
        const u = 80 + Math.random() * 260;
        particles.push({ spark: c, x: x + i * size + size / 2, y: y + size / 2, vx: Math.cos(b) * u, vy: Math.sin(b) * u - 80, age: 0, life: 0.35 + Math.random() * 0.3, r: 2 + Math.random() * 3 });
      }
    });
  }

  /** Takes the events of a step or a key and turns them into effects. */
  function react(events) {
    for (const e of events) {
      if (e.type === "hit") pressed.set(e.char.toLowerCase(), clock);
      else if (e.type === "miss") {
        if (e.char) pressed.set(e.char.toLowerCase(), clock);
        shake = Math.max(shake, reduced ? 0 : 0.1);
        flash = Math.min(flash, -0.12);
      } else if (e.type === "clear") {
        smash(e.drop);
        // On a streak every word sends sparks up from the two ends of the ground line: more of them the hotter it is.
        const heat = Math.min(7, streakMeter(e.words ?? 0).heat);
        if (heat > 0 && !reduced) {
          for (let k = 0; k < 4 + 3 * heat; k++) {
            const side = k % 2 === 0;
            const a = -Math.PI / 2 + (side ? 1 : -1) * (0.1 + Math.random() * 0.5);
            const v = 260 + Math.random() * (260 + 70 * heat);
            particles.push({ spark: heat >= 6 ? theme.gold : theme.fingers[(heat + k) % theme.fingers.length], x: side ? left + Math.random() * 8 : left + boardW - Math.random() * 8, y: ground, vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 0, life: 0.4 + Math.random() * 0.4, r: 2 + Math.random() * 3 });
          }
        }
        const p = place(e.drop);
        floats.push({ x: p.x + (e.drop.text.length * p.size) / 2, y: p.y, text: `+${e.gained}`, age: 0, color: e.drop.gold ? theme.gold : theme.text });
      } else if (e.type === "bomb") {
        for (const d of e.swept) smash(d, theme.gold);
        flash = 0.3;
      } else if (e.type === "life") {
        for (const d of e.swept) smash(d, theme.danger);
        shake = reduced ? 0 : 0.45;
        flash = -0.4;
      } else if (e.type === "streak") {
        // A streak of flawless words: sparks in the colours of the fingers up along both edges, out of the way of what is read.
        if (!reduced) {
          for (let k = 0; k < 14 + 5 * Math.min(7, e.tier); k++) {
            const side = k % 2 === 0;
            const a = -Math.PI / 2 + (side ? 1 : -1) * Math.random() * 0.35;
            const v = 500 + Math.random() * 700;
            particles.push({ spark: theme.fingers[k % theme.fingers.length], x: side ? left + Math.random() * 10 : left + boardW - Math.random() * 10, y: ground - Math.random() * (ground - top) * 0.25, vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 0, life: 0.7 + Math.random() * 0.6, r: 2.5 + Math.random() * 3.5 });
          }
        }
      } else if (e.type === "level") banner = { text: `LEVEL ${e.level}`, sub: banner?.sub && banner.age < 0.2 ? banner.sub : "", age: 0 };
      else if (e.type === "wave") banner = { text: banner && banner.age < 0.2 ? banner.text : "", sub: "WAVE!", age: 0 };
    }
    // Nothing is drawn while a tab is in the background or the clock is moved by hand: do not let effects pile up.
    if (particles.length > 500) particles = particles.slice(-500);
    if (floats.length > 16) floats = floats.slice(-16);
  }

  function drawGround(s) {
    // How close the lowest drop is decides how red the ground glows.
    const low = s ? lowest(s) : null;
    const near = low ? Math.max(0, (low.y - 0.6) / 0.4) : 0;
    const zone = ctx.createLinearGradient(0, ground - (ground - top) * 0.3, 0, ground);
    zone.addColorStop(0, `${theme.danger}00`);
    zone.addColorStop(1, `${theme.danger}${Math.round(20 + near * 70).toString(16).padStart(2, "0")}`);
    ctx.fillStyle = zone;
    ctx.fillRect(0, ground - (ground - top) * 0.3, w, (ground - top) * 0.3);
    ctx.save();
    ctx.shadowColor = near > 0.3 ? theme.danger : theme.accent;
    ctx.shadowBlur = 12 + near * 14;
    ctx.strokeStyle = near > 0.3 ? theme.danger : theme.accent;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(Math.max(8, left - 40), ground);
    ctx.lineTo(Math.min(w - 8, left + boardW + 40), ground);
    ctx.stroke();
    ctx.restore();
  }

  function drawDrops(s) {
    const low = lowest(s);
    // Lowest last, so it is on top where drops overlap.
    for (const d of [...s.drops].sort((a, b) => a.y - b.y)) {
      const { x, y, size } = place(d);
      const isTarget = d.id === s.target;
      const width = d.text.length * size;
      // The streak a falling drop leaves.
      const tail = ctx.createLinearGradient(0, y - size * 2.2, 0, y + size * 0.5);
      const tint = d.gold ? theme.gold : colorOf(d.text[Math.min(d.typed, d.text.length - 1)]);
      tail.addColorStop(0, `${tint}00`);
      tail.addColorStop(1, `${tint}24`);
      ctx.fillStyle = tail;
      roundRect(ctx, x + 5, y - size * 2.2, width - 10, size * 2.6, size * 0.24);
      ctx.fill();
      if (d === low || isTarget) {
        // The frame says: this one first.
        const pulse = reduced ? 1 : 0.65 + 0.35 * Math.sin(clock / 140);
        ctx.save();
        ctx.shadowColor = isTarget ? theme.accent : theme.text;
        ctx.shadowBlur = 16;
        ctx.globalAlpha = isTarget ? 1 : pulse;
        ctx.strokeStyle = isTarget ? theme.accent : theme.text;
        ctx.lineWidth = isTarget ? 3 : 2;
        roundRect(ctx, x - 4, y - 5, width + 8, size + 15, size * 0.3);
        ctx.stroke();
        ctx.restore();
      }
      for (let i = 0; i < d.text.length; i++) {
        const ch = d.cs ? d.text[i] : d.text[i].toUpperCase();
        const color = d.gold ? theme.gold : colorOf(d.text[i]);
        const typed = i < d.typed;
        const next = i === d.typed && (isTarget || (d === low && d.typed === 0));
        const bob = reduced || typed ? 0 : Math.sin(clock / 260 + d.id * 1.7 + i * 0.7) * 1.5;
        const sprite = cap(ch, color, size - 2, typed ? "down" : "up");
        blit(sprite, x + i * size + 1, y + bob - (next && !reduced ? 2 + 2 * Math.sin(clock / 110) : 0), size - 2);
      }
    }
  }

  function drawKeyboard(hint) {
    const rows = [...keyboardRows(layoutId)];
    const offsets = [0, 0.5, 0.8, 1.3];
    const span = Math.max(...rows.map((r, i) => offsets[i] + [...r].length));
    const x0 = Math.round((w - span * (kb.key + kb.gap)) / 2);
    const want = hint ? hint.toLowerCase() : null;
    ctx.fillStyle = `${theme.panel}cc`;
    roundRect(ctx, x0 - 14, kb.top - 2, span * (kb.key + kb.gap) + 28 - kb.gap, kb.height + 4, 16);
    ctx.fill();
    rows.forEach((row, r) => {
      [...row].forEach((ch, i) => {
        const x = x0 + (offsets[r] + i) * (kb.key + kb.gap);
        const y = kb.top + 8 + r * (kb.key + kb.gap);
        const color = colorOf(ch);
        const since = clock - (pressed.get(ch) ?? -1e9);
        const down = since < 130;
        const isHint = want === ch;
        if (down) blit(cap(ch.toUpperCase(), color, kb.key, "flat"), x, y + 2, kb.key);
        else {
          if (isHint) blit(cap(ch.toUpperCase(), color, kb.key, "flat"), x, y, kb.key);
          else blit(cap(ch.toUpperCase(), mix(color, theme.panel, theme.dark ? 0.74 : 0.5), kb.key, "flat", theme.dark ? lighter(color, 0.45) : darker(color, 0.55)), x, y, kb.key);
          if (isHint) {
            ctx.save();
            ctx.shadowColor = color;
            ctx.shadowBlur = 14;
            ctx.strokeStyle = theme.text;
            ctx.globalAlpha = reduced ? 1 : 0.6 + 0.4 * Math.sin(clock / 150);
            ctx.lineWidth = 2;
            roundRect(ctx, x - 1, y - 1, kb.key + 2, kb.key + 2, kb.key * 0.26);
            ctx.stroke();
            ctx.restore();
          }
        }
      });
    });
    // The space bar
    const sw = (kb.key + kb.gap) * 5.5;
    const sx = Math.round(w / 2 - sw / 2);
    const sy = kb.top + 8 + 4 * (kb.key + kb.gap);
    const spaceDown = clock - (pressed.get(" ") ?? -1e9) < 130;
    ctx.fillStyle = want === " " || spaceDown ? theme.neutral : mix(theme.neutral, theme.panel, theme.dark ? 0.72 : 0.45);
    roundRect(ctx, sx, sy + (spaceDown ? 2 : 0), sw, Math.round(kb.key * 0.62), 8);
    ctx.fill();
  }

  function drawEffects(sec) {
    particles = particles.filter((p) => (p.age += sec) < p.life);
    for (const p of particles) {
      p.vy += 1300 * sec;
      p.x += p.vx * sec;
      p.y += p.vy * sec;
      const alpha = Math.min(1, 2.2 * (1 - p.age / p.life));
      ctx.globalAlpha = alpha;
      if (p.spark) {
        ctx.fillStyle = p.spark;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * (1 - p.age / p.life), 0, Math.PI * 2);
        ctx.fill();
      } else {
        p.rot += p.vr * sec;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        blit(p.sprite, -p.size / 2, -p.size / 2, p.size);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    floats = floats.filter((f) => (f.age += sec) < 0.9);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const f of floats) {
      ctx.globalAlpha = Math.min(1, 2 * (1 - f.age / 0.9));
      ctx.fillStyle = f.color;
      ctx.font = `700 ${Math.round(cell * 0.55)}px ${DISPLAY}`;
      ctx.fillText(f.text, f.x, f.y - 10 - f.age * 60);
    }
    ctx.globalAlpha = 1;
    if (banner) {
      banner.age += sec;
      const life = 1.5;
      if (banner.age >= life) banner = null;
      else {
        const inOut = Math.min(1, banner.age / 0.15, (life - banner.age) / 0.35);
        const scale = reduced ? 1 : 0.85 + 0.15 * Math.min(1, banner.age / 0.15);
        ctx.save();
        ctx.globalAlpha = inOut;
        ctx.translate(w / 2, top + (ground - top) * 0.36);
        ctx.scale(scale, scale);
        ctx.shadowColor = theme.accent;
        ctx.shadowBlur = 24;
        ctx.fillStyle = theme.text;
        ctx.font = `700 ${Math.round(Math.min(72, w / 9))}px ${DISPLAY}`;
        if (banner.text) ctx.fillText(banner.text, 0, 0);
        if (banner.sub) {
          ctx.shadowColor = theme.gold;
          ctx.fillStyle = theme.gold;
          ctx.font = `700 ${Math.round(Math.min(40, w / 16))}px ${DISPLAY}`;
          ctx.fillText(banner.sub, 0, banner.text ? Math.min(64, w / 10) : 0);
        }
        ctx.restore();
      }
    }
  }

  /**
   * One frame. `s` is the rain (or null, for the sprint: then only the background and the keyboard are drawn);
   * `hint` is the character to light up on the keyboard, or null.
   */
  function draw(s, dt, hint = null) {
    const sec = dt / 1000;
    clock += dt;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // The canvas is see-through: the page's background is behind it, so there is no seam around the board.
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    if (shake > 0) {
      ctx.translate((Math.random() - 0.5) * shake * 34, (Math.random() - 0.5) * shake * 34);
      shake = Math.max(0, shake - sec);
    }
    if (s) {
      drawGround(s);
      drawDrops(s);
    }
    if (kb) drawKeyboard(hint);
    drawEffects(sec);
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
    /** A key went down: light it on the keyboard (used for the sprint, where there are no drops). */
    press: (ch) => pressed.set(ch.toLowerCase(), clock),
    setTheme(id) {
      theme = THEMES[id] ?? THEMES[DEFAULT_THEME];
      sprites.clear();
      return theme;
    },
    setLayout(id) {
      layoutId = id;
    },
    reset() {
      particles = [];
      floats = [];
      banner = null;
      shake = 0;
      flash = 0;
      pressed.clear();
    },
    /** How much of the bottom the keyboard takes (CSS pixels), so the page can keep clear of it. */
    get keyboardHeight() {
      return kb ? kb.height + 12 : 0;
    },
    get cols() {
      return cols;
    },
  };
}
