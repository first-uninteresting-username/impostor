# Impostor

Imprezowa gra w blefowanie. Wszyscy siedzą razem i rozmawiają na głos, a telefony rozdają karty,
zbierają głosy i liczą punkty. Bun + WebSockety, wygląd Material 3 (Beer CSS).

- `bun install`, `bun run dev` (port 3000), `bun test`
- Zasady i punkty: `src/game.ts` (`RULES`). Hasła: `src/words.ts`.
- Trwające gry są w SQLite (`DB_PATH`, domyślnie `impostor.db`), więc przetrwają restart. Działa jedna replika.
