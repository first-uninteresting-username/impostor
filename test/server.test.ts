import { afterAll, beforeAll, expect, test } from "bun:test";
const PORT = 38217;
let proc: Bun.Subprocess;
beforeAll(async () => {
  proc = Bun.spawn(["bun", "src/server.ts"], { cwd: `${import.meta.dir}/..`, env: { ...process.env, PORT: String(PORT), NODE_ENV: "production" }, stdout: "ignore" });
  for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${PORT}/healthz`); return; } catch { await Bun.sleep(100); } }
  throw new Error("server did not start");
});
afterAll(() => proc.kill());

class Client {
  room: any = null; lobbies: any[] = []; token = ""; errors: string[] = []; ws: WebSocket;
  constructor(token = "") {
    this.ws = new WebSocket(`ws://localhost:${PORT}/ws`);
    this.ws.onopen = () => this.send({ t: "hello", token });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.t === "welcome") this.token = m.token;
      if (m.t === "state") this.room = m.room;
      if (m.t === "lobbies") this.lobbies = m.lobbies;
      if (m.t === "error") this.errors.push(m.message);
    };
  }
  send(m: object) { this.ws.send(JSON.stringify(m)); }
}
async function until(f: () => unknown) {
  for (let i = 0; i < 200; i++) { if (f()) return; await Bun.sleep(20); }
  throw new Error(`timed out: ${f}`);
}
async function clients(n: number) {
  const cs = Array.from({ length: n }, () => new Client());
  await until(() => cs.every((c) => c.token));
  return cs;
}

test("room list, join, play, reconnect to the same seat, kick", async () => {
  const [host, a, b, c] = await clients(4);
  host!.send({ t: "create", name: "Sam" });
  await until(() => a!.lobbies.length === 1);
  a!.send({ t: "join", code: "????", name: "A" });
  await until(() => a!.errors.length === 1);
  for (const x of [a!, b!, c!]) { x.send({ t: "join", code: a!.lobbies[0].code, name: "Sam" }); await until(() => x.room); }
  await until(() => host!.room.players.length === 4);
  expect(host!.room.players.map((p: any) => p.name)).toEqual(["Sam", "Sam 2", "Sam 3", "Sam 4"]);

  c!.send({ t: "kick", target: a!.room.you });
  host!.send({ t: "kick", target: c!.room.you });
  await until(() => c!.room === null && c!.errors.length);
  await until(() => host!.room.players.length === 3);

  a!.send({ t: "start" });
  await until(() => a!.errors.length === 2);
  host!.send({ t: "start" });
  await until(() => [host, a, b].every((x) => x!.room.phase === "talk"));
  expect([host, a, b].filter((x) => x!.room.round.isImpostor).length).toBe(1);

  const before = a!.room;
  a!.ws.close();
  await until(() => host!.room.players.some((p: any) => p.away));
  const again = new Client(a!.token);
  await until(() => again.room);
  expect(again.room.you).toBe(before.you);
  expect(again.room.round).toEqual(before.round);
});
