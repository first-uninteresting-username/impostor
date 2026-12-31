import { expect, test } from "bun:test";
import { Room, RULES } from "../src/game";
import { ALL_CATEGORIES } from "../src/categories";
import { PALETTE, parseHex, textOn } from "../src/colors";
import { WORDS } from "../src/words";
import { WORDS_EN } from "../src/words.en";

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

test("scoring: every vote counts on its own", () => {
  for (const right of [true, false]) {
    const { room, r, crew, imp } = started(5);
    expect(() => room.openVote("p1")).toThrow("gospodarz");
    room.openVote("p0");
    room.vote(imp, crew[0]!);
    room.vote(crew[0]!, crew[1]!);
    for (const c of crew.slice(1)) room.vote(c, imp);
    expect(room.phase).toBe("guess");
    expect(() => room.judge(imp, true)).toThrow("zna hasło");
    room.judge(crew[1]!, right);
    expect(crew.map((c) => score(room, c))).toEqual([0, 3, 3, 3]);
    expect(score(room, imp)).toBe(right ? 4 : 1); // one fooled voter, and the guess
    expect(r.gained.get(imp)).toBe(right ? 4 : 1);
  }
});

test("a tie is an escape, but a correct vote still scores; the host can close the vote early", () => {
  const { room, r, crew, imp } = started();
  room.openVote("p0");
  room.vote(crew[0]!, imp); room.vote(crew[1]!, crew[0]!);
  expect(room.phase).toBe("vote");
  room.closeVote("p0");
  expect(r.outcome).toBe("escaped");
  expect(score(room, crew[0]!)).toBe(3);
  expect(score(room, imp)).toBe(1);
});

test("exiting doesn't break the round, even for the impostor, and the seat waits", () => {
  const { room, r, crew, imp } = started();
  room.exit(imp, 0); room.exit(crew[0]!, 0);
  expect(room.phase).toBe("talk");
  const host = room.host!;
  expect([imp, crew[0]]).not.toContain(host);
  room.openVote(host);
  room.vote(crew[1]!, imp);
  expect(room.phase).toBe("vote");
  room.vote(crew[2]!, imp); // nobody waits for the two who left
  expect(room.phase).toBe("guess");
  room.setConnected(imp, true, 0);
  expect(room.view(imp).round!.isImpostor).toBe(true);
  room.judge(crew[1]!, false);
  expect(() => { room.exit(imp, 0); room.start(room.host!); }).toThrow("Minimalna");
  room.setConnected(crew[0]!, true, 0);
  room.start(room.host!);
  expect(room.round!.active).not.toContain(imp);
  expect(score(room, crew[1]!)).toBe(3);
  expect(r.outcome).toBe("caught");
});

test("colors: the chosen one, or a free one", () => {
  const room = new Room("TEST"), [first, second] = [PALETTE[0]![0], PALETTE[1]![0]];
  room.join("a", "A"); room.join("b", "B", "#ABCDEF"); room.join("c", "C", "red;}"); 
  expect(room.players.map((p) => p.color)).toEqual([first, "#abcdef", second]);
  room.recolor("a", "123"); room.recolor("b", "url(x)");
  expect(room.players.map((p) => p.color)).toEqual(["#112233", "#abcdef", second]);
  expect([parseHex(" #FFF "), parseHex("12345"), parseHex(7), parseHex("")]).toEqual(["#ffffff", null, null, null]);
  expect([textOn("#fafafa"), textOn("#212121"), textOn("#fbc02d")]).toEqual(["#000", "#fff", "#000"]);
  expect(new Set(PALETTE.map(([hex]) => hex)).size).toBe(PALETTE.length);
  expect(PALETTE.every(([hex]) => parseHex(hex) === hex)).toBe(true);
});

test("a saved room continues exactly where it was", () => {
  const { room, r, crew, imp } = started();
  room.openVote("p0"); room.vote(crew[0]!, imp); room.exit(crew[1]!, 5);
  const back = Room.restore(JSON.parse(JSON.stringify(room)), Math.random, 9);
  expect(back.players.map((p) => p.goneSince).sort()).toEqual([5, 9, 9, 9]);
  for (const p of room.players) back.setConnected(p.id, true, 9), room.setConnected(p.id, true, 9);
  for (const p of room.players) expect(back.view(p.id)).toEqual(room.view(p.id));
  for (const id of [...crew.slice(1)]) back.vote(id, imp);
  back.vote(imp, crew[0]!);
  back.judge(crew[0]!, true);
  expect(score(back, crew[0]!)).toBe(3);
  expect(JSON.parse(JSON.stringify(back)).used).toEqual([r.word]);
});

test("removing a player mid-round", () => {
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
  for (const c of ALL_CATEGORIES) for (const words of [WORDS, WORDS_EN]) expect(new Set(words[c]).size).toBe(20);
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

function textRoom(mode: "classic" | "unaware", n = 4) {
  const room = new Room("TEST");
  for (let i = 0; i < n; i++) room.join(`p${i}`, `P${i}`);
  room.configure("p0", { text: true, mode });
  room.start("p0");
  return { room, r: room.round! };
}

test("text mode: clues in turn, skipping, and absent players", () => {
  const { room, r } = textRoom("unaware");
  expect(r.turns.length).toBe(8);
  expect(r.turns[0]).toBe(r.starter);
  const [a, b, c] = r.turns as [string, string, string];
  expect(() => room.clue(b, "hej")).toThrow("kolej");
  expect(() => room.clue(a, "dwa słowa")).toThrow("jedno słowo");
  room.clue(a, "żółw");
  expect(() => room.clue(b, "ZOLW")).toThrow("już padło");
  room.exit(b, 0);
  expect(r.turns[0]).toBe(c);
  room.skipClue(room.host!);
  expect(r.clues.map((x) => x.text)).toEqual(["żółw", null, null]);
  expect(room.view(a).round!.turn).toBe(r.turns[0]!);
});

test("text mode: a refused clue never tells the impostor anything", () => {
  for (const mode of ["classic", "unaware"] as const) for (let i = 0; i < 60; i++) {
    const { room, r } = textRoom(mode, 7);
    if (/[^\p{L}]/u.test(r.word + (r.decoy ?? ""))) continue;
    while (r.turns[0] !== r.impostor) { expect(() => room.clue(r.turns[0]!, r.word)).toThrow("z karty"); room.skipClue("p0"); }
    if (r.decoy) expect(() => room.clue(r.impostor, r.decoy!)).toThrow("z karty");
    if (!r.decoy || !r.word.includes(r.decoy)) room.clue(r.impostor, r.word);
  }
});

test("text mode: one written guess, and chat only when it is on", () => {
  const { room, r } = textRoom("classic");
  room.say("p1", " hej ");
  expect(room.view("p2").chat).toEqual([{ id: "p1", name: "P1", text: "hej" }]);
  room.openVote("p0");
  for (const id of r.active) room.vote(id, id === r.impostor ? r.active.find((x) => x !== id)! : r.impostor);
  const other = r.active.find((x) => x !== r.impostor)!;
  expect(() => room.writeGuess(other, "x")).toThrow("tylko impostor");
  room.writeGuess(r.impostor, "kot");
  expect(() => room.writeGuess(r.impostor, "pies")).toThrow("jedną");
  expect(room.view(other).round!.guess).toBe("kot");
  const plain = new Room("X"); plain.join("a", "A"); plain.say("a", "hej");
  expect(plain.chat).toEqual([]);
});

test("English words, and saved games from before there was a choice", () => {
  const { room } = started();
  const old = JSON.parse(JSON.stringify(room));
  delete old.settings.language;
  expect(Room.restore(old, Math.random, 0).settings.language).toBe("pl");
  const en = new Room("EN");
  for (const id of ["a", "b", "c"]) en.join(id, id);
  en.configure("a", { language: "en", mode: "unaware" });
  en.configure("a", { language: "xx" as never });
  en.start("a");
  const r = en.round!;
  expect(WORDS_EN[r.category]).toContain(r.word);
  expect(WORDS_EN[r.category]).toContain(r.decoy!);
});
