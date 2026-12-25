// Drives the built server over stdio with the same Content-Length framing tsc uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../dist/server.js", import.meta.url));

// The tests check the results themselves.
type Response = { id: string; result?: any; error?: { code: number; message: string } };

function client() {
  const proc = spawn(process.execPath, [serverPath], { stdio: ["pipe", "pipe", "inherit"] });
  let buf = Buffer.alloc(0);
  const pending = new Map<string, (response: Response) => void>();
  proc.stdout.on("data", (c) => {
    buf = Buffer.concat([buf, c]);
    for (;;) {
      const h = buf.indexOf("\r\n\r\n");
      if (h < 0) return;
      const len = Number(/Content-Length: (\d+)/.exec(buf.subarray(0, h).toString())![1]);
      if (buf.length < h + 4 + len) return;
      const msg: Response = JSON.parse(buf.subarray(h + 4, h + 4 + len).toString());
      buf = buf.subarray(h + 4 + len);
      pending.get(msg.id)?.(msg);
    }
  });
  let id = 0;
  return {
    proc,
    request(method: string, params: object): Promise<Response> {
      const reqId = `t${++id}`;
      const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: reqId, method, params }));
      proc.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
      return new Promise((resolve) => pending.set(reqId, resolve));
    },
    exited: new Promise<number | null>((resolve) => proc.on("exit", (code) => resolve(code))),
  };
}

test("initialize / openProject / transform / closeProject, multiple projects, clean exit on stdin close", async (t) => {
  const c = client();
  t.after(() => c.proc.kill()); // or a failed assertion leaves the server running, and the test hangs
  const init = await c.request("initialize", { positionEncodings: ["utf-8", "utf-16"] });
  assert.deepEqual(init.result, { positionEncoding: "utf-16", diagnosticSource: "openfga" });

  assert.deepEqual((await c.request("openProject", { projectHandle: "a", configFileName: "/a/tsconfig.json", compilerOptions: {} })).result, {});
  const b = await c.request("openProject", { projectHandle: "b", configFileName: "/b/tsconfig.json", options: { mappings: false, bogus: 1 }, compilerOptions: {} });
  assert.deepEqual(b.result.optionDiagnostics.map((d: { path: unknown }) => d.path), [["bogus"]]);

  const src = "model\n  schema 1.1\ntype user\ntype doc\n  relations\n    define viewer: [user]\n";
  const ta = await c.request("transform", { projectHandle: "a", fileName: "/a/m.fga", content: src });
  assert.equal(ta.result.extension, ".ts");
  assert.match(ta.result.text, /export interface FgaModel/);
  assert.ok(ta.result.mappings.length > 0);
  const tb = await c.request("transform", { projectHandle: "b", fileName: "/b/m.fga", content: src });
  assert.equal(tb.result.mappings, undefined, "project b disabled mappings via options");

  const unknown = await c.request("transform", { projectHandle: "nope", fileName: "/x.fga", content: src });
  assert.equal(unknown.error?.code, -32602);

  assert.equal((await c.request("closeProject", { projectHandle: "a" })).result, null);
  assert.equal((await c.request("transform", { projectHandle: "a", fileName: "/a/m.fga", content: src })).error?.code, -32602);

  c.proc.stdin.end();
  assert.equal(await c.exited, 0);
});
