import { ALL_CATEGORIES, CATEGORIES } from "../src/categories";
import { renderSVG } from "uqr";
import { PALETTE, parseHex, textOn } from "../src/colors";
import type { View } from "../src/game";
import type { ServerMessage } from "../src/server";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const main = $("main"), toast = $("toast"), composer = $<HTMLFormElement>("composer"), text = $<HTMLInputElement>("text");

// Some browsers block storage, and then even touching it throws. The game still works, but a reload loses the seat.
const memory = new Map<string, string>();
const saved = {
  get(key: string) { try { return memory.get(key) ?? localStorage.getItem(key); } catch { return null; } },
  set(key: string, value: string) { try { localStorage.setItem(key, value); } catch { memory.set(key, value); } },
};

const dark = matchMedia("(prefers-color-scheme: dark)");
const theme = () => { document.body.className = dark.matches ? "dark" : "light"; };
dark.addEventListener("change", theme);
theme();

type Child = Node | string | null | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: Child[]) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids.filter((k): k is Node | string => !!k));
  return el;
}
const icon = (name: string) => { const i = h("i", {}, name); i.ariaHidden = "true"; return i; };
const button = (label: string, name: string, className: string, onclick: () => void, disabled = false) =>
  h("button", { className, onclick, disabled }, icon(name), h("span", {}, label));

let ws: WebSocket | undefined;
let room: View | null = null;
let ready = false;
let resume: { code: string; roundNo: number } | null = null;
let lastMessage = 0;
let pending: object | null = null;
let peeking = false;
let stale = false; // an update arrived while the card was held
let screen = "";
let feed = 0; // clues and messages on screen
let draft = "";
let writing: "clue" | "guess" | "chat" | null = null;
let toastTimer: Timer;

function say(message: string) {
  toast.textContent = message;
  toast.classList.add("active");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("active"), 4000);
}

function send(m: object) {
  if (ready && ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(m)); return true; }
  say("Łączę ponownie…");
  return false;
}

const linkCode = () => location.pathname.match(/^\/r\/([A-Za-z]+)$/)?.[1]?.toUpperCase();

function connect() {
  if (ws && ws.readyState <= WebSocket.OPEN) return;
  const sock = (ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`));
  // A connection can also hang without ever failing, most often in the browsers built into other apps.
  const hung = setTimeout(() => {
    if (sock !== ws) return;
    ws = undefined;
    ready = false;
    sock.close();
    connect();
  }, 5000);
  sock.onopen = () => sock.send(JSON.stringify({ t: "hello", token: saved.get("token"), code: linkCode() }));
  sock.onmessage = (e) => {
    if (sock !== ws) return;
    lastMessage = performance.now();
    const m = JSON.parse(e.data) as ServerMessage;
    if (m.t === "welcome") { clearTimeout(hung); saved.set("token", m.token); ready = true; toast.classList.remove("active"); }
    if (m.t === "error") say(m.message);
    if (m.t === "state") {
      room = m.room;
      resume = m.resume ?? null;
      if (!room && pending) send(pending);
      pending = null;
      keepAwake();
      if (peeking) stale = true; else render();
    }
  };
  sock.onclose = (e) => {
    clearTimeout(hung);
    if (sock !== ws) return;
    ready = false;
    if (e.code === 4000) return say("Gra jest otwarta w innej karcie");
    say("Łączę ponownie…");
    setTimeout(connect, 1000);
  };
}

// Keep the screen on during a game, where the browser allows it.
let lock: WakeLockSentinel | null = null;
async function keepAwake() {
  if (!room) { lock?.release(); lock = null; return; }
  if (document.hidden || !navigator.wakeLock || (lock && !lock.released)) return;
  try { lock = await navigator.wakeLock.request("screen"); } catch { /* battery saver */ }
}

// A phone that was asleep often holds a dead connection that still looks open.
function checkConnection() {
  if (document.hidden) return;
  keepAwake();
  if (ws?.readyState !== WebSocket.OPEN) return connect();
  const asked = performance.now();
  ws.send(JSON.stringify({ t: "ping" }));
  setTimeout(() => {
    if (lastMessage >= asked || document.hidden) return;
    const dead = ws;
    ws = undefined;
    ready = false;
    dead?.close();
    connect();
  }, 2500);
}
document.addEventListener("visibilitychange", checkConnection);
addEventListener("pageshow", (e) => { if (e.persisted) checkConnection(); });
addEventListener("online", checkConnection);

for (const b of document.querySelectorAll<HTMLElement>("[data-close]")) b.onclick = () => b.closest("dialog")!.close();
$("leave-ok").onclick = () => { $<HTMLDialogElement>("leave").close(); send({ t: "leave" }); };

function enter(m: object) {
  const name = $<HTMLInputElement>("name");
  if (!name.value.trim()) { name.focus(); return say("Najpierw wpisz swój nick"); }
  saved.set("name", name.value.trim());
  m = { ...m, color: myColor() };
  // Tapped before the connection was up: go in as soon as it is.
  if (ready) send({ ...m, name: name.value }); else { pending = { ...m, name: name.value }; say("Łączę, zaraz wejdziesz…"); }
}

function field(id: string, label: string, props: Partial<HTMLInputElement>) {
  const l = h("label", { htmlFor: id }, label);
  return h("div", { className: "field label border round" }, h("input", { id, placeholder: " ", ...props }), l);
}

const letter = (name: string) => [...name][0]!.toUpperCase();
const paint = (el: HTMLElement, hex: string) => { el.style.background = hex; el.style.color = textOn(hex); };

function avatar(v: View, id: string, name: string) {
  const a = h("span", { className: "avatar" }, letter(name));
  paint(a, v.players.find((p) => p.id === id)?.color ?? "#546e7a");
  a.ariaHidden = "true";
  return a;
}

/** The saved color, or null to get a free one from the server. */
function myColor() {
  const color = saved.get("color");
  if (color && /^\d$/.test(color)) return PALETTE[Number(color)]![0]; // saved by an older version
  return parseHex(color);
}

function pickColor(current: string, name: string, done: (hex: string) => void) {
  const dialog = $<HTMLDialogElement>("color"), picker = $<HTMLInputElement>("color-picker"), code = $<HTMLInputElement>("color-hex");
  const preview = $("color-preview"), ok = $<HTMLButtonElement>("color-ok"), list = $("color-list");
  let chosen: string | null = current;
  const choose = (hex: string | null, typed = false) => {
    chosen = hex;
    ok.disabled = !hex;
    if (!hex) return;
    paint(preview, hex);
    picker.value = hex;
    if (!typed) code.value = hex;
    for (const b of list.children) {
      const on = (b as HTMLElement).dataset.hex === hex;
      b.ariaPressed = String(on);
      b.replaceChildren(...(on ? [icon("check")] : []));
    }
  };
  list.replaceChildren(...PALETTE.map(([hex, label]) => {
    const b = h("button", { type: "button", className: "avatar", title: label, onclick: () => choose(hex) });
    b.dataset.hex = hex;
    b.ariaLabel = label;
    paint(b, hex);
    return b;
  }));
  preview.textContent = letter(name);
  picker.oninput = () => choose(picker.value);
  code.oninput = () => choose(parseHex(code.value), true);
  $("color-form").onsubmit = (e) => {
    e.preventDefault();
    if (!chosen) return;
    saved.set("color", chosen);
    dialog.close();
    done(chosen);
  };
  choose(current);
  dialog.showModal();
}

function myAvatar(v: View, name: string) {
  const color = v.players.find((p) => p.id === v.you)!.color;
  const b = h("button", { className: "avatar", onclick: () => pickColor(color, name, (hex) => send({ t: "color", color: hex })) }, letter(name));
  b.ariaLabel = "Zmień swój kolor";
  paint(b, color);
  return b;
}

/** The color row on the home screen. */
function colorRow() {
  const nick = () => $<HTMLInputElement>("name")?.value.trim() || saved.get("name") || "?";
  const face = h("span", { className: "avatar" }), note = h("small");
  const draw = () => {
    const color = myColor();
    paint(face, color ?? "#546e7a");
    face.textContent = letter(nick());
    note.textContent = color ?? "Dostaniesz wolny kolor. Stuknij, aby wybrać.";
  };
  draw();
  return h("div", { className: "rows" }, h("button", { onclick: () => pickColor(myColor() ?? PALETTE[0]![0], nick(), draw) },
    face, h("span", { className: "grow" }, "Twój kolor", note)));
}

/** Browsers built into other apps: Android WebView, iOS without Safari, and the common social apps. */
const inApp = /; wv\)|FBA[NV]|Instagram|Messenger/.test(navigator.userAgent) || (/iPhone|iPad/.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent));

async function copyLink() {
  try { await navigator.clipboard.writeText(location.href); say("Skopiowano link"); } catch { say(location.href); }
}

function home() {
  const invited = linkCode();
  return [
    h("h2", {}, "Impostor"),
    h("p", { className: "muted" }, "Wszyscy mają to samo hasło oprócz impostora. Mówcie na głos po jednym słowie i odkryjcie, kto blefuje."),
    field("name", "Twój nick", { maxLength: 14, value: saved.get("name") ?? "", autocomplete: "nickname" }),
    colorRow(),
    invited && button("Dołącz do gry", "login", "large wide", () => enter({ t: "join", code: invited })),
    resume && button(`${invited ? "Wróć do poprzedniej gry" : "Wróć do gry"}${resume.roundNo ? ` (runda ${resume.roundNo})` : ""}`, "login", invited ? "large wide secondary" : "large wide", () => send({ t: "resume" })),
    button("Nowy pokój", "add", invited || resume ? "large wide secondary" : "large wide", () => enter({ t: "create" })),
    inApp && h("p", { className: "muted" }, "To okno innej aplikacji, a nie zwykła przeglądarka. Jeśli coś nie działa, otwórz link w przeglądarce."),
    inApp && button("Skopiuj link", "share", "transparent wide", copyLink),
    !invited && !resume && h("p", { className: "muted" }, "Jedna osoba tworzy pokój i wysyła reszcie link."),
  ];
}

const people = (v: View, note: (p: View["players"][number]) => string, list = v.players) =>
  h("ul", { className: "rows" }, ...list.map((p) => {
    const kick = v.host === v.you && p.id !== v.you && h("button", { className: "circle transparent small", onclick: () => askKick(p.id, p.name) }, icon("close"));
    if (kick) kick.ariaLabel = `Usuń: ${p.name}`;
    return h("li", { className: p.away ? "away" : "" }, p.id === v.you ? myAvatar(v, p.name) : avatar(v, p.id, p.name),
      h("span", { className: "grow" }, p.name + (p.id === v.you ? " (ty)" : ""), p.away && h("small", {}, p.out ? "poza grą, może wrócić" : "telefon uśpiony")), note(p), kick);
  }));

function askKick(id: string, name: string) {
  $("kick-title").textContent = `Usunąć gracza ${name}?`;
  $("kick-ok").onclick = () => { $<HTMLDialogElement>("kick").close(); send({ t: "kick", target: id }); };
  $<HTMLDialogElement>("kick").showModal();
}

/** Shown only while held, so the word doesn't stay on the screen next to other people. */
function card(v: View) {
  const r = v.round!;
  if (!r.playing) return h("div", { className: "card" }, "Runda już trwa", h("b", {}, "Grasz od następnej"));
  const el = h("button", { className: v.settings.text ? "card compact" : "card" });
  const draw = () => el.replaceChildren(...(peeking
    ? [r.category ? `${CATEGORIES[r.category]} ${r.category}` : "Bez kategorii", h("b", {}, r.isImpostor ? "Jesteś impostorem" : r.word!)]
    : [icon("visibility"), "Przytrzymaj, aby zobaczyć kartę"]));
  const show = () => { peeking = true; draw(); };
  const hide = () => {
    if (!peeking) return;
    peeking = false;
    draw();
    if (stale) { stale = false; render(); }
  };
  el.onpointerdown = (e) => { el.setPointerCapture(e.pointerId); show(); };
  el.onpointerup = el.onpointercancel = el.onblur = hide;
  el.onkeydown = (e) => { if (!e.repeat && (e.key === " " || e.key === "Enter")) show(); };
  el.onkeyup = hide;
  el.oncontextmenu = (e) => e.preventDefault();
  draw();
  return el;
}

// The dialog keeps its own selection until it is confirmed, so updates from the server don't disturb it.
function pickCategories(v: View) {
  const chosen = new Set(v.settings.categories);
  const ok = $<HTMLButtonElement>("categories-ok"), all = $("categories-all");
  const refresh = () => {
    ok.disabled = !chosen.size;
    all.textContent = chosen.size === ALL_CATEGORIES.length ? "Odznacz wszystkie" : "Zaznacz wszystkie";
    for (const b of $("categories-list").children) {
      const on = chosen.has((b as HTMLElement).dataset.name as never);
      b.ariaPressed = String(on);
      b.querySelector("i")!.textContent = on ? "check_circle" : "radio_button_unchecked";
    }
  };
  $("categories-list").replaceChildren(...ALL_CATEGORIES.map((name) => {
    const emoji = h("span", { className: "emoji" }, CATEGORIES[name]);
    emoji.ariaHidden = "true";
    const b = h("button", { onclick: () => { if (!chosen.delete(name)) chosen.add(name); refresh(); } }, emoji, h("span", { className: "grow" }, name), icon("check_circle"));
    b.dataset.name = name;
    return b;
  }));
  all.onclick = () => { if (chosen.size === ALL_CATEGORIES.length) chosen.clear(); else ALL_CATEGORIES.forEach((c) => chosen.add(c)); refresh(); };
  ok.onclick = () => { $<HTMLDialogElement>("categories").close(); send({ t: "settings", categories: [...chosen] }); };
  refresh();
  $<HTMLDialogElement>("categories").showModal();
}

const MODES = {
  classic: ["Klasyczny", "Impostor wie, kim jest, i nie zna hasła."],
  unaware: ["Nieświadomy impostor", "Dostaje inne słowo z tej samej kategorii i nic o tym nie wie."],
} as const;

function controls(v: View, label: string): Child[] {
  if (v.host !== v.you) return [h("p", { className: "muted" }, `Tryb: ${MODES[v.settings.mode][0]}${v.settings.text ? ", tekstowy" : ""}. Rundę zaczyna ${v.players.find((p) => p.id === v.host)?.name}.`)];
  const toggle = (key: "text" | "showCategory" | "lastGuess", title: string, sub: string) =>
    h("label", { className: "option" }, h("span", {}, title, h("small", {}, sub)),
      h("span", { className: "switch" }, h("input", { type: "checkbox", checked: v.settings[key], onchange: (e) => send({ t: "settings", [key]: (e.target as HTMLInputElement).checked }) }), h("span")));
  const short = v.minPlayers - v.players.filter((p) => !p.out).length;
  return [
    h("div", { className: "section" }, h("h6", {}, "Tryb gry"),
      h("div", { className: "rows" }, ...(["classic", "unaware"] as const).map((mode) => {
        const on = v.settings.mode === mode;
        const b = h("button", { onclick: () => send({ t: "settings", mode }) },
          h("span", { className: "grow" }, MODES[mode][0], h("small", {}, MODES[mode][1])), icon(on ? "check_circle" : "radio_button_unchecked"));
        b.ariaPressed = String(on);
        return b;
      }))),
    h("div", { className: "section" },
      h("div", { className: "rows" }, h("button", { onclick: () => pickCategories(v) }, icon("category"),
        h("span", { className: "grow" }, "Kategorie", h("small", {}, v.settings.categories.length === ALL_CATEGORIES.length ? "Wszystkie" : v.settings.categories.join(", "))))),
      toggle("text", "Tryb tekstowy", "Podpowiedzi i rozmowa na piśmie, gdy ktoś gra zdalnie lub słabo słyszy"),
      v.settings.mode === "classic" && toggle("showCategory", "Kategoria dla impostora", "Impostor widzi kategorię hasła"),
      toggle("lastGuess", "Ostatnia szansa", "Złapany impostor może odgadnąć hasło")),
    button(short > 0 ? `Brakuje graczy: ${short}` : label, "play_arrow", "large wide", () => send({ t: "start" }), short > 0),
  ];
}

const inviteUrl = (code: string) => `${location.origin}/r/${code}`;

function qr(code: string) {
  const el = h("div", { className: "qr", innerHTML: renderSVG(inviteUrl(code), { border: 2 }) });
  el.role = "img";
  el.ariaLabel = "Kod QR z linkiem do pokoju";
  return el;
}

function openInvite(code: string) {
  $("invite-qr").replaceChildren(qr(code));
  $("invite-send").onclick = () => share(code);
  $<HTMLDialogElement>("invite").showModal();
}

function clues(v: View) {
  const r = v.round!;
  if (!r.clues.length && !r.turn) return null;
  const turn = v.players.find((p) => p.id === r.turn);
  return h("div", { className: "section" }, h("h6", {}, "Podpowiedzi"), h("ul", { className: "rows" },
    ...r.clues.map((c) => h("li", {}, avatar(v, c.id, c.name), h("span", { className: "grow" }, c.name), h("span", { className: "word" }, c.text ?? "—"))),
    turn && h("li", { className: "now" }, avatar(v, turn.id, turn.name), h("span", { className: "grow" }, turn.id === v.you ? "Twoja kolej" : `Teraz ${turn.name}`),
      v.host === v.you && turn.id !== v.you && h("button", { className: "transparent small", onclick: () => send({ t: "skipClue" }) }, "Pomiń"))));
}

const chat = (v: View) => v.chat.length > 0 && h("div", { className: "section" }, h("h6", {}, "Czat"), h("ul", { className: "chat" }, ...v.chat.map((c) =>
  h("li", { className: c.id === v.you ? "mine" : "" }, c.id !== v.you && h("small", {}, c.name), c.text))));

async function share(code: string) {
  const url = inviteUrl(code);
  try {
    if (navigator.share) await navigator.share({ title: "Impostor", url });
    else { await navigator.clipboard.writeText(url); say("Skopiowano link"); }
  } catch (e) { if ((e as Error).name !== "AbortError") say(url); }
}

function results(v: View): Child[] {
  const r = v.round!, res = r.result!, who = res.impostorName;
  const [title, sub] = {
    escaped: ["Impostor ucieka!", `${who} zostaje na wolności.`],
    guessed: ["Impostor złapany!", `${who} wpada, ale odgaduje hasło.`],
    caught: ["Impostor złapany!", `To ${who}.`],
    "impostor-left": ["Impostor uciekł", `${who} wychodzi z gry.`],
    "too-few": ["Koniec rundy", "Zostało za mało graczy."],
  }[res.outcome] as [string, string];
  return [
    h("div", {}, h("h4", {}, title), h("p", { className: "muted" }, sub)),
    h("div", { className: "card" }, `${CATEGORIES[r.category!]} ${r.category}`, h("b", {}, r.word!), res.decoy && `Słowo impostora: ${res.decoy}`),
    h("div", { className: "section" }, h("h6", {}, "Wyniki"), h("p", { className: "muted" }, "Trafny głos: 3 pkt. Impostor: 1 pkt za każdy błędny głos i 3 pkt za odgadnięcie hasła."), people(v, (p) => `${p.score} pkt${p.gained ? ` (+${p.gained})` : ""}`, [...v.players].sort((a, b) => b.score - a.score))),
    res.votes.length > 0 && h("div", { className: "section" }, h("h6", {}, "Głosy"),
      h("p", { className: "muted" }, ...res.votes.flatMap((x) => [`${x.from} → ${x.to}`, h("br")]))),
    ...controls(v, "Następna runda"), clues(v), chat(v),
  ];
}

function body(v: View): Child[] {
  const r = v.round;
  const host = v.host === v.you;
  const hostName = v.players.find((p) => p.id === v.host)?.name;
  switch (v.phase) {
    case "lobby":
      return [
        h("p", { className: "muted" }, "Zeskanujcie kod aparatem albo wyślij link."),
        qr(v.code),
        button("Wyślij link", "share", "large wide secondary", () => share(v.code)),
        h("div", { className: "section" }, h("h6", {}, `Gracze ${v.players.length}/${v.maxPlayers}`), people(v, (p) => (p.id === v.host ? "gospodarz" : ""))),
        ...controls(v, "Zaczynamy"), chat(v),
      ];
    case "talk":
      return [
        card(v),
        h("div", {}, h("h5", {}, `Zaczyna ${r!.starter}`),
          h("p", { className: "muted" }, `Po kolei ${v.settings.text ? "piszcie po jednym słowie związanym" : "mówcie na głos po jednym słowie związanym"} z hasłem. ${r!.clueRounds === 1 ? "Wystarczy jedna kolejka." : `Zróbcie ${r!.clueRounds} kolejki.`} Potem ustalcie, ${v.settings.mode === "unaware" ? "kto ma inne słowo. To możesz być ty!" : "kto blefuje."}`)),
        clues(v),
        host ? button("Głosujemy", "how_to_vote", "large wide", () => send({ t: "openVote" })) : h("p", { className: "muted" }, `Głosowanie włącza ${hostName}.`),
        chat(v),
      ];
    case "vote": {
      const count = `${v.players.filter((p) => p.voted).length}/${v.players.filter((p) => p.playing).length}`;
      return [
        h("div", {}, h("h5", {}, r!.playing ? "Kto jest impostorem?" : "Trwa głosowanie"), h("p", { className: "muted" }, `Głosy: ${count}`)),
        r!.playing && h("div", { className: "rows" }, ...v.players.filter((p) => p.playing && p.id !== v.you).map((p) => {
          const mine = r!.myVote === p.id;
          const b = h("button", { onclick: () => send({ t: "vote", target: p.id }) }, avatar(v, p.id, p.name), h("span", { className: "grow" }, p.name), icon(mine ? "check_circle" : "radio_button_unchecked"));
          b.setAttribute("aria-pressed", String(mine));
          return b;
        })),
        host && button("Zakończ głosowanie", "check", "transparent wide", () => send({ t: "closeVote" })),
        clues(v), chat(v),
      ];
    }
    case "guess":
      return r!.isImpostor
        ? [h("h4", {}, "Wpadka!"), h("p", { className: "muted" }, `${v.settings.mode === "unaware" ? "To ty masz inne słowo niż reszta. " : ""}${v.settings.text ? "Napisz" : "Powiedz na głos"}, jakie jest hasło. Trafienie to 3 punkty.`),
          r!.guess && h("div", { className: "card compact" }, "Twoja odpowiedź", h("b", {}, r!.guess)), clues(v), chat(v)]
        : [
          h("div", {}, h("h4", {}, "Impostor złapany!"), h("p", { className: "muted" }, `To ${r!.caught}. Ma jedną szansę, żeby odgadnąć hasło.`)),
          v.settings.text && h("div", { className: "card compact" }, "Odpowiedź impostora", h("b", {}, r!.guess ?? "Czekamy…")),
          card(v),
          r!.playing && h("div", { className: "pair even" },
            button("Pudło", "close", "large secondary", () => send({ t: "judge", correct: false })),
            button("Odgadnięte", "check", "large", () => send({ t: "judge", correct: true }))),
          clues(v), chat(v),
        ];
    case "results": return results(v);
  }
}

function render() {
  const v = room;
  const next = v ? `${v.code}:${v.phase}` : `home:${resume?.code}`;
  const changed = next !== screen;
  if (!v && !changed) return; // keep whatever is typed on the home screen
  const left = !v && screen && !screen.startsWith("home:"); // was in a room until now
  screen = next;
  if (v && location.pathname !== `/r/${v.code}`) history.replaceState(null, "", `/r/${v.code}`);
  if (left) history.replaceState(null, "", "/");
  if (changed) for (const d of document.querySelectorAll("dialog")) d.close?.();

  const scroll = main.scrollTop, atEnd = main.scrollHeight - scroll - main.clientHeight < 80;
  main.className = v ? "" : "home";
  main.replaceChildren(...(v ? body(v) : home()).filter((k): k is Node => !!k));
  // Follow new clues and messages, but only for someone already reading the end.
  const count = v ? v.chat.length + (v.round?.clues.length ?? 0) : 0;
  main.scrollTop = changed ? 0 : atEnd && count > feed ? main.scrollHeight : scroll;
  feed = count;
  updateComposer(v);
  if (!v) { $("top").replaceChildren(); return; }

  const back = h("button", { className: "circle transparent", onclick: () => {
    if (v.phase === "lobby" || !v.round?.playing) send({ t: "leave" });
    else $<HTMLDialogElement>("leave").showModal();
  } }, icon("arrow_back"));
  back.ariaLabel = "Wyjdź";
  const invite = h("button", { className: "circle transparent", onclick: () => openInvite(v.code) }, icon("qr_code_2"));
  invite.ariaLabel = "Zaproś do pokoju";
  $("top").replaceChildren(back, h("h6", {}, v.roundNo ? `Runda ${v.roundNo}` : "Nowa gra"), invite);
}

/** Never rebuilt, so the phone keyboard stays open between updates. */
function updateComposer(v: View | null) {
  const r = v?.round;
  const next = !v?.settings.text ? null : r?.turn === v.you ? "clue" : v.phase === "guess" && r!.isImpostor && !r!.guess ? "guess" : "chat";
  if (next === writing) return;
  if (writing === "chat") draft = next ? text.value : "";
  writing = next;
  composer.hidden = !next;
  composer.className = next === "clue" || next === "guess" ? "turn" : "";
  text.value = next === "chat" ? draft : ""; // a message interrupted by your turn comes back after it
  text.placeholder = { clue: "Twoja kolej: jedno słowo", guess: "Hasło to…", chat: "Wiadomość" }[next ?? "chat"];
  text.ariaLabel = text.placeholder;
  text.maxLength = next === "chat" ? 200 : next === "guess" ? 40 : 24;
  if (next === "clue" || next === "guess") navigator.vibrate?.(80);
}

composer.onsubmit = (e) => {
  e.preventDefault();
  const value = text.value.trim();
  if (!value || !send({ t: writing, text: value })) return;
  if (writing === "chat") text.value = ""; // a clue stays, in case the server refuses it
};

render();
connect();
