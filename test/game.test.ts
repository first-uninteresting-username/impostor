import { expect, test } from "bun:test";
import { Room, RULES } from "../src/game";
import { ALL_CATEGORIES } from "../src/categories";
import { WORDS } from "../src/words";

function started(n = 4) {
  const room = new Room("TEST");
  for (let i = 0; i < n; i++) room.join(`p${i}`, `P${i}`);
  room.start("p0");
  const r = room.round!;
  return { room, r, imp: r.impostor, crew: r.active.filter((id) => id !== r.impostor) };
}
const score = (room: Room, id: string) => room.players.find((p) => p.id === id)!.score;

test("nobody can learn a secret before the results", () => {
  for (let i = 0; i < 50; i++) {
    const { room, r, crew, imp } = started();
    room.join("late", "Late");
    const check = () => {
      for (const id of [imp, "late"]) {
        const { settings, ...v } = room.view(id);
        expect(JSON.stringify({ ...v, round: { ...v.round, category: null } })).not.toContain(`"${r.word}"`);
      }
      expect(room.view(imp).round!.category).toBe(r.category);
      expect(room.view("late").round!.category).toBeNull();
      for (const c of crew) expect(room.view(c).round).toMatchObject({ word: r.word, isImpostor: false, result: null });
    };
    check(); expect(room.view(crew[0]!).round!.caught).toBeNull();
    room.openVote(room.host!); check(); expect(room.view(crew[0]!).round!.caught).toBeNull();
    room.settings.showCategory = false;
    expect(room.view(imp).round!.category).toBeNull();
  }
});

test("caught impostor: voters score unless the guess is right", () => {
  for (const right of [true, false]) {
    const { room, crew, imp } = started();
    expect(() => room.openVote("p1")).toThrow("gospodarz");
    room.openVote("p0");
    room.vote(imp, crew[0]!);
    for (const c of crew) room.vote(c, imp);
    expect(room.phase).toBe("guess");
    expect(() => room.judge(imp, true)).toThrow("zna hasło");
    room.judge(crew[1]!, right);
    expect(score(room, imp)).toBe(right ? 2 : 0);
    expect(score(room, crew[0]!)).toBe(right ? 0 : 1);
  }
});

test("a tie is an escape, and the host can close the vote early", () => {
  const { room, r, crew, imp } = started();
  room.openVote("p0");
  room.vote(crew[0]!, imp); room.vote(imp, crew[0]!);
  expect(room.phase).toBe("vote");
  room.closeVote("p0");
  expect(r.outcome).toBe("escaped");
  expect(score(room, imp)).toBe(2);
});

test("leaving mid-round", () => {
  const a = started(); a.room.leave(a.imp);
  expect(a.r.outcome).toBe("impostor-left");
  const b = started(); b.room.leave(b.crew[0]!);
  expect(b.room.phase).toBe("talk");
  expect(b.r.starter).not.toBe(b.crew[0]!);
  b.room.leave(b.crew[1]!);
  expect(b.r.outcome).toBe("too-few");
});

test("a locked phone keeps its seat, and hosting moves to a phone that is on", () => {
  const { room } = started();
  room.setConnected("p0", false, 0);
  expect(room.host).toBe("p1");
  expect(room.expired(RULES.seatMs - 1)).toEqual([]);
  expect(room.expired(RULES.seatMs)).toEqual(["p0"]);
  room.setConnected("p0", true, 0);
  expect(room.host).toBe("p0");
});

test("the host picks categories", () => {
  const room = new Room("TEST");
  for (const id of ["a", "b", "c"]) room.join(id, id);
  expect(() => room.configure("b", { categories: ["Sport"] })).toThrow("gospodarz");
  expect(() => room.configure("a", { categories: ["bzdura" as never] })).toThrow("kategorię");
  room.configure("a", { categories: ["Sport"] });
  const seen = new Set<string>();
  for (let i = 0; i < 25; i++) {
    room.start("a");
    expect(room.round!.category).toBe("Sport");
    if (i < 20) { expect(seen.has(room.round!.word)).toBe(false); seen.add(room.round!.word); }
    room.openVote("a"); room.closeVote("a");
  }
});

test("every category has 20 different words", () => {
  for (const c of ALL_CATEGORIES) expect(new Set(WORDS[c]).size).toBe(20);
});

test("an unaware impostor sees exactly what the others see, until caught", () => {
  for (let i = 0; i < 100; i++) {
    const room = new Room("TEST");
    for (let n = 0; n < 4; n++) room.join(`p${n}`, `P${n}`);
    room.configure("p0", { mode: "unaware", showCategory: false });
    room.start("p0");
    const r = room.round!, imp = r.impostor, crew = r.active.filter((id) => id !== imp);
    expect(WORDS[r.category]).toContain(r.decoy!);
    expect(r.decoy).not.toBe(r.word);
    const same = () => {
      expect(room.view(imp).round).toEqual({ ...room.view(crew[0]!).round!, word: r.decoy });
      // The others' phones must not reveal that a second word exists.
      expect(JSON.stringify(room.view(crew[0]!))).not.toContain(`"${r.decoy}"`);
    };
    same(); room.openVote("p0"); same();
    for (const c of crew) room.vote(c, imp);
    room.vote(imp, crew[0]!);
    expect(room.view(imp).round).toMatchObject({ isImpostor: true, word: null });
    room.judge(crew[0]!, false);
    expect(room.view(imp).round!.result!.decoy).toBe(r.decoy);
  }
});
