import { afterAll, beforeAll, expect, test } from "bun:test";
import { Client, TestServer, until } from "./client";
const server = new TestServer(38218);
beforeAll(() => server.start());
afterAll(() => server.destroy());

test("games survive an update and a crash", async () => {
  let cs = await server.clients(3);
  cs[0]!.send({ t: "create", name: "A", color: "#123456" });
  await until(() => cs[0]!.room);
  const code = cs[0]!.room.code;
  for (const c of cs.slice(1)) { c.send({ t: "join", code, name: "X" }); await until(() => c.room); }
  cs[0]!.send({ t: "settings", text: true });
  cs[0]!.send({ t: "start" });
  await until(() => cs.every((c) => c.room.phase === "talk"));
  cs[2]!.send({ t: "leave" });
  await until(() => cs[0]!.room.players[2].out && cs[2]!.resume);
  cs[0]!.send({ t: "chat", text: "hej" });
  await until(() => cs[1]!.room.chat.length);
  const before = cs.map((c) => c.room);

  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    await server.stop(signal);
    await server.start();
    cs = cs.map((c) => new Client(server.port, c.token));
    await until(() => cs[0]!.room && cs[1]!.room && cs[2]!.resume?.code === code);
    await until(() => !cs[0]!.room.players[1].away);
    await until(() => !cs[1]!.room.players[0].away);
    expect(cs[0]!.room).toEqual(before[0]);
    expect(cs[1]!.room).toEqual(before[1]);
  }
  cs[2]!.send({ t: "resume" });
  await until(() => cs[2]!.room?.phase === "talk");
  cs[0]!.send({ t: "openVote" });
  await until(() => cs[2]!.room.phase === "vote");
});
