#!/usr/bin/env node
// TypeScript 7.1 content mapper process for OpenFGA .fga models.
//
// Spawned by tsc / the language server (see "typescript.contentMapper" in
// package.json). Speaks JSON-RPC 2.0 over stdio. The mapper only ever
// responds: it never sends requests or notifications. One process may serve
// many projects, so per-project state is keyed by projectHandle. Logs go to
// stderr only (stdout is the protocol channel).

import { createHash } from "node:crypto";
import path from "node:path";
import { DiagnosticCode } from "./diagnostics.ts";
import type { Diagnostic } from "./diagnostics.ts";
import { errorMessage } from "./ir.ts";
import { blankComments } from "./locate.ts";
import { combine, editModFile, editModule, findFile, MOD_FILE, openModularModel, searchModFiles, watchedFiles } from "./mod-file.ts";
import type { OpenModularModel } from "./mod-file.ts";
import type { Module } from "./modular.ts";
import { transformModFile, transformModule } from "./modular-transform.ts";
import { transform } from "./transform.ts";
import type { TransformResult } from "./transform.ts";

const log = (...args: unknown[]) => {
  if (process.env.OPENFGA_MAPPER_DEBUG) console.error("[openfga-mapper]", ...args);
};

interface Project {
  mappings: boolean;
  constants: boolean;
  /** The directory of tsconfig.json. */
  dir: string;
  modularModels: OpenModularModel[];
  /** Whether `modularModels` comes from a search of `dir` instead of the option. */
  searched: boolean;
}
const projects = new Map<string, Project>();

// JSON-RPC error codes
const InvalidParams = -32602;
const MethodNotFound = -32601;
const InternalError = -32603;

class RpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

// Everything here comes from another process, so fields are checked before use.
type Params = Record<string, unknown> | null | undefined;

interface OptionDiagnostic {
  path: (string | number)[];
  messageText: string;
  code: number;
}

/** Read the models in the `modularModels` option, and report the ones that can't be used. */
function openModularModels(project: Project, value: unknown): OptionDiagnostic[] {
  const option = "modularModels";
  if (!Array.isArray(value)) {
    return [{ path: [option], messageText: `'${option}' must be a list of paths to ${MOD_FILE} files.`, code: 3 }];
  }
  return value.flatMap((entry: unknown, i): OptionDiagnostic[] => {
    if (typeof entry !== "string" || path.basename(entry) !== MOD_FILE) {
      return [{ path: [option, i], messageText: `Expected the path of an ${MOD_FILE} file.`, code: 3 }];
    }
    const model = openModularModel(path.resolve(project.dir, entry));
    project.modularModels.push(model);
    return model.content === undefined ? [{ path: [option, i], messageText: `Can't read ${model.file}.`, code: 4 }] : [];
  });
}

/**
 * The problems that a module has in every model it is part of. The others are
 * shown in the `fga.mod` of their model, because the project may not use it.
 * @param modules the module in each model
 */
function sharedDiagnostics([module, ...others]: [Module, ...Module[]]): Diagnostic[] {
  const same = (a: Diagnostic, b: Diagnostic) => a.messageText === b.messageText && a.start === b.start && a.length === b.length;
  return module.diagnostics.filter((d) => others.every((other) => other.diagnostics.some((o) => same(d, o))));
}

/** `content` can be newer than the file, if it's open in an editor. */
function transformFile(project: Project, fileName: string | undefined, content: string): TransformResult {
  if (fileName !== undefined) {
    const file = findFile(fileName);
    for (const opened of project.modularModels) {
      if (file === opened.file) {
        const { model, modules } = editModFile(opened, content);
        const others = project.modularModels.filter((other) => other !== opened).map(combine);
        const hidden = [...modules].flatMap(([moduleFile, module]) => {
          const shown = sharedDiagnostics([module, ...others.flatMap((other) => other.modules.get(moduleFile) ?? [])]);
          return module.diagnostics
            .filter((d) => !shown.includes(d))
            .map((d) => ({ ...d, messageText: `In '${module.name}': ${d.messageText}`, ...module.at }));
        });
        return transformModFile(content, { ...model, diagnostics: [...model.diagnostics, ...hidden] }, project);
      }
    }
    const found = project.modularModels.flatMap((opened) => {
      const combined = editModule(opened, file, content);
      const module = combined?.modules.get(file);
      return combined && module ? [{ model: combined.model, module }] : [];
    });
    // A module can be part of several models. Prefer one without errors, because
    // its fga.mod needs the names from this module.
    const main = found.find(({ model }) => model.model) ?? found[0];
    if (main) {
      const result = transformModule(main.module, main.model, project);
      const diagnostics = sharedDiagnostics([main.module, ...found.map(({ module }) => module)]);
      if (diagnostics.length > 0) result.diagnostics = diagnostics;
      else delete result.diagnostics;
      return result;
    }
    const problem = (messageText: string): TransformResult => ({
      text: "export {};\n",
      extension: ".ts",
      diagnostics: [{ messageText, start: 0, length: content.split(/\r?\n/, 1)[0]!.length, code: DiagnosticCode.Validation }],
    });
    if (path.basename(file) === MOD_FILE) {
      const relative = path.relative(findFile(project.dir), file).replaceAll(path.sep, "/");
      if (project.searched && !relative.startsWith("../") && !path.isAbsolute(relative)) {
        return problem(`This file is new, or in a directory that isn't searched. Restart TypeScript, or list the file in the 'modularModels' option.`);
      }
      const entry = JSON.stringify(relative.startsWith("../") ? relative : `./${relative}`);
      return problem(`Add this file to the options of the openfga content mapper in tsconfig.json: "modularModels": [${entry}].`);
    }
    // The mapper gets every .mod file in the project, such as Go's go.mod.
    if (file.endsWith(".mod")) return { text: "export {};\n", extension: ".ts" };
    if (/^\s*module\s/.test(blankComments(content))) {
      // If an fga.mod has an error, it isn't known which modules it lists.
      if (project.modularModels.some((m) => m.modules.size === 0 && file.startsWith(path.dirname(m.file) + path.sep))) return { text: "export {};\n", extension: ".ts" };
      return problem(`This module isn't in any ${MOD_FILE} file that this project uses.`);
    }
  }
  return transform(content, { fileName, ...project });
}

const handlers: Record<string, (params: Params) => unknown> = {
  initialize(params) {
    log("initialize", JSON.stringify(params));
    const encodings: unknown[] = Array.isArray(params?.positionEncodings) ? params.positionEncodings : [];
    if (!encodings.includes("utf-16")) {
      throw new RpcError(InvalidParams, `host does not accept utf-16 positions (offered: ${encodings.join(", ")})`);
    }
    return { positionEncoding: "utf-16", diagnosticSource: "openfga" };
  },

  openProject(params) {
    const { projectHandle, configFileName, options } = params ?? {};
    if (typeof projectHandle !== "string") throw new RpcError(InvalidParams, "projectHandle is required");
    const dir = path.dirname(typeof configFileName === "string" && configFileName ? configFileName : path.resolve("tsconfig.json"));
    const project: Project = { mappings: true, constants: false, dir, modularModels: [], searched: false };
    projects.set(projectHandle, project);
    log("openProject", projectHandle, configFileName, JSON.stringify(options));

    const optionDiagnostics: OptionDiagnostic[] = [];
    if (options !== undefined && options !== null) {
      if (typeof options !== "object" || Array.isArray(options)) {
        optionDiagnostics.push({ path: [], messageText: "openfga content mapper options must be an object", code: 1 });
      } else {
        for (const [key, value] of Object.entries(options)) {
          if (key === "modularModels") {
            optionDiagnostics.push(...openModularModels(project, value));
          } else if (key !== "mappings" && key !== "constants") {
            optionDiagnostics.push({ path: [key], messageText: `Unknown openfga content mapper option '${key}'.`, code: 2 });
          } else if (typeof value !== "boolean") {
            optionDiagnostics.push({ path: [key], messageText: `'${key}' must be a boolean.`, code: 3 });
          } else {
            project[key] = value;
          }
        }
      }
    }
    // TypeScript wants to know which files to watch before it sends any, so the
    // imports aren't known yet. Without a tsconfig.json, `dir` could be any directory.
    if (configFileName && !(options && Object.hasOwn(options, "modularModels"))) {
      project.modularModels = searchModFiles(dir).map(openModularModel);
      project.searched = true;
    }
    // The modules are the only thing outside the transformed file that its
    // output depends on. TypeScript opens the project again when one changes.
    const sources = project.modularModels.map((m) => [m.file, m.content ?? null, [...m.modules].map(([k, v]) => [k, v ?? null])]);
    return {
      configIdentity: createHash("sha256").update(JSON.stringify(sources)).digest("hex"),
      watchedFiles: project.modularModels.flatMap(watchedFiles).map((file) => file.replaceAll(path.sep, "/")),
      ...(optionDiagnostics.length ? { optionDiagnostics } : {}),
    };
  },

  transform(params) {
    const { fileName, content, projectHandle } = params ?? {};
    const project = typeof projectHandle === "string" ? projects.get(projectHandle) : undefined;
    if (!project) throw new RpcError(InvalidParams, `unknown projectHandle ${projectHandle}`);
    if (typeof content !== "string") throw new RpcError(InvalidParams, "content must be a string");
    const t0 = performance.now();
    const result = transformFile(project, typeof fileName === "string" ? fileName : undefined, content);
    log("transform", fileName, `${(performance.now() - t0).toFixed(1)}ms`, `diagnostics=${result.diagnostics?.length ?? 0}`);
    return result;
  },

  closeProject(params) {
    if (typeof params?.projectHandle === "string") projects.delete(params.projectHandle);
    log("closeProject", params?.projectHandle);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Transport. TS uses LSP-style framing: `Content-Length: N\r\n\r\n<json>`.
// We also accept newline-delimited JSON (handy for poking the server by
// hand) and answer in whichever framing the request used.

let buffer = Buffer.alloc(0);
let framing: "header" | "ndjson" | undefined;

function send(msg: object): void {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  if (framing === "ndjson") {
    process.stdout.write(Buffer.concat([body, Buffer.from("\n")]));
  } else {
    process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]));
  }
}

function dispatch(raw: string): void {
  let msg: { id?: string | number | null; method: string; params?: Params };
  try {
    msg = JSON.parse(raw);
  } catch (err) {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `Parse error: ${errorMessage(err)}` } });
    return;
  }
  const isRequest = msg.id !== undefined && msg.id !== null;
  const handler = Object.hasOwn(handlers, msg.method) ? handlers[msg.method] : undefined;
  if (!isRequest) {
    // Notifications (e.g. "exit") need no reply.
    log("notification", msg.method);
    if (msg.method === "exit") process.exit(0);
    return;
  }
  if (!handler) {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: MethodNotFound, message: `Method not found: ${msg.method}` } });
    return;
  }
  try {
    const result = handler(msg.params);
    send({ jsonrpc: "2.0", id: msg.id, result: result === undefined ? null : result });
  } catch (err) {
    console.error("[openfga-mapper] error in", msg.method, err);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: err instanceof RpcError ? err.code : InternalError, message: errorMessage(err) },
    });
  }
}

const HEADER_END = Buffer.from("\r\n\r\n");

function pump() {
  for (;;) {
    if (buffer.length === 0) return;
    if (framing === undefined) {
      // Skip leading whitespace, then decide from the first byte.
      let i = 0;
      while (i < buffer.length && (buffer[i] === 0x0a || buffer[i] === 0x0d || buffer[i] === 0x20)) i++;
      if (i === buffer.length) return;
      framing = buffer[i] === 0x7b /* { */ ? "ndjson" : "header";
      log("framing detected:", framing);
    }
    if (framing === "ndjson") {
      const nl = buffer.indexOf(0x0a);
      if (nl === -1) return;
      const line = buffer.subarray(0, nl).toString("utf8").trim();
      buffer = buffer.subarray(nl + 1);
      if (line) dispatch(line);
      continue;
    }
    const headerEnd = buffer.indexOf(HEADER_END);
    if (headerEnd === -1) return;
    const header = buffer.subarray(0, headerEnd).toString("ascii");
    const m = /content-length:\s*(\d+)/i.exec(header);
    if (!m) {
      console.error("[openfga-mapper] bad header:", JSON.stringify(header));
      buffer = buffer.subarray(headerEnd + HEADER_END.length);
      continue;
    }
    const len = Number(m[1]);
    const start = headerEnd + HEADER_END.length;
    if (buffer.length < start + len) return;
    const body = buffer.subarray(start, start + len).toString("utf8");
    buffer = buffer.subarray(start + len);
    dispatch(body);
  }
}

process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  pump();
});
// Exit cleanly when the host closes our stdin.
process.stdin.on("end", () => {
  log("stdin closed, exiting");
  process.exit(0);
});
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EPIPE") process.exit(0);
  throw err;
});
