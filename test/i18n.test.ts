import { expect, test } from "bun:test";
import { ALL_CATEGORIES } from "../src/categories";
import { PALETTE } from "../src/colors";
import { EN } from "../web/i18n";

const read = (path: string) => Bun.file(`${import.meta.dir}/../${path}`).text();
const polish = /[ąćęłńóśźż]/i;

test("everything on the page has an English version", async () => {
  const missing = new Set<string>();
  const need = (text: string) => { if (!(text in EN)) missing.add(text); };
  const app = (await read("web/app.ts")).replace(/^\s*\/\/.*$/gm, "");
  for (const [, text] of app.matchAll(/\btr\("([^"]+)"/g)) need(text!);
  for (const [, text] of app.matchAll(/"([^"\n]+)"/g)) if (polish.test(text!)) need(text!);
  for (const [text] of app.matchAll(/`[^`]*`/g)) if (polish.test(text.replace(/"[^"]*"/g, ""))) missing.add(text);
  for (const path of ["src/game.ts", "src/server.ts"])
    for (const [, text] of (await read(path)).matchAll(/(?:RuleError\(|message: )["`]([^"`]+)/g)) need(text!.replace("${RULES.minPlayers}", "3"));
  const dialogs = (await read("web/index.html")).split('<form id="composer"')[1]!;
  for (const [, text] of dialogs.matchAll(/(?:>|aria-label=")([^<>"]+)/g)) if (polish.test(text!)) need(text!.trim());
  [...ALL_CATEGORIES, ...PALETTE.map(([, name]) => name)].forEach(need);
  expect([...missing]).toEqual([]);
});

test("translations keep their placeholders", () => {
  const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  for (const [pl, en] of Object.entries(EN)) expect(holes(en)).toEqual(holes(pl));
});
