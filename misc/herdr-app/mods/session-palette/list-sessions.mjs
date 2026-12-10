#!@node@
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

async function codexSessions() {
  const server = spawn("codex", ["app-server", "--listen", "stdio://"], {
    stdio: ["pipe", "pipe", "ignore"],
    signal: AbortSignal.timeout(10_000),
  });
  const lines = createInterface({ input: server.stdout });
  const replies = lines[Symbol.asyncIterator]();
  server.on("error", () => lines.close());
  server.stdin.on("error", () => lines.close());
  let id = 0;
  const send = (message) => server.stdin.write(`${JSON.stringify(message)}\n`);

  async function request(method, params) {
    const requestId = ++id;
    send({ id: requestId, method, params });
    for (;;) {
      const { value, done } = await replies.next();
      if (done) throw new Error("Codex App Server closed before replying");
      const reply = JSON.parse(value);
      if (reply.id !== requestId) continue;
      if (reply.error) throw new Error(`Codex App Server rejected ${method}`);
      return reply.result;
    }
  }

  try {
    await once(server, "spawn");
    await request("initialize", { clientInfo: { name: "herdr_session_palette", version: "1" } });
    send({ method: "initialized" });
    const sessions = [];
    let cursor = null;
    do {
      const page = await request("thread/list", {
        cursor,
        limit: 100,
        sortKey: "updated_at",
        sourceKinds: ["cli", "vscode", "appServer"],
        modelProviders: [],
      });
      sessions.push(...page.data.map((thread) => ({
        id: thread.id,
        title: thread.name || thread.preview,
        cwd: thread.cwd,
        updatedAt: thread.updatedAt * 1000,
      })));
      cursor = page.nextCursor;
    } while (cursor);
    return sessions;
  } finally {
    lines.close();
    server.stdin.end();
    server.kill();
  }
}

async function claudeSessions() {
  const { listSessions } = await import("./claude-agent-sdk/sdk.mjs");
  return (await listSessions()).map((session) => ({
    id: session.sessionId,
    title: session.customTitle || session.summary,
    cwd: session.cwd,
    updatedAt: session.lastModified,
  }));
}

try {
  const provider = process.argv[2];
  if (provider !== "codex" && provider !== "claude") throw new Error("Unknown session provider");
  const sessions = await (provider === "codex" ? codexSessions() : claudeSessions());
  const resumable = sessions.filter(({ id, cwd }) => /^\w[\w-]*$/.test(id ?? "") && cwd);
  process.stdout.write(JSON.stringify(resumable));
} catch {
  process.stderr.write("Could not list saved agent sessions.\n");
  process.exitCode = 1;
}
