#!/usr/bin/env node
// TypeScript 7.1 content mapper process for OpenFGA .fga models.
//
// Spawned by tsc / the language server (see "typescript.contentMapper" in
// package.json). Speaks JSON-RPC 2.0 over stdio. The mapper only ever
// responds: it never sends requests or notifications. One process may serve
// many projects, so per-project state is keyed by projectHandle. Logs go to
// stderr only (stdout is the protocol channel).

import { transform } from "./src/index.mjs";

const log = (...args) => {
  if (process.env.OPENFGA_MAPPER_DEBUG) console.error("[openfga-mapper]", ...args);
};

/** @type {Map<string, { configFileName: string, options: any }>} */
const projects = new Map();

// JSON-RPC error codes
const InvalidParams = -32602;
const MethodNotFound = -32601;
const InternalError = -32603;

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const handlers = {
  initialize(params) {
    log("initialize", JSON.stringify(params));
    const encodings = params?.positionEncodings ?? [];
    if (!encodings.includes("utf-16")) {
      throw new RpcError(InvalidParams, `host does not accept utf-16 positions (offered: ${encodings.join(", ")})`);
    }
    return { positionEncoding: "utf-16", diagnosticSource: "openfga" };
  },

  openProject(params) {
    const { projectHandle, configFileName, options } = params ?? {};
    if (typeof projectHandle !== "string") throw new RpcError(InvalidParams, "projectHandle is required");
    projects.set(projectHandle, { configFileName, options });
    log("openProject", projectHandle, configFileName, JSON.stringify(options));

    /** @type {{ path: (string|number)[], messageText: string, code: number }[]} */
    const optionDiagnostics = [];
    if (options !== undefined && options !== null) {
      if (typeof options !== "object" || Array.isArray(options)) {
        optionDiagnostics.push({ path: [], messageText: "openfga content mapper options must be an object", code: 1 });
      } else {
        for (const key of Object.keys(options)) {
          if (key === "constantSections" || key === "constantKind") {
            // experimental, unchecked
          } else if (key !== "mappings" && key !== "constants") {
            optionDiagnostics.push({ path: [key], messageText: `Unknown openfga content mapper option '${key}'.`, code: 2 });
          } else if (typeof options[key] !== "boolean") {
            optionDiagnostics.push({ path: [key], messageText: `'${key}' must be a boolean.`, code: 3 });
          }
        }
      }
    }
    // Static config: no configIdentity / watchedFiles.
    return optionDiagnostics.length ? { optionDiagnostics } : {};
  },

  transform(params) {
    const { fileName, content, projectHandle } = params ?? {};
    const project = projects.get(projectHandle);
    if (!project) throw new RpcError(InvalidParams, `unknown projectHandle ${projectHandle}`);
    if (typeof content !== "string") throw new RpcError(InvalidParams, "content must be a string");
    const t0 = performance.now();
    const result = transform(content, {
      fileName,
      mappings: project.options?.mappings !== false,
      constants: project.options?.constants === true || process.env.OPENFGA_MAPPER_CONSTANTS === "1",
      constantSections: project.options?.constantSections ?? process.env.OPENFGA_MAPPER_SECTIONS?.split(","),
      constantKind: project.options?.constantKind ?? (process.env.OPENFGA_MAPPER_KIND ? Number(process.env.OPENFGA_MAPPER_KIND) : undefined),
    });
    log("transform", fileName, `${(performance.now() - t0).toFixed(1)}ms`, `diagnostics=${result.diagnostics?.length ?? 0}`);
    return result;
  },

  closeProject(params) {
    projects.delete(params?.projectHandle);
    log("closeProject", params?.projectHandle);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Transport. TS uses LSP-style framing: `Content-Length: N\r\n\r\n<json>`.
// We also accept newline-delimited JSON (handy for poking the server by
// hand) and answer in whichever framing the request used.

let buffer = Buffer.alloc(0);
/** @type {"header" | "ndjson" | undefined} */
let framing;

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  if (framing === "ndjson") {
    process.stdout.write(Buffer.concat([body, Buffer.from("\n")]));
  } else {
    process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]));
  }
}

function dispatch(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch (err) {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `Parse error: ${err.message}` } });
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
    console.error("[openfga-mapper] error in", msg.method, err?.stack ?? err);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: err instanceof RpcError ? err.code : InternalError, message: String(err?.message ?? err) },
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

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  pump();
});
// Exit cleanly when the host closes our stdin.
process.stdin.on("end", () => {
  log("stdin closed, exiting");
  process.exit(0);
});
process.stdout.on("error", (err) => {
  if (err.code === "EPIPE") process.exit(0);
  throw err;
});
