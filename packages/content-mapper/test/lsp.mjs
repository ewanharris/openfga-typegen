// A small client for `tsc --lsp`, for renames: TypeScript's API (see
// project.mjs) covers the rest, but has no rename.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const tsc = fileURLToPath(new URL("bin/tsc", import.meta.resolve("typescript/package.json")));

/** @param {Record<string, string>} files file name -> content */
export async function openProject(files) {
  const { name } = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));
  const dir = mkdtempSync(path.join(tmpdir(), "fga-lsp-"));
  const link = path.join(dir, "node_modules", name);
  mkdirSync(path.dirname(link), { recursive: true });
  symlinkSync(packageDir, link, "junction");
  const tsconfig = {
    compilerOptions: { module: "nodenext", strict: true, noEmit: true },
    contentMappers: [{ package: name, options: { constants: true } }],
    include: ["*.ts"],
  };
  writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);

  const proc = spawn(process.execPath, [tsc, "--lsp", "--stdio"], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
  const exited = new Promise((resolve) => proc.on("exit", resolve));
  proc.stdin.on("error", () => {}); // requests report a dead server
  const pending = new Map();
  let nextId = 0;
  let buffer = Buffer.alloc(0);
  const send = (message) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    proc.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  proc.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const end = headerEnd + 4 + Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, headerEnd))[1]);
      if (buffer.length < end) return;
      const message = JSON.parse(buffer.subarray(headerEnd + 4, end));
      buffer = buffer.subarray(end);
      if (message.method && message.id !== undefined) {
        const result = message.method === "workspace/configuration" ? message.params.items.map(() => null) : null;
        send({ id: message.id, result });
      } else if (pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      }
    }
  });
  exited.then(() => {
    for (const { reject } of pending.values()) reject(new Error("tsc --lsp exited"));
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      if (proc.exitCode !== null || proc.signalCode !== null) throw new Error("tsc --lsp exited");
      pending.set(++nextId, { resolve, reject });
      send({ id: nextId, method, params });
    });

  const uriOf = (file) => pathToFileURL(path.join(dir, file)).href;
  const fileOf = (uri) => path.basename(fileURLToPath(uri));
  /** `marked` is a snippet of the file with `|` at the cursor. */
  const at = (file, marked) => {
    const start = files[file].indexOf(marked.replace("|", ""));
    if (start < 0) throw new Error(`not found in ${file}: ${marked}`);
    const before = files[file].slice(0, start + marked.indexOf("|")).split("\n");
    return { textDocument: { uri: uriOf(file) }, position: { line: before.length - 1, character: before.at(-1).length } };
  };
  const offset = (text, { line, character }) =>
    text.split("\n").slice(0, line).reduce((sum, l) => sum + l.length + 1, 0) + character;

  await request("initialize", {
    processId: process.pid,
    rootUri: pathToFileURL(dir).href,
    capabilities: {},
    initializationOptions: { runExternalCode: true },
    workspaceFolders: [{ uri: pathToFileURL(dir).href, name: "test" }],
  });
  send({ method: "initialized", params: {} });
  // Open TypeScript files first: they bring model.fga into the project.
  for (const file of Object.keys(files).sort((a, b) => b.endsWith(".ts") - a.endsWith(".ts"))) {
    const languageId = file.endsWith(".ts") ? "typescript" : "openfga";
    send({ method: "textDocument/didOpen", params: { textDocument: { uri: uriOf(file), languageId, version: 1, text: files[file] } } });
  }

  return {
    /** The files after renaming the symbol at the cursor. */
    async rename(file, marked, newName) {
      const edit = await request("textDocument/rename", { ...at(file, marked), newName });
      const result = { ...files };
      const changes = [
        ...Object.entries(edit?.changes ?? {}),
        ...(edit?.documentChanges ?? []).map((d) => [d.textDocument.uri, d.edits]),
      ];
      for (const [uri, edits] of changes) {
        const text = files[fileOf(uri)];
        const spans = edits.map((e) => [offset(text, e.range.start), offset(text, e.range.end), e.newText]);
        spans.sort((a, b) => b[0] - a[0]);
        let next = text.length;
        for (const [start, end, newText] of spans) {
          if (end > next) throw new Error("overlapping edits");
          next = start;
          result[fileOf(uri)] = result[fileOf(uri)].slice(0, start) + newText + result[fileOf(uri)].slice(end);
        }
      }
      return result;
    },
    async close() {
      await request("shutdown").catch(() => {});
      proc.kill();
      await exited;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
