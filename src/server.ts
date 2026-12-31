import type { ServerWebSocket } from "bun";
import index from "../web/index.html";
import { Room, RuleError, type Lobby, type View } from "./game";

export type ServerMessage =
  | { t: "welcome"; token: string }
  | { t: "state"; room: View | null }
  | { t: "lobbies"; lobbies: Lobby[] }
  | { t: "error"; message: string };

type Session = { id: string; token: string; room: Room | null; ws: ServerWebSocket<Data> | null; lastSeen: number };
type Data = { session: Session | null; budget: number; refilled: number };

const MAX_ROOMS = 2_000;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ"; // no I, L or O
const rooms = new Map<string, Room>();
const sessions = new Map<string, Session>(); // by token
const byId = new Map<string, Session>();

const secureRandom = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;
const send = (ws: ServerWebSocket<Data> | null, m: ServerMessage) => { ws?.send(JSON.stringify(m)); };

function broadcast(room: Room) {
  for (const p of room.players) send(byId.get(p.id)?.ws ?? null, { t: "state", room: room.view(p.id) });
}
function createRoom() {
  if (rooms.size >= MAX_ROOMS) throw new RuleError("Serwer jest pełny, spróbuj za chwilę");
  let code: string;
  do code = Array.from({ length: 4 }, () => ALPHABET[Math.floor(secureRandom() * ALPHABET.length)]).join("");
  while (rooms.has(code));
  const room = new Room(code, secureRandom);
  rooms.set(code, room);
  return room;
}

/** Rooms with at least one phone awake; waiting ones first. */
function openRooms() {
  return [...rooms.values()].filter((r) => !r.full && r.awake)
    .sort((a, b) => Number(b.between) - Number(a.between) || b.players.length - a.players.length);
}
const lobbyList = (): ServerMessage => ({ t: "lobbies", lobbies: openRooms().slice(0, 30).map((r) => r.summary()) });

function sendHome(s: Session) {
  send(s.ws, { t: "state", room: null });
  send(s.ws, lobbyList());
}

function leave(s: Session) {
  const room = s.room;
  if (!room) return;
  s.room = null;
  room.leave(s.id);
  if (room.players.length) broadcast(room);
  else rooms.delete(room.code);
}

const str = (x: unknown) => (typeof x === "string" ? x : "");

function handle(ws: ServerWebSocket<Data>, m: Record<string, unknown>) {
  const now = Date.now();
  if (m.t === "hello") {
    if (ws.data.session) return;
    let s = sessions.get(str(m.token));
    if (!s) {
      s = { id: crypto.randomUUID(), token: crypto.randomUUID(), room: null, ws: null, lastSeen: now };
      sessions.set(s.token, s);
      byId.set(s.id, s);
    }
    const old = s.ws;
    s.ws = ws;
    ws.data.session = s;
    old?.close(4000, "replaced");
    send(ws, { t: "welcome", token: s.token });
    if (s.room) { s.room.setConnected(s.id, true, now); broadcast(s.room); }
    else sendHome(s);
    return;
  }
  const s = ws.data.session;
  if (!s) return;

  if (m.t === "create" || m.t === "join") {
    const name = str(m.name).replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 14);
    if (!name) throw new RuleError("Najpierw wpisz swój nick");
    let room: Room | undefined;
    if (m.t === "join") {
      room = rooms.get(str(m.code).trim().toUpperCase());
      if (!room) throw new RuleError("Tego pokoju już nie ma");
      if (room === s.room) return;
      if (room.full) throw new RuleError("Ten pokój jest pełny");
    }
    leave(s);
    room ??= createRoom();
    room.join(s.id, name);
    s.room = room;
    return broadcast(room);
  }
  if (m.t === "leave") { leave(s); return sendHome(s); }

  const room = s.room;
  if (!room) return;
  switch (m.t) {
    case "start": room.start(s.id); break;
    case "settings": room.configure(s.id, { showCategory: m.showCategory as boolean, lastGuess: m.lastGuess as boolean, categories: m.categories as never }); break;
    case "openVote": room.openVote(s.id); break;
    case "vote": room.vote(s.id, str(m.target)); break;
    case "closeVote": room.closeVote(s.id); break;
    case "judge": room.judge(s.id, m.correct === true); break;
    case "kick": {
      const target = byId.get(str(m.target));
      if (room.host !== s.id || !target || target === s || target.room !== room) return;
      leave(target);
      sendHome(target);
      return send(target.ws, { t: "error", message: "Gospodarz usunął cię z pokoju" });
    }
    default: return;
  }
  broadcast(room);
}

const server = Bun.serve<Data>({
  port: Number(process.env.PORT ?? 3000),
  development: process.env.NODE_ENV !== "production",
  routes: {
    "/": index,
    "/r/:code": index,
    "/healthz": () => new Response("ok"),
    "/ws": (req, server) =>
      server.upgrade(req, { data: { session: null, budget: 20, refilled: Date.now() } })
        ? undefined
        : new Response("WebSocket only", { status: 426 }),
  },
  fetch: () => new Response("Not found", { status: 404 }),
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

let lastLobbies = "";
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) for (const id of room.expired(now)) leave(byId.get(id)!);
  const list = lobbyList(), json = JSON.stringify(list);
  if (json !== lastLobbies) {
    lastLobbies = json;
    for (const s of sessions.values()) if (!s.room) send(s.ws, list);
  }
  for (const s of sessions.values())
    if (!s.ws && !s.room && now - s.lastSeen > 60_000) { sessions.delete(s.token); byId.delete(s.id); }
}, 500);

console.log(`Impostor on ${server.url}`);
