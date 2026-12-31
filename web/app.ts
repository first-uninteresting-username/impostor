import { ALL_CATEGORIES, CATEGORIES } from "../src/categories";
import type { Lobby, View } from "../src/game";
import type { ServerMessage } from "../src/server";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const main = $("main"), toast = $("toast");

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
let lobbies: Lobby[] = [];
let ready = false;
let pending: object | null = null;
let peeking = false;
let stale = false; // an update arrived while the card was held
let screen = "";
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

function connect() {
  const sock = (ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`));
  sock.onopen = () => sock.send(JSON.stringify({ t: "hello", token: sessionStorage.getItem("token") }));
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data) as ServerMessage;
    if (m.t === "welcome") { sessionStorage.setItem("token", m.token); ready = true; toast.classList.remove("active"); }
    if (m.t === "error") say(m.message);
    if (m.t === "lobbies") { lobbies = m.lobbies; renderLobbies(); }
    if (m.t === "state") {
      room = m.room;
      if (!room && pending) send(pending);
      pending = null;
      keepAwake();
      if (peeking) stale = true; else render();
    }
  };
  sock.onclose = (e) => {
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
document.addEventListener("visibilitychange", keepAwake);

for (const b of document.querySelectorAll<HTMLElement>("[data-close]")) b.onclick = () => b.closest("dialog")!.close();
$("leave-ok").onclick = () => { $<HTMLDialogElement>("leave").close(); send({ t: "leave" }); };

function enter(m: object) {
  const name = $<HTMLInputElement>("name");
  if (!name.value.trim()) { name.focus(); return say("Najpierw wpisz swój nick"); }
  localStorage.setItem("name", name.value.trim());
  // Tapped before the connection was up: go in as soon as it is.
  if (ready) send({ ...m, name: name.value }); else pending = { ...m, name: name.value };
}

function field(id: string, label: string, props: Partial<HTMLInputElement>) {
  const l = h("label", { htmlFor: id }, label);
  return h("div", { className: "field label border round" }, h("input", { id, placeholder: " ", ...props }), l);
}

function avatar(v: View, id: string, name: string) {
  const seat = (room ?? v).players.findIndex((p) => p.id === id);
  const a = h("span", { className: `avatar c${Math.max(0, seat) % 4}` }, [...name][0]!.toUpperCase());
  a.ariaHidden = "true";
  return a;
}

function home() {
  const invited = location.pathname.match(/^\/r\/([A-Za-z]{4})/)?.[1];
  return [
    h("h2", {}, "Impostor"),
    h("p", { className: "muted" }, "Wszyscy znają hasło oprócz impostora. Mówcie na głos po jednym słowie i odkryjcie, kto blefuje."),
    field("name", "Twój nick", { maxLength: 14, value: localStorage.getItem("name") ?? "", autocomplete: "nickname" }),
    invited && button("Dołącz do gry", "login", "large wide", () => enter({ t: "join", code: invited })),
    h("div", { className: "section", id: "lobbies" }),
    button("Nowy pokój", "add", "large wide secondary", () => enter({ t: "create" })),
  ];
}

function renderLobbies() {
  const box = document.getElementById("lobbies");
  if (!box) return;
  box.replaceChildren(h("h6", {}, "Otwarte pokoje"), lobbies.length
    ? h("div", { className: "rows" }, ...lobbies.map((l) =>
      h("button", { onclick: () => enter({ t: "join", code: l.code }) }, icon("group"),
        h("span", { className: "grow" }, l.names.join(", "), h("small", {}, l.waiting ? "Stuknij, aby dołączyć" : `Trwa runda ${l.roundNo}, zagrasz od następnej`)),
        h("span", { className: "end" }, `${l.names.length}/${l.maxPlayers}`))))
    : h("p", { className: "muted" }, "Jeszcze żadnego nie ma. Jedna osoba tworzy pokój, reszta zobaczy go tutaj."));
}

const people = (v: View, note: (p: View["players"][number]) => string, list = v.players) =>
  h("ul", { className: "rows" }, ...list.map((p) => {
    const kick = v.host === v.you && p.id !== v.you && h("button", { className: "circle transparent small", onclick: () => askKick(p.id, p.name) }, icon("close"));
    if (kick) kick.ariaLabel = `Usuń: ${p.name}`;
    return h("li", { className: p.away ? "away" : "" }, avatar(v, p.id, p.name),
      h("span", { className: "grow" }, p.name + (p.id === v.you ? " (ty)" : ""), p.away && h("small", {}, "telefon uśpiony")), note(p), kick);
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
  const el = h("button", { className: "card" });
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

function controls(v: View, label: string): Child[] {
  if (v.host !== v.you) return [h("p", { className: "muted" }, `Rundę zaczyna gospodarz: ${v.players.find((p) => p.id === v.host)?.name}.`)];
  const toggle = (key: "showCategory" | "lastGuess", title: string, sub: string) =>
    h("label", { className: "option" }, h("span", {}, title, h("small", {}, sub)),
      h("span", { className: "switch" }, h("input", { type: "checkbox", checked: v.settings[key], onchange: (e) => send({ t: "settings", [key]: (e.target as HTMLInputElement).checked }) }), h("span")));
  const short = v.minPlayers - v.players.length;
  return [
    h("div", { className: "section" },
      h("div", { className: "rows" }, h("button", { onclick: () => pickCategories(v) }, icon("category"),
        h("span", { className: "grow" }, "Kategorie", h("small", {}, v.settings.categories.length === ALL_CATEGORIES.length ? "Wszystkie" : v.settings.categories.join(", "))))),
      toggle("showCategory", "Kategoria dla impostora", "Impostor widzi kategorię hasła"),
      toggle("lastGuess", "Ostatnia szansa", "Złapany impostor może odgadnąć hasło")),
    button(short > 0 ? `Brakuje graczy: ${short}` : label, "play_arrow", "large wide", () => send({ t: "start" }), short > 0),
  ];
}

async function share(code: string) {
  const url = `${location.origin}/r/${code}`;
  try {
    if (navigator.share) await navigator.share({ title: "Impostor", url });
    else { await navigator.clipboard.writeText(url); say("Skopiowano link"); }
  } catch (e) { if ((e as Error).name !== "AbortError") say(url); }
}

function results(v: View): Child[] {
  const r = v.round!, res = r.result!, who = res.impostorName;
  const [title, sub] = {
    escaped: ["Impostor wygrywa!", `${who} zostaje na wolności.`],
    guessed: ["Impostor wygrywa!", `${who} wpada, ale odgaduje hasło.`],
    caught: ["Impostor złapany!", `To ${who}.`],
    "impostor-left": ["Impostor uciekł", `${who} wychodzi z gry.`],
    "too-few": ["Koniec rundy", "Zostało za mało graczy."],
  }[res.outcome] as [string, string];
  return [
    h("div", {}, h("h4", {}, title), h("p", { className: "muted" }, sub)),
    h("div", { className: "card" }, `${CATEGORIES[r.category!]} ${r.category}`, h("b", {}, r.word!)),
    h("div", { className: "section" }, h("h6", {}, "Wyniki"), people(v, (p) => `${p.score} pkt`, [...v.players].sort((a, b) => b.score - a.score))),
    res.votes.length > 0 && h("div", { className: "section" }, h("h6", {}, "Głosy"),
      h("p", { className: "muted" }, ...res.votes.flatMap((x) => [`${x.from} → ${x.to}`, h("br")]))),
    ...controls(v, "Następna runda"),
  ];
}

function body(v: View): Child[] {
  const r = v.round;
  const host = v.host === v.you;
  const hostName = v.players.find((p) => p.id === v.host)?.name;
  switch (v.phase) {
    case "lobby":
      return [
        h("p", { className: "muted" }, "Pozostali znajdą ten pokój na liście po wejściu na stronę."),
        h("div", { className: "section" }, h("h6", {}, `Gracze ${v.players.length}/${v.maxPlayers}`), people(v, (p) => (p.id === v.host ? "gospodarz" : ""))),
        ...controls(v, "Zaczynamy"),
      ];
    case "talk":
      return [
        card(v),
        h("div", {}, h("h5", {}, `Zaczyna ${r!.starter}`),
          h("p", { className: "muted" }, `Po kolei mówcie na głos po jednym słowie związanym z hasłem. ${r!.clueRounds === 1 ? "Wystarczy jedna kolejka." : `Zróbcie ${r!.clueRounds} kolejki.`} Potem ustalcie, kto blefuje.`)),
        host ? button("Głosujemy", "how_to_vote", "large wide", () => send({ t: "openVote" })) : h("p", { className: "muted" }, `Głosowanie włącza ${hostName}.`),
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
      ];
    }
    case "guess":
      return r!.isImpostor
        ? [h("h4", {}, "Wpadka!"), h("p", { className: "muted" }, "Powiedz na głos, jakie jest hasło. Jeśli trafisz, i tak wygrywasz.")]
        : [
          h("div", {}, h("h4", {}, "Impostor złapany!"), h("p", { className: "muted" }, `To ${r!.caught}. Ma jedną szansę, żeby na głos odgadnąć hasło.`)),
          card(v),
          r!.playing && h("div", { className: "pair even" },
            button("Pudło", "close", "large secondary", () => send({ t: "judge", correct: false })),
            button("Odgadnięte", "check", "large", () => send({ t: "judge", correct: true }))),
        ];
    case "results": return results(v);
  }
}

function render() {
  const v = room;
  const next = v ? `${v.code}:${v.phase}` : "home";
  const changed = next !== screen;
  if (!v && !changed) return; // keep whatever is typed on the home screen
  const first = !screen;
  screen = next;
  if (v && location.pathname !== `/r/${v.code}`) history.replaceState(null, "", `/r/${v.code}`);
  if (!v && !first) history.replaceState(null, "", "/");
  if (changed) for (const d of document.querySelectorAll("dialog")) d.close();

  const scroll = main.scrollTop;
  main.className = v ? "" : "home";
  main.replaceChildren(...(v ? body(v) : home()).filter((k): k is Node => !!k));
  main.scrollTop = changed ? 0 : scroll;
  if (!v) { renderLobbies(); $("top").replaceChildren(); return; }

  const back = h("button", { className: "circle transparent", onclick: () => {
    if (v.phase === "lobby" || !v.round?.playing) send({ t: "leave" });
    else $<HTMLDialogElement>("leave").showModal();
  } }, icon("arrow_back"));
  back.ariaLabel = "Wyjdź";
  const invite = h("button", { className: "circle transparent", onclick: () => share(v.code) }, icon("share"));
  invite.ariaLabel = "Udostępnij link do pokoju";
  $("top").replaceChildren(back, h("h6", {}, v.roundNo ? `Runda ${v.roundNo}` : "Nowa gra"), invite);
}

render();
connect();
