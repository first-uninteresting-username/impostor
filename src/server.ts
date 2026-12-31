import type { ServerWebSocket } from "bun";
import index from "../web/index.html";
import { Room, RuleError, type View } from "./game";
import { Store } from "./store";

export type ServerMessage =
  | { t: "welcome"; token: string }
  | { t: "state"; room: View | null; resume?: { code: string; roundNo: number } | null }
  | { t: "pong" }
  | { t: "error"; message: string };

type Session = { id: string; token: string; room: Room | null; last: Room | null; ws: ServerWebSocket<Data> | null; lastSeen: number };
type Data = { session: Session | null; budget: number; refilled: number };

const MAX_ROOMS = 2_000;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ"; // no I, L or O
const rooms = new Map<string, Room>();
const sessions = new Map<string, Session>(); // by token
const byId = new Map<string, Session>();

const store = new Store(process.env.DB_PATH ?? "impostor.db");
const secureRandom = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;
const send = (ws: ServerWebSocket<Data> | null, m: ServerMessage) => { ws?.send(JSON.stringify(m)); };

/** Every change to a room ends here, so this is also where it is saved. */
function broadcast(room: Room) {
  store.saveRoom(room);
  for (const p of room.players) {
    const s = byId.get(p.id);
    if (s?.room === room) send(s.ws, { t: "state", room: room.view(p.id) });
  }
}
function createRoom() {
  if (rooms.size >= MAX_ROOMS) throw new RuleError("Serwer jest pełny, spróbuj za chwilę");
  let code: string; // the invite link is the only way in, so it must not be guessable
  do code = Array.from({ length: 10 }, () => ALPHABET[Math.floor(secureRandom() * ALPHABET.length)]).join("");
  while (rooms.has(code));
  const room = new Room(code, secureRandom);
  rooms.set(code, room);
  return room;
}

/** The room this player left but can still return to. */
const seat = (s: Session) => (s.last && rooms.get(s.last.code) === s.last && s.last.has(s.id) ? s.last : null);

function saveSession(s: Session) {
  if (s.room || seat(s)) store.saveSession({ token: s.token, id: s.id, room: s.room?.code ?? null, last: s.last?.code ?? null });
  else store.deleteSession(s.token);
}

function sendHome(s: Session) {
  const last = seat(s);
  send(s.ws, { t: "state", room: null, resume: last && { code: last.code, roundNo: last.roundNo } });
}

function enter(s: Session, room: Room) {
  if (s.room && s.room !== room) exit(s);
  s.room = s.last = room;
  room.setConnected(s.id, true, Date.now());
  broadcast(room);
  saveSession(s);
}

function exit(s: Session) {
  const room = s.room;
  if (!room) return;
  s.room = null;
  room.exit(s.id, Date.now());
  broadcast(room);
  saveSession(s);
}

/** Takes the seat away for good. */
function remove(room: Room, id: string) {
  room.leave(id);
  const s = byId.get(id);
  if (s?.room === room) { s.room = null; sendHome(s); }
  if (room.players.length) broadcast(room);
  else { rooms.delete(room.code); store.deleteRoom(room.code); }
  if (s) saveSession(s);
}

const str = (x: unknown) => (typeof x === "string" ? x : "");

function handle(ws: ServerWebSocket<Data>, m: Record<string, unknown>) {
  const now = Date.now();
  if (m.t === "hello") {
    if (ws.data.session) return;
    let s = sessions.get(str(m.token));
    if (!s) {
      s = { id: crypto.randomUUID(), token: crypto.randomUUID(), room: null, last: null, ws: null, lastSeen: now };
      sessions.set(s.token, s);
      byId.set(s.id, s);
    }
    const old = s.ws;
    s.ws = ws;
    ws.data.session = s;
    old?.close(4000, "replaced");
    send(ws, { t: "welcome", token: s.token });
    // The page can ask for a room by its link: go back to a seat there, or offer to join.
    const asked = rooms.get(str(m.code).toUpperCase());
    if (asked?.has(s.id)) return enter(s, asked);
    if (asked && s.room) exit(s);
    if (s.room) return enter(s, s.room);
    return sendHome(s);
  }
  if (m.t === "ping") return send(ws, { t: "pong" });
  const s = ws.data.session;
  if (!s) return;

  if (m.t === "resume") {
    const last = seat(s);
    if (last) return enter(s, last);
    sendHome(s);
    throw new RuleError("Tego pokoju już nie ma");
  }
  if (m.t === "create" || m.t === "join") {
    const name = str(m.name).replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 14);
    if (!name) throw new RuleError("Najpierw wpisz swój nick");
    let room: Room | undefined;
    if (m.t === "join") {
      room = rooms.get(str(m.code).trim().toUpperCase());
      if (!room) throw new RuleError("Tego pokoju już nie ma");
      if (room.has(s.id)) return enter(s, room);
      if (room.full) throw new RuleError("Ten pokój jest pełny");
    }
    if (!room) {
      room = createRoom();
      if (m.lang === "en") room.settings.language = "en";
    }
    room.join(s.id, name, m.color);
    return enter(s, room);
  }
  if (m.t === "leave") { exit(s); return sendHome(s); }

  const room = s.room;
  if (!room) return;
  switch (m.t) {
    case "color": room.recolor(s.id, m.color); break;
    case "start": room.start(s.id); break;
    case "settings": room.configure(s.id, { mode: m.mode as never, language: m.language as never, text: m.text as boolean, showCategory: m.showCategory as boolean, lastGuess: m.lastGuess as boolean, categories: m.categories as never }); break;
    case "clue": room.clue(s.id, str(m.text)); break;
    case "skipClue": room.skipClue(s.id); break;
    case "chat": room.say(s.id, str(m.text)); break;
    case "guess": room.writeGuess(s.id, str(m.text)); break;
    case "openVote": room.openVote(s.id); break;
    case "vote": room.vote(s.id, str(m.target)); break;
    case "closeVote": room.closeVote(s.id); break;
    case "judge": room.judge(s.id, m.correct === true); break;
    case "kick": {
      const id = str(m.target), ws = byId.get(id)?.room === room ? byId.get(id)!.ws : null;
      if (room.host !== s.id || id === s.id || !room.has(id)) return;
      remove(room, id);
      return send(ws, { t: "error", message: "Gospodarz usunął cię z pokoju" });
    }
    default: return;
  }
  broadcast(room);
}

{
  const now = Date.now(), saved = store.load(secureRandom, now);
  for (const room of saved.rooms) rooms.set(room.code, room);
  for (const { token, id, room, last } of saved.sessions) {
    const at = (code: string | null) => { const r = code ? rooms.get(code) : undefined; return r?.has(id) ? r : null; };
    const s: Session = { id, token, room: at(room), last: at(last), ws: null, lastSeen: now };
    sessions.set(token, s);
    byId.set(id, s);
  }
  if (rooms.size) console.log(`Restored rooms: ${rooms.size}`);
}

// In the built server the page is a list of files, which we serve ourselves to control caching. Without this, a phone
// can keep an old page after an update, and the scripts that page asks for no longer exist.
type Built = { index: string; files?: { path: string; headers: Record<string, string> }[] };
const built = index as unknown as Built;
const file = (path: string, headers: Record<string, string>) => () => new Response(Bun.file(`${import.meta.dir}/${path}`), { headers });
const page = built.files ? file(built.index, { "content-type": "text/html;charset=utf-8", "cache-control": "no-cache" }) : index;
const assets = Object.fromEntries((built.files ?? []).filter((f) => f.path !== built.index).map((f) =>
  [f.path.slice(1), file(f.path, { ...f.headers, "cache-control": "public, max-age=31536000, immutable" })]));

const server = Bun.serve<Data>({
  port: Number(process.env.PORT ?? 3000),
  development: process.env.NODE_ENV !== "production",
  routes: {
    ...assets,
    "/": page,
    "/r/:code": page,
    "/healthz": () => new Response("ok"),
    "/ws": (req, server) =>
      server.upgrade(req, { data: { session: null, budget: 20, refilled: Date.now() } })
        ? undefined
        : new Response("WebSocket only", { status: 426 }),
  },
  fetch: () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } }),
  websocket: {
    maxPayloadLength: 2_048,
    idleTimeout: 30,
    message(ws, raw) {
      // 20-message burst, 5 a second after that
      const now = Date.now(), d = ws.data;
      d.budget = Math.min(20, d.budget + ((now - d.refilled) / 1000) * 5);
      d.refilled = now;
      if (d.budget < 1) return send(ws, { t: "error", message: "Zwolnij trochę" });
      d.budget--;
      let m: unknown;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (!m || typeof m !== "object") return;
      try { handle(ws, m as Record<string, unknown>); }
      catch (e) {
        if (!(e instanceof RuleError)) console.error(e);
        send(ws, { t: "error", message: e instanceof RuleError ? e.message : "Coś poszło nie tak" });
      }
    },
    close(ws) {
      const s = ws.data.session;
      if (!s || s.ws !== ws) return; // replaced by a newer connection
      s.ws = null;
      s.lastSeen = Date.now();
      if (s.room) { s.room.setConnected(s.id, false, s.lastSeen); broadcast(s.room); }
    },
  },
});

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) for (const id of room.expired(now)) remove(room, id);
  for (const s of sessions.values())
    if (!s.ws && !s.room && !seat(s) && now - s.lastSeen > 60_000) { sessions.delete(s.token); byId.delete(s.id); store.deleteSession(s.token); }
}, 500);

// Everything is already saved; closing only tidies up the database files.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => { store.close(); process.exit(0); });

console.log(`Impostor on ${server.url}`);
