// The account side: login (Trygwe), Keysmash Plus and what Plus stores (worker/ in this repository).
// The game itself never needs any of it: when the API is not there, everything here answers "no".

async function call(method, path, body) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!(res.headers.get("content-type") ?? "").includes("application/json")) throw new ApiError(res.status, "no_api");
  const data = await res.json();
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "error");
  return data;
}

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export const api = {
  /** Who is logged in, or `{ available: false }` when there is no API (a preview site, a local file server). */
  async me() {
    try {
      return { available: true, ...(await call("GET", "/api/me")) };
    } catch {
      return { available: false, user: null, plus: "off" };
    }
  },
  login: (returnTo = "/") => {
    location.href = `/auth/login?return=${encodeURIComponent(returnTo)}`;
  },
  logout: () => call("POST", "/auth/logout", {}),
  deleteAccount: () => call("DELETE", "/api/me", {}),
  checkout: () => call("POST", "/api/plus/checkout", {}),
  confirm: (session) => call("GET", `/api/plus/confirm?session=${encodeURIComponent(session)}`),
  saveRun: (run) => call("POST", "/api/runs", run),
  runs: (limit = 50) => call("GET", `/api/runs?limit=${limit}`),
  stats: (layout) => call("GET", `/api/stats?layout=${encodeURIComponent(layout)}`),
  packs: () => call("GET", "/api/packs"),
  pack: (id) => call("GET", `/api/packs/${encodeURIComponent(id)}`),
  savePack: (pack, id) => (id ? call("PUT", `/api/packs/${encodeURIComponent(id)}`, pack) : call("POST", "/api/packs", pack)),
  deletePack: (id) => call("DELETE", `/api/packs/${encodeURIComponent(id)}`, {}),
  daily: () => call("GET", "/api/daily"),
  saveDaily: (result) => call("POST", "/api/daily", result),
  /**
   * A top list: `{ board, rows: [{ rank, nick, plus, score, wpm, accuracy }], total, me, would }`. `nick` asks where
   * that player stands (`me`), `score` where such a result would stand (`would`). Needs no account.
   */
  top: (board, { nick, score } = {}) =>
    call("GET", `/api/top?board=${encodeURIComponent(board)}${nick ? `&nick=${encodeURIComponent(nick)}` : ""}${score === undefined ? "" : `&score=${Math.round(score)}`}`),
  /** A finished run for the lists: `{ run }`. Only sent for an account that chose a nickname. */
  saveTop: (body) => call("POST", "/api/top", body),
  /** Chooses the nickname the account is shown under on the lists (`nick: null` takes it away): `{ nick }`. */
  setNick: (body) => call("POST", "/api/nick", body),
};

/** The seed of the day's challenge: FNV-1a (32 bits) over "keysmash-daily:YYYY-MM-DD", as the server computes it (worker/, data.rs). */
export function dailySeed(day) {
  let h = 0x811c9dc5;
  for (const c of `keysmash-daily:${day}`) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
