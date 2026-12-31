import { afterAll, beforeAll, expect, test } from "bun:test";
import { Client, TestServer, until } from "./client";
const server = new TestServer(38217);
const clients = (n: number) => server.clients(n);
beforeAll(() => server.start());
afterAll(() => server.destroy());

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
  const again = new Client(server.port, a!.token);
  await until(() => again.room);
  expect(again.room.you).toBe(before.you);
  expect(again.room.round).toEqual(before.round);
});

test("leaving and coming back: button, reopened browser, invite link, other room", async () => {
  const [a, b, c] = await clients(3);
  a!.send({ t: "create", name: "A", color: "#abc" });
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
  const home = new Client(server.port, b!.token);
  await until(() => home.resume?.code === code);
  const link = new Client(server.port, b!.token, code);
  await until(() => link.room?.round);
  expect(link.room.round).toEqual(card);

  link.send({ t: "create", name: "X" });
  await until(() => link.room?.code !== code);
  expect(a!.room.phase).toBe("talk");
  link.send({ t: "join", code, name: "Someone" });
  await until(() => link.room?.code === code);
  expect(link.room.players.length).toBe(3);
  expect(link.room.round).toEqual(card);
  expect(a!.room.players[0].color).toBe("#aabbcc");
});
