// A small client for `tsc --lsp`, for renames and for go to definition as the
// editor does it: TypeScript's API (see project.ts) covers the rest.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const tsc = fileURLToPath(new URL("bin/tsc", import.meta.resolve("typescript/package.json")));

/** File name to content. */
export type Files = Record<string, string>;
export type LspProject = Awaited<ReturnType<typeof openProject>>;

interface Position {
  line: number;
  character: number;
}
interface Location {
  uri: string;
  range: { start: Position; end: Position };
}
interface TextEdit {
  range: { start: Position; end: Position };
  newText: string;
}
interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: { textDocument: { uri: string }; edits: TextEdit[] }[];
}

export async function openProject(files: Files, options: object = {}) {
  const { name }: { name: string } = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "fga-lsp-")));
  const link = path.join(dir, "node_modules", name);
  mkdirSync(path.dirname(link), { recursive: true });
  symlinkSync(packageDir, link, "junction");
  const sdk = "node_modules/@openfga/sdk";
  mkdirSync(path.dirname(path.join(dir, sdk)));
  symlinkSync(path.join(packageDir, sdk), path.join(dir, sdk), "junction");
  const tsconfig = {
    compilerOptions: { module: "nodenext", strict: true, noEmit: true },
    contentMappers: [{ package: name, options: { constants: true, ...options } }],
    include: ["*.ts"],
  };
  writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }

  const proc = spawn(process.execPath, [tsc, "--lsp", "--stdio"], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
  const exited = new Promise((resolve) => proc.on("exit", resolve));
  proc.stdin.on("error", () => {}); // requests report a dead server
  const pending = new Map<number, { resolve: (result: any) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  let buffer = Buffer.alloc(0);
  const send = (message: object) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    proc.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  proc.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const end = headerEnd + 4 + Number(/Content-Length: (\d+)/i.exec(buffer.toString("utf8", 0, headerEnd))![1]);
      if (buffer.length < end) return;
      const message = JSON.parse(buffer.toString("utf8", headerEnd + 4, end));
      buffer = buffer.subarray(end);
      if (message.method && message.id !== undefined) {
        const result = message.method === "workspace/configuration" ? message.params.items.map(() => null) : null;
        send({ id: message.id, result });
      } else {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) waiting?.reject(new Error(message.error.message));
        else waiting?.resolve(message.result);
      }
    }
  });
  exited.then(() => {
    for (const { reject } of pending.values()) reject(new Error("tsc --lsp exited"));
  });
  const request = <T>(method: string, params?: object) =>
    new Promise<T>((resolve, reject) => {
      if (proc.exitCode !== null || proc.signalCode !== null) throw new Error("tsc --lsp exited");
      pending.set(++nextId, { resolve, reject });
      send({ id: nextId, method, params });
    });

  const uriOf = (file: string) => pathToFileURL(path.join(dir, file)).href;
  const fileOf = (uri: string) => path.relative(dir, fileURLToPath(uri)).replaceAll(path.sep, "/");
  /** `marked` is a snippet of the file with `|` at the cursor. */
  const at = (file: string, marked: string) => {
    const text = files[file]!;
    const start = text.indexOf(marked.replace("|", ""));
    if (start < 0) throw new Error(`not found in ${file}: ${marked}`);
    const before = text.slice(0, start + marked.indexOf("|")).split("\n");
    return { textDocument: { uri: uriOf(file) }, position: { line: before.length - 1, character: before.at(-1)!.length } };
  };
  const offset = (text: string, { line, character }: Position) =>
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
  for (const file of Object.keys(files).sort((a, b) => Number(b.endsWith(".ts")) - Number(a.endsWith(".ts")))) {
    const languageId = file.endsWith(".ts") ? "typescript" : "openfga";
    send({ method: "textDocument/didOpen", params: { textDocument: { uri: uriOf(file), languageId, version: 1, text: files[file] } } });
  }

  return {
    /** The files after renaming the symbol at the cursor. */
    async rename(file: string, marked: string, newName: string): Promise<Files> {
      const edit = await request<WorkspaceEdit | null>("textDocument/rename", { ...at(file, marked), newName });
      const result = { ...files };
      const changes: [uri: string, edits: TextEdit[]][] = [
        ...Object.entries(edit?.changes ?? {}),
        ...(edit?.documentChanges ?? []).map((d): [string, TextEdit[]] => [d.textDocument.uri, d.edits]),
      ];
      for (const [uri, edits] of changes) {
        const file = fileOf(uri);
        const text = files[file]!;
        const spans = edits.map((e): [number, number, string] => [offset(text, e.range.start), offset(text, e.range.end), e.newText]);
        spans.sort((a, b) => b[0] - a[0]);
        let next = text.length;
        for (const [start, end, newText] of spans) {
          if (end > next) throw new Error("overlapping edits");
          next = start;
          result[file] = result[file]!.slice(0, start) + newText + result[file]!.slice(end);
        }
      }
      return result;
    },
    /** `file:line text` of each definition of the symbol at the cursor. */
    async definitions(file: string, marked: string): Promise<string[]> {
      const result = await request<Location | Location[] | null>("textDocument/definition", at(file, marked));
      const found = [result ?? []].flat().map(({ uri, range: { start, end } }) => {
        const name = fileOf(uri);
        return `${name}:${start.line + 1} ${files[name]!.split("\n")[start.line]!.slice(start.character, end.character)}`;
      });
      return found.sort();
    },
    async close() {
      await request("shutdown").catch(() => {});
      proc.kill();
      await exited;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
