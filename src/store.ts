// Keeps running games on disk, so that a restart or an update doesn't end them.
import { Database } from "bun:sqlite";
import { Room } from "./game";

/** Raise this when the saved shape of a room changes: older games are then dropped instead of misread. */
const VERSION = 1;

export type SavedSession = { token: string; id: string; room: string | null; last: string | null };

export class Store {
  private db: Database;

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true });
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("PRAGMA synchronous = NORMAL");
    const { user_version } = this.db.query("PRAGMA user_version").get() as { user_version: number };
    if (user_version !== VERSION) {
      this.db.run("DROP TABLE IF EXISTS rooms");
      this.db.run("DROP TABLE IF EXISTS sessions");
      this.db.run(`PRAGMA user_version = ${VERSION}`);
    }
    this.db.run("CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, state TEXT NOT NULL) STRICT, WITHOUT ROWID");
    this.db.run("CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, id TEXT NOT NULL, room TEXT, last TEXT) STRICT, WITHOUT ROWID");
  }

  /** A full disk must not stop the game: it just won't survive the next restart. */
  private write(sql: string, params: Record<string, string | null>) {
    try { this.db.query(sql).run(params); } catch (e) { console.error("Could not save:", e); }
  }

  saveRoom(room: Room) {
    this.write("INSERT INTO rooms VALUES ($code, $state) ON CONFLICT (code) DO UPDATE SET state = excluded.state", { code: room.code, state: JSON.stringify(room) });
  }
  deleteRoom(code: string) { this.write("DELETE FROM rooms WHERE code = $code", { code }); }

  saveSession(s: SavedSession) {
    this.write("INSERT INTO sessions VALUES ($token, $id, $room, $last) ON CONFLICT (token) DO UPDATE SET room = excluded.room, last = excluded.last", s);
  }
  deleteSession(token: string) { this.write("DELETE FROM sessions WHERE token = $token", { token }); }

  load(random: () => number, now: number) {
    const rooms: Room[] = [];
    for (const { code, state } of this.db.query("SELECT code, state FROM rooms").all() as { code: string; state: string }[]) {
      try { rooms.push(Room.restore(JSON.parse(state), random, now)); }
      catch (e) { console.error(`Dropping unreadable room ${code}:`, e); this.deleteRoom(code); }
    }
    return { rooms, sessions: this.db.query("SELECT token, id, room, last FROM sessions").all() as SavedSession[] };
  }

  close() { this.db.close(); }
}
