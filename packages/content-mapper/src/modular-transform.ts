// The TypeScript for the files of a modular model: `fga.mod`, which exports the
// types of the whole model, and the modules.
//
// TypeScript shows the errors of a file only if the file is part of the project,
// and mappings can only point to the file itself. So `fga.mod` imports every
// module, and each module has its own errors and names.

import { posix } from "node:path";
import { generateModularConstants, generateModule, linkRelations } from "./constants.ts";
import type { LinkedGroup } from "./constants.ts";
import type { Model } from "./ir.ts";
import { modulePosixPath } from "./modular.ts";
import type { ModularModel, Module } from "./modular.ts";
import { buildConstantMappings, fallback, SpanKindAlias } from "./transform.ts";
import type { TransformOptions, TransformResult } from "./transform.ts";
import { defaultHeader, generate } from "./typescript.ts";

const linkedGroups = (model: Model, modules: Module[]): LinkedGroup[] =>
  linkRelations(model, modules.flatMap((m) => m.defs?.refs ?? []));

/** @param content the text of `fga.mod` */
export function transformModFile(content: string, { model, modules, diagnostics }: ModularModel, opts: TransformOptions): TransformResult {
  const imports = modules.filter((m) => m.content !== undefined).map((m) => `./${modulePosixPath(m.name)}`);
  const importAll = imports.map((path) => `import type {} from ${JSON.stringify(path)};\n`).join("");
  if (!model) {
    const result: TransformResult = { text: fallback(opts) + importAll, extension: ".ts" };
    if (diagnostics.length > 0) result.diagnostics = diagnostics;
    return result;
  }

  const { text, anchors } = generate(model, { header: defaultHeader("fga.mod") });
  const constants = opts.constants ? generateModularConstants(linkedGroups(model, modules), imports) : importAll;
  const result: TransformResult = { text: text + constants, extension: ".ts" };
  if (opts.mappings !== false) {
    const name = anchors.find((a) => a.kind === "model");
    const start = content.search(/\bschema\b/);
    result.mappings = name && start >= 0 ? [[name.start, name.length, start, "schema".length, SpanKindAlias]] : [];
  }
  return result;
}

export function transformModule(module: Module, { model, modules }: ModularModel, opts: TransformOptions): TransformResult {
  const result: TransformResult = { text: "export {};\n", extension: ".ts" };
  if (module.diagnostics.length > 0) result.diagnostics = module.diagnostics;
  if (!model || !module.defs || !opts.constants) return result;

  const up = posix.relative(posix.dirname(modulePosixPath(module.name)), "fga.mod");
  const modFile = up.startsWith("../") ? up : `./${up}`;
  const { text, anchors } = generateModule(model, module.defs, linkedGroups(model, modules), modFile);
  result.text = text;
  if (opts.mappings !== false) result.mappings = buildConstantMappings(anchors, module.defs);
  return result;
}
