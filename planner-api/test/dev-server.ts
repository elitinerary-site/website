// Local server for trying planner.html without real keys: the Worker on :8787 with Claude,
// liteAPI and the members service mocked. Sign in as sophie@example.com; the code is printed here
// and served at GET /dev/last-code. The savings calculator knows one hotel: type "sofitel grand".
import { createServer } from "node:http";
import worker from "../src/index.ts";
import { compareFetch, makeEnv, MemoryKV, newCalls, script } from "./fixtures.ts";

const kv = new MemoryKV();
const calls = newCalls();

createServer(async (req, res) => {
  if (req.url === "/dev/last-code") {
    res.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*" });
    return res.end(calls.codes.at(-1)?.code ?? "");
  }
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const request = new Request("http://localhost:8787" + req.url, {
    method: req.method,
    headers: req.headers as any,
    body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
  });
  const base = makeEnv(script, calls);
  const env = { ...base, FETCH: compareFetch(base.FETCH, []), SERPAPI_KEY: "serp-test", KV: kv, ALLOWED_ORIGINS: "http://localhost:8000" };
  const before = calls.codes.length;
  const out = await worker.fetch(request, env);
  if (calls.codes.length > before) console.log("sign-in code for", calls.codes.at(-1));
  res.writeHead(out.status, Object.fromEntries(out.headers));
  if (!out.body) return res.end();
  const reader = out.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (req.url === "/plan") await new Promise((r) => setTimeout(r, 450)); // pace progress like the real thing
    res.write(value);
  }
  res.end();
}).listen(8787, () => console.log("mock planner API on http://localhost:8787"));
