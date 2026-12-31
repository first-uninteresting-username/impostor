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
  room: any = null; resume: any = null; token = ""; errors: string[] = []; ws: WebSocket;
  constructor(token = "", code = "") {
    this.ws = new WebSocket(`ws://localhost:${PORT}/ws`);
    this.ws.onopen = () => this.send({ t: "hello", token, code });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.t === "welcome") this.token = m.token;
      if (m.t === "state") { this.room = m.room; this.resume = m.resume; }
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

test("invite code, join, play, reconnect to the same seat, kick", async () => {
  const [host, a, b, c] = await clients(4);
  host!.send({ t: "create", name: "Sam" });
  await until(() => host!.room);
  expect(host!.room.code).toMatch(/^[A-Z]{10}$/);
  a!.send({ t: "join", code: "????", name: "A" });
  await until(() => a!.errors.length === 1);
  for (const x of [a!, b!, c!]) { x.send({ t: "join", code: host!.room.code, name: "Sam" }); await until(() => x.room); }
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

test("leaving and coming back: button, reopened browser, invite link, other room", async () => {
  const [a, b, c] = await clients(3);
  a!.send({ t: "create", name: "A", color: 4 });
  await until(() => a!.room);
  const code = a!.room.code;
  for (const x of [b!, c!]) { x.send({ t: "join", code, name: "X" }); await until(() => x.room); }
  a!.send({ t: "start" });
  await until(() => b!.room.phase === "talk");
  const card = b!.room.round;

  b!.send({ t: "leave" });
  await until(() => b!.room === null && b!.resume?.code === code);
  await until(() => a!.room.players[1].out);
  expect(a!.room.phase).toBe("talk");
  b!.send({ t: "resume" });
  await until(() => b!.room);
  expect(b!.room.round).toEqual(card);

  b!.send({ t: "leave" });
  await until(() => b!.room === null);
  b!.ws.close();
  const home = new Client(b!.token);
  await until(() => home.resume?.code === code);
  const link = new Client(b!.token, code);
  await until(() => link.room?.round);
  expect(link.room.round).toEqual(card);

  link.send({ t: "create", name: "X" });
  await until(() => link.room?.code !== code);
  expect(a!.room.phase).toBe("talk");
  link.send({ t: "join", code, name: "Someone" });
  await until(() => link.room?.code === code);
  expect(link.room.players.length).toBe(3);
  expect(link.room.round).toEqual(card);
  expect(a!.room.players[0].color).toBe(4);
});
