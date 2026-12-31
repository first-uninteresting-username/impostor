import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

/** A real server process with its own port and database. */
export class TestServer {
  private dir = mkdtempSync(`${tmpdir()}/impostor-`);
  private proc!: Bun.Subprocess;
  constructor(readonly port: number) {}
  async start() {
    this.proc = Bun.spawn(["bun", "src/server.ts"], {
      cwd: `${import.meta.dir}/..`, stdout: "ignore",
      env: { ...process.env, PORT: String(this.port), DB_PATH: `${this.dir}/test.db`, NODE_ENV: "production" },
    });
    for (let i = 0; i < 100; i++) { try { await fetch(`http://localhost:${this.port}/healthz`); return; } catch { await Bun.sleep(50); } }
    throw new Error("server did not start");
  }
  async stop(signal: NodeJS.Signals = "SIGTERM") { this.proc.kill(signal); await this.proc.exited; }
  async destroy() { await this.stop(); rmSync(this.dir, { recursive: true }); }
  async clients(n: number) {
    const cs = Array.from({ length: n }, () => new Client(this.port));
    await until(() => cs.every((c) => c.token));
    return cs;
  }
}

export class Client {
  room: any = null; resume: any = null; token = ""; errors: string[] = []; ws: WebSocket;
  constructor(port: number, token = "", code = "") {
    this.ws = new WebSocket(`ws://localhost:${port}/ws`);
    this.ws.onopen = () => this.send({ t: "hello", token, code });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.t === "welcome") this.token = m.token;
      if (m.t === "state") { this.room = m.room; this.resume = m.resume; }
      if (m.t === "error") this.errors.push(m.message);
    };
  }
  send(m: object) { this.ws.send(JSON.stringify(m)); }
}

export async function until(f: () => unknown) {
  for (let i = 0; i < 200; i++) { if (f()) return; await Bun.sleep(20); }
  throw new Error(`timed out: ${f}`);
}
