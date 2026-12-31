# Impostor

Imprezowa gra w blefowanie. Wszyscy siedzą razem i rozmawiają na głos, a telefony rozdają karty,
zbierają głosy i liczą punkty. Bun + WebSockety, wygląd Material 3 (Beer CSS).

- `bun install`, `bun run dev` (port 3000), `bun test`
- Zasady i punkty: `src/game.ts` (`RULES`). Hasła: `src/words.ts` i `src/words.en.ts`.
- Tłumaczenia strony: `web/i18n.ts` (kluczem jest polski tekst). Język strony wybiera każdy gracz, język haseł gospodarz.
- Trwające gry są w SQLite (`DB_PATH`, domyślnie `impostor.db`), więc przetrwają restart. Działa jedna replika.
