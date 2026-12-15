// Local server for trying the planner page without real API keys.
// Serves the Worker on :8787 with Claude and liteAPI mocked (see planner.test.ts fixtures).
import { createServer } from "node:http";
import worker from "../src/index.ts";
import { mockEnv } from "./fixtures.ts";

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const request = new Request("http://localhost:8787" + req.url, {
    method: req.method,
    headers: req.headers as any,
    body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
  });
  const env = { ...mockEnv(), ALLOWED_ORIGINS: "http://localhost:8000" };
  const out = await worker.fetch(request, env);
  res.writeHead(out.status, Object.fromEntries(out.headers));
  if (!out.body) return res.end();
  const reader = out.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    await new Promise((r) => setTimeout(r, 400)); // show progress like the real thing
    res.write(value);
  }
  res.end();
}).listen(8787, () => console.log("mock planner API on http://localhost:8787"));
