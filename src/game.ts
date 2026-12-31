// All game rules live here. The game is played out loud, in person: phones deal the cards,
// collect the votes and keep score. No sockets in this file.
import { ALL_CATEGORIES, type Category } from "./categories";
import { WORDS } from "./words";

export const RULES = {
  minPlayers: 3,
  maxPlayers: 16,
  /** Suggested rounds of clues before the vote. */
  clueRounds: (players: number) => (players <= 6 ? 2 : 1),
  points: { impostorEscapes: 2, impostorGuesses: 2, correctVote: 1 },
  /** Phones lock while people talk, so a disconnected player keeps the seat for long. */
  seatMs: 15 * 60_000,
};

export type Phase = "lobby" | "talk" | "vote" | "guess" | "results";
/** classic: the impostor knows, and has no word. unaware: they get another word and are not told. */
export type Mode = "classic" | "unaware";
export type Settings = { mode: Mode; showCategory: boolean; lastGuess: boolean; categories: Category[] };
export type Outcome = "escaped" | "guessed" | "caught" | "impostor-left" | "too-few";
type Player = { id: string; name: string; score: number; goneSince: number | null };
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
  outcome: Outcome | null;
};

/** A rule was broken; the message is shown to the player. */
export class RuleError extends Error {}

export class Room {
  players: Player[] = [];
  phase: Phase = "lobby";
  round: Round | null = null;
  roundNo = 0;
  settings: Settings = { mode: "classic", showCategory: true, lastGuess: true, categories: ALL_CATEGORIES };
  private used = new Set<string>();

  constructor(readonly code: string, private random: () => number = Math.random) {}

  /** The longest-seated player whose phone is on, so a locked phone never blocks the group. */
  get host() { return (this.players.find((p) => p.goneSince === null) ?? this.players[0])?.id; }
  get full() { return this.players.length >= RULES.maxPlayers; }
  get between() { return this.phase === "lobby" || this.phase === "results"; }
  private pick<T>(xs: T[]): T { return xs[Math.floor(this.random() * xs.length)]!; }
  private name(id: string) { return this.players.find((p) => p.id === id)?.name ?? "?"; }
  private needHost(id: string) { if (id !== this.host) throw new RuleError("To może zrobić tylko gospodarz"); }

  join(id: string, wanted: string) {
    if (this.full) throw new RuleError("Ten pokój jest pełny");
    let name = wanted;
    for (let n = 2; this.players.some((p) => p.name.toLowerCase() === name.toLowerCase()); n++) name = `${wanted} ${n}`;
    this.players.push({ id, name, score: 0, goneSince: null });
  }

  setConnected(id: string, connected: boolean, now: number) {
    const p = this.players.find((p) => p.id === id);
    if (p) p.goneSince = connected ? null : now;
  }

  expired(now: number) {
    return this.players.filter((p) => p.goneSince !== null && now - p.goneSince >= RULES.seatMs).map((p) => p.id);
  }

  leave(id: string) {
    this.players = this.players.filter((p) => p.id !== id);
    const r = this.round;
    if (!r || this.between || !r.active.includes(id)) return;
    r.active = r.active.filter((x) => x !== id);
    r.votes.delete(id);
    for (const [voter, target] of r.votes) if (target === id) r.votes.delete(voter);
    if (id === r.impostor) return this.finish("impostor-left");
    if (r.active.length < RULES.minPlayers) return this.finish("too-few");
    if (r.starter === id) r.starter = this.pick(r.active);
    this.checkVotes();
  }

  configure(id: string, s: Partial<Settings>) {
    this.needHost(id);
    if (!this.between) throw new RuleError("Zasady można zmienić między rundami");
    if (s.mode === "classic" || s.mode === "unaware") this.settings.mode = s.mode;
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
    const active = this.players.map((p) => p.id);
    if (active.length < RULES.minPlayers) throw new RuleError(`Minimalna liczba graczy: ${RULES.minPlayers}`);
    const all = this.settings.categories.flatMap((category) => WORDS[category].map((word) => ({ category, word })));
    let pool = all.filter((x) => !this.used.has(x.word));
    if (!pool.length) { this.used.clear(); pool = all; }
    const { category, word } = this.pick(pool);
    this.used.add(word);
    const decoy = this.settings.mode === "unaware" ? this.pick(WORDS[category].filter((w) => w !== word)) : null;
    const impostor = this.pick(active);
    this.round = { category, word, decoy, impostor, impostorName: this.name(impostor), starter: this.pick(active), active, votes: new Map(), outcome: null };
    this.roundNo++;
    this.phase = "talk";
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
    if (this.phase === "vote" && this.round!.active.every((id) => this.round!.votes.has(id))) this.countVotes();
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
    const award = (id: string, n: number) => { const p = this.players.find((p) => p.id === id); if (p) p.score += n; };
    if (outcome === "escaped") award(r.impostor, RULES.points.impostorEscapes);
    if (outcome === "guessed") award(r.impostor, RULES.points.impostorGuesses);
    if (outcome === "caught") for (const [voter, t] of r.votes) if (t === r.impostor) award(voter, RULES.points.correctVote);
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
      code: this.code, phase: this.phase, roundNo: this.roundNo, you: id, host: this.host, settings: this.settings,
      minPlayers: RULES.minPlayers, maxPlayers: RULES.maxPlayers,
      players: this.players.map((p) => ({
        id: p.id, name: p.name, score: p.score, away: p.goneSince !== null,
        playing: !!r && r.active.includes(p.id), voted: this.phase === "vote" && r!.votes.has(p.id),
      })),
      round: r && {
        playing, isImpostor,
        word: unaware ? r.decoy : over || (playing && !isImpostor) ? r.word : null,
        category: over || (playing && (!isImpostor || r.decoy !== null || this.settings.showCategory)) ? r.category : null,
        starter: this.name(r.starter), clueRounds: RULES.clueRounds(r.active.length),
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
