// All game rules live here. The game is played out loud, in person: phones deal the cards,
// collect the votes and keep score. No sockets in this file.
import { ALL_CATEGORIES, type Category } from "./categories";
import { PALETTE, parseHex } from "./colors";
import { WORDS } from "./words";
import { WORDS_EN } from "./words.en";

export const RULES = {
  minPlayers: 3,
  maxPlayers: 16,
  /** Suggested rounds of clues before the vote. */
  clueRounds: (players: number) => (players <= 6 ? 2 : 1),
  /** Like Dixit: every vote scores on its own, and nobody's result cancels anyone else's points. */
  points: { correctVote: 3, fooledVoter: 1, impostorGuesses: 3 },
  /** How long a player who left, or whose phone is locked, can come back to the same seat. */
  seatMs: 2 * 60 * 60_000,
};

export type Phase = "lobby" | "talk" | "vote" | "guess" | "results";
/** classic: the impostor knows, and has no word. unaware: they get another word and are not told. */
export type Mode = "classic" | "unaware";
export type Language = "pl" | "en";
const DECK = { pl: WORDS, en: WORDS_EN };

/** text: clues, discussion and the last guess are typed, for players who are away or can't hear well. */
export type Settings = { mode: Mode; /** of the words; each player picks their own language for the page */ language: Language; text: boolean; showCategory: boolean; lastGuess: boolean; categories: Category[] };
export type Outcome = "escaped" | "guessed" | "caught" | "impostor-left" | "too-few";
/** out: left on purpose, so the game doesn't wait for them. goneSince alone: the phone is locked. */
type Player = { id: string; name: string; color: string; score: number; goneSince: number | null; out: boolean };
type Round = {
  category: Category;
  word: string;
  /** The impostor's own word in the unaware mode. */
  decoy: string | null;
  impostor: string;
  impostorName: string;
  starter: string;
  active: string[];
  votes: Map<string, string>;
  gained: Map<string, number>;
  /** Text mode only: whose clue is next, and what was written. */
  turns: string[];
  clues: { id: string; name: string; text: string | null }[];
  guess: string | null;
  outcome: Outcome | null;
};

const norm = (s: string) => s.toLowerCase().replaceAll("ł", "l").normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");

/** A rule was broken; the message is shown to the player. */
export class RuleError extends Error {}

export class Room {
  players: Player[] = [];
  phase: Phase = "lobby";
  round: Round | null = null;
  roundNo = 0;
  chat: { id: string; name: string; text: string }[] = [];
  settings: Settings = { mode: "classic", language: "pl", text: false, showCategory: true, lastGuess: true, categories: ALL_CATEGORIES };
  private used = new Set<string>();

  constructor(readonly code: string, private random: () => number = Math.random) {}

  /** Everything needed to continue after a restart; see store.ts. Includes the secrets. */
  toJSON() {
    const { code, players, phase, roundNo, settings, chat, round: r } = this;
    return { code, players, phase, roundNo, settings, chat, used: [...this.used], round: r && { ...r, votes: [...r.votes], gained: [...r.gained] } };
  }

  static restore(s: ReturnType<Room["toJSON"]>, random: () => number, now: number) {
    const room = new Room(s.code, random);
    room.players = s.players.map((p) => ({ ...p, goneSince: p.goneSince ?? now })); // nobody is connected yet
    room.phase = s.phase;
    room.roundNo = s.roundNo;
    room.settings = { ...room.settings, ...s.settings }; // a saved game may lack newer settings
    room.chat = s.chat;
    room.used = new Set(s.used);
    room.round = s.round && { ...s.round, votes: new Map(s.round.votes), gained: new Map(s.round.gained) };
    return room;
  }

  /** The longest-seated player whose phone is on, so a locked phone never blocks the group. */
  get host() { return (this.players.find((p) => p.goneSince === null) ?? this.players[0])?.id; }
  get full() { return this.players.length >= RULES.maxPlayers; }
  get between() { return this.phase === "lobby" || this.phase === "results"; }
  private pick<T>(xs: T[]): T { return xs[Math.floor(this.random() * xs.length)]!; }
  private name(id: string) { return this.players.find((p) => p.id === id)?.name ?? "?"; }
  private needHost(id: string) { if (id !== this.host) throw new RuleError("To może zrobić tylko gospodarz"); }

  has(id: string) { return this.players.some((p) => p.id === id); }

  join(id: string, wanted: string, color?: unknown) {
    if (this.full) throw new RuleError("Ten pokój jest pełny");
    let name = wanted;
    for (let n = 2; this.players.some((p) => p.name.toLowerCase() === name.toLowerCase()); n++) name = `${wanted} ${n}`;
    const free = PALETTE.find(([hex]) => !this.players.some((p) => p.color === hex)) ?? PALETTE[0]!;
    this.players.push({ id, name, color: parseHex(color) ?? free[0], score: 0, goneSince: null, out: false });
  }

  setConnected(id: string, connected: boolean, now: number) {
    const p = this.players.find((p) => p.id === id);
    if (!p) return;
    p.goneSince = connected ? null : now;
    if (connected) p.out = false;
  }

  /** Left the game, but the seat, the points and the running round stay as they are. */
  exit(id: string, now: number) {
    const p = this.players.find((p) => p.id === id);
    if (!p) return;
    p.goneSince = now;
    p.out = true;
    this.skipAbsent();
    this.checkVotes();
  }

  recolor(id: string, color: unknown) {
    const p = this.players.find((p) => p.id === id);
    const hex = parseHex(color);
    if (p && hex) p.color = hex;
  }

  expired(now: number) {
    return this.players.filter((p) => p.goneSince !== null && now - p.goneSince >= RULES.seatMs).map((p) => p.id);
  }

  /** Gives the seat up for good: removed by the host, or away for too long. */
  leave(id: string) {
    this.players = this.players.filter((p) => p.id !== id);
    const r = this.round;
    if (!r || this.between || !r.active.includes(id)) return;
    r.active = r.active.filter((x) => x !== id);
    r.votes.delete(id);
    r.turns = r.turns.filter((x) => x !== id);
    for (const [voter, target] of r.votes) if (target === id) r.votes.delete(voter);
    if (id === r.impostor) return this.finish("impostor-left");
    if (r.active.length < RULES.minPlayers) return this.finish("too-few");
    if (r.starter === id) r.starter = this.pick(r.active);
    this.skipAbsent();
    this.checkVotes();
  }

  configure(id: string, s: Partial<Settings>) {
    this.needHost(id);
    if (!this.between) throw new RuleError("Zasady można zmienić między rundami");
    if (s.mode === "classic" || s.mode === "unaware") this.settings.mode = s.mode;
    if (s.language === "pl" || s.language === "en") this.settings.language = s.language;
    if (typeof s.text === "boolean") this.settings.text = s.text;
    if (typeof s.showCategory === "boolean") this.settings.showCategory = s.showCategory;
    if (typeof s.lastGuess === "boolean") this.settings.lastGuess = s.lastGuess;
    if (Array.isArray(s.categories)) {
      const categories = ALL_CATEGORIES.filter((c) => s.categories!.includes(c));
      if (!categories.length) throw new RuleError("Wybierz co najmniej jedną kategorię");
      this.settings.categories = categories;
    }
  }

  start(id: string) {
    this.needHost(id);
    if (!this.between) throw new RuleError("Runda już trwa");
    const active = this.players.filter((p) => !p.out).map((p) => p.id);
    if (active.length < RULES.minPlayers) throw new RuleError(`Minimalna liczba graczy: ${RULES.minPlayers}`);
    const words = DECK[this.settings.language];
    const all = this.settings.categories.flatMap((category) => words[category].map((word) => ({ category, word })));
    let pool = all.filter((x) => !this.used.has(x.word));
    if (!pool.length) { this.used.clear(); pool = all; }
    const { category, word } = this.pick(pool);
    this.used.add(word);
    const decoy = this.settings.mode === "unaware" ? this.pick(words[category].filter((w) => w !== word)) : null;
    const impostor = this.pick(active);
    const starter = this.pick(active);
    const from = active.indexOf(starter), order = [...active.slice(from), ...active.slice(0, from)];
    const turns = this.settings.text ? Array.from({ length: RULES.clueRounds(active.length) }, () => order).flat() : [];
    this.round = { category, word, decoy, impostor, impostorName: this.name(impostor), starter, active, turns, clues: [], guess: null, votes: new Map(), gained: new Map(), outcome: null };
    this.roundNo++;
    this.phase = "talk";
  }

  /** The game never waits for the clue of somebody who left. */
  private skipAbsent() {
    const r = this.round;
    while (r?.turns.length && this.players.find((p) => p.id === r.turns[0])?.out) this.addClue(null);
  }

  private addClue(text: string | null) {
    const r = this.round!, id = r.turns.shift()!;
    r.clues.push({ id, name: this.name(id), text });
  }

  clue(id: string, raw: string) {
    const r = this.round;
    if (this.phase !== "talk" || !r || r.turns[0] !== id) throw new RuleError("To nie twoja kolej");
    const text = raw.trim();
    if (!/^[\p{L}\p{M}\p{N}'’-]{1,24}$/u.test(text) || !norm(text)) throw new RuleError("Tylko jedno słowo");
    if (r.clues.some((c) => c.text && norm(c.text) === norm(text))) throw new RuleError("To słowo już padło");
    // Only ever compare with the word this player can see, so that a refusal reveals nothing.
    const own = id === r.impostor ? r.decoy : r.word;
    if (own && norm(text).includes(norm(own))) throw new RuleError("Nie możesz użyć swojego słowa z karty");
    this.addClue(text);
    this.skipAbsent();
  }

  skipClue(id: string) {
    this.needHost(id);
    if (this.phase !== "talk" || !this.round?.turns.length) return;
    this.addClue(null);
    this.skipAbsent();
  }

  say(id: string, raw: string) {
    const text = raw.trim().slice(0, 200);
    if (!this.settings.text || !text || !this.has(id)) return;
    this.chat.push({ id, name: this.name(id), text });
    if (this.chat.length > 100) this.chat.shift();
  }

  writeGuess(id: string, raw: string) {
    const r = this.round;
    if (this.phase !== "guess" || id !== r?.impostor) throw new RuleError("Zgaduje tylko impostor");
    if (r.guess) throw new RuleError("Masz tylko jedną próbę");
    r.guess = raw.trim().slice(0, 40) || null;
  }

  openVote(id: string) {
    this.needHost(id);
    if (this.phase !== "talk") throw new RuleError("Głosowanie już ruszyło");
    this.phase = "vote";
  }

  vote(id: string, target: string) {
    const r = this.round;
    if (this.phase !== "vote" || !r) throw new RuleError("Głosowanie już się skończyło");
    if (!r.active.includes(id)) throw new RuleError("Grasz od następnej rundy");
    if (target === id || !r.active.includes(target)) throw new RuleError("Nie możesz głosować na tę osobę");
    r.votes.set(id, target);
    this.checkVotes();
  }

  /** For when somebody's phone is dead or they won't vote. */
  closeVote(id: string) {
    this.needHost(id);
    if (this.phase !== "vote") throw new RuleError("Głosowanie już się skończyło");
    this.countVotes();
  }

  private checkVotes() {
    const r = this.round;
    if (this.phase !== "vote" || !r!.votes.size) return;
    const waiting = this.players.some((p) => r!.active.includes(p.id) && !p.out && !r!.votes.has(p.id));
    if (!waiting) this.countVotes();
  }

  private countVotes() {
    const r = this.round!;
    const tally = new Map<string, number>();
    for (const t of r.votes.values()) tally.set(t, (tally.get(t) ?? 0) + 1);
    const forImpostor = tally.get(r.impostor) ?? 0;
    const caught = forImpostor > 0 && [...tally].every(([id, n]) => id === r.impostor || n < forImpostor);
    if (!caught) this.finish("escaped"); // a tie counts as an escape
    else if (this.settings.lastGuess) this.phase = "guess";
    else this.finish("caught");
  }

  /** The impostor guesses out loud; anyone who knows the word confirms. */
  judge(id: string, correct: boolean) {
    const r = this.round;
    if (this.phase !== "guess" || !r) throw new RuleError("Runda już się skończyła");
    if (id === r.impostor || !r.active.includes(id)) throw new RuleError("Ocenia ktoś, kto zna hasło");
    this.finish(correct ? "guessed" : "caught");
  }

  private finish(outcome: Outcome) {
    const r = this.round!;
    r.outcome = outcome;
    const award = (id: string, n: number) => {
      const p = this.players.find((p) => p.id === id);
      if (p) p.score += n;
      r.gained.set(id, (r.gained.get(id) ?? 0) + n);
    };
    if (outcome === "escaped" || outcome === "caught" || outcome === "guessed")
      for (const [voter, target] of r.votes) {
        if (target === r.impostor) award(voter, RULES.points.correctVote);
        else if (voter !== r.impostor) award(r.impostor, RULES.points.fooledVoter);
      }
    if (outcome === "guessed") award(r.impostor, RULES.points.impostorGuesses);
    this.phase = "results";
  }

  /** What one player may see. Secrets must only leave the server through here. */
  view(id: string) {
    const r = this.phase === "lobby" ? null : this.round;
    const over = this.phase === "results";
    const playing = !!r && r.active.includes(id);
    const impostor = playing && r!.impostor === id;
    // Until they are caught, an unaware impostor must get exactly what everyone else gets.
    const unaware = impostor && r!.decoy !== null && (this.phase === "talk" || this.phase === "vote");
    const isImpostor = impostor && !unaware;
    return {
      code: this.code, phase: this.phase, roundNo: this.roundNo, you: id, host: this.host, settings: this.settings, chat: this.settings.text ? this.chat : [],
      minPlayers: RULES.minPlayers, maxPlayers: RULES.maxPlayers,
      players: this.players.map((p) => ({
        id: p.id, name: p.name, color: p.color, score: p.score, away: p.goneSince !== null, out: p.out,
        gained: over ? r!.gained.get(p.id) ?? 0 : 0,
        playing: !!r && r.active.includes(p.id), voted: this.phase === "vote" && r!.votes.has(p.id),
      })),
      round: r && {
        playing, isImpostor,
        word: unaware ? r.decoy : over || (playing && !isImpostor) ? r.word : null,
        category: over || (playing && (!isImpostor || r.decoy !== null || this.settings.showCategory)) ? r.category : null,
        starter: this.name(r.starter), clueRounds: RULES.clueRounds(r.active.length),
        clues: r.clues, turn: this.phase === "talk" ? r.turns[0] ?? null : null, guess: r.guess,
        myVote: r.votes.get(id) ?? null,
        caught: this.phase === "guess" ? r.impostorName : null,
        result: over ? {
          outcome: r.outcome!, impostorName: r.impostorName, decoy: r.decoy,
          votes: [...r.votes].map(([from, to]) => ({ from: this.name(from), to: this.name(to) })),
        } : null,
      },
    };
  }
}

export type View = ReturnType<Room["view"]>;
