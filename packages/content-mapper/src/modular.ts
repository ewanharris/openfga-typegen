// Combines the files of a modular model (`fga.mod` and the modules it lists)
// into one model, and finds the problems in each file.
//
// The transformer's transformModuleFilesToModel does this too, but version 0.2.3
// gives some errors the wrong file or line, and has the entry point check that
// validate.ts avoids. So this follows the Go version of the same function.

import { posix } from "node:path";
import { errors, transformer } from "@openfga/syntax-transformer";
import type { TypeDefinition } from "@openfga/sdk";
import { DiagnosticCode, toDiagnostics } from "./diagnostics.ts";
import type { Diagnostic } from "./diagnostics.ts";
import { errorMessage, from } from "./ir.ts";
import type { Model, ModelJSON } from "./ir.ts";
import { blankComments, locateDefinitions } from "./locate.ts";
import type { Definitions, Span } from "./locate.ts";
import { impossibleRelations, onlyUnusedConditions, rejectBuiltInTypeNames, undefinedBuiltIns, validateWithoutEntryPoints } from "./validate.ts";

/** One of the files that `fga.mod` lists. */
export interface Module {
  /** The path in `fga.mod`, relative to that file. */
  name: string;
  /** Where `fga.mod` lists it. */
  at: Span;
  /** Undefined if the file can't be read. */
  content: string | undefined;
  /** Undefined if the file has syntax errors or isn't a module. */
  defs: Definitions | undefined;
  diagnostics: Diagnostic[];
}

export interface ModularModel {
  modules: Module[];
  /** Problems in `fga.mod` itself. */
  diagnostics: Diagnostic[];
  /** Undefined if any of the files has an error. */
  model: Model | undefined;
}

const START: Span = { start: 0, length: 0 };

/**
 * @param content the text of `fga.mod`
 * @param read returns the text of a module, given its path in `fga.mod`
 */
export function combineModules(content: string, read: (name: string) => string | undefined): ModularModel {
  const { names, diagnostics } = listModules(content);
  const modules = new Map<string, Module>();
  for (const { name, at } of names) {
    const file = modulePosixPath(name);
    const text = read(name);
    if (modules.has(file)) {
      diagnostics.push({ messageText: `The module '${name}' is listed twice.`, ...at, code: DiagnosticCode.Validation });
      continue;
    }
    if (text === undefined) {
      diagnostics.push({ messageText: `Can't read the module '${name}'.`, ...at, code: DiagnosticCode.Validation });
    }
    modules.set(file, { name, at, content: text, defs: undefined, diagnostics: [] });
  }
  return combine([...modules.values()], diagnostics);
}

function combine(modules: Module[], diagnostics: Diagnostic[]): ModularModel {
  const result: ModularModel = { modules, diagnostics, model: undefined };
  const failed = () => diagnostics.length > 0 || modules.some((m) => m.diagnostics.length > 0);

  // Each step needs a model without the problems that the one before looks for.
  const json = merge(modules);
  if (failed()) return result;
  try {
    validateModel(json, result);
    if (!failed()) result.model = from(json);
  } catch (err) {
    diagnostics.push({ messageText: `openfga: ${errorMessage(err)}`, ...START, code: DiagnosticCode.Generate });
  }
  return result;
}

/** The path of a module relative to `fga.mod`, in the form that imports use. Windows also allows `wiki\\pages.fga`. */
export const modulePosixPath = (name: string) => posix.normalize(name.replaceAll("\\", "/"));

/** The names of the modules that `fga.mod` lists. */
export function listModules(content: string): { names: { name: string; at: Span }[]; diagnostics: Diagnostic[] } {
  try {
    const { contents } = transformer.transformModFileToJSON(content);
    const names = contents.value.map(({ value, line, column }) => {
      // toDiagnostics turns lines and columns into offsets
      const [at] = toDiagnostics(new errors.FGAModFileValidationSingleError({ msg: "", line, column }), content);
      return { name: value, at: { start: at!.start, length: at!.length } };
    });
    return { names, diagnostics: [] };
  } catch (err) {
    const diagnostics = toDiagnostics(err, content).map((d) => {
      // The transformer uses one-based positions for YAML syntax errors, unlike for
      // all others. The message has the same position, followed by the source line.
      const [, messageText, line, column] = /^(.*) at line (\d+), column (\d+):\n/s.exec(d.messageText) ?? [];
      if (messageText === undefined) return { ...d, code: DiagnosticCode.Validation };
      const lines = content.split("\n").slice(0, Number(line) - 1);
      const start = lines.reduce((sum, l) => sum + l.length + 1, 0) + Number(column) - 1;
      return { messageText, start, length: 0, code: DiagnosticCode.Syntax };
    });
    return { names: [], diagnostics };
  }
}

/** Put the types and conditions of all modules together. Reports names that clash or don't exist. */
function merge(modules: Module[]): ModelJSON {
  const types = new Map<string, TypeDefinition>();
  const conditions = new Map<string, NonNullable<ModelJSON["conditions"]>[string]>();
  const extensions: { module: Module; defs: Definitions; extension: TypeDefinition }[] = [];
  const report = (module: Module, messageText: string, at: Span = START) =>
    module.diagnostics.push({ messageText, start: at.start, length: at.length, code: DiagnosticCode.Validation });

  for (const module of modules) {
    if (module.content === undefined) continue;
    let parsed: ReturnType<typeof transformer.transformModularDSLToJSONObject>;
    try {
      rejectBuiltInTypeNames(module.content);
      parsed = transformer.transformModularDSLToJSONObject(module.content);
    } catch (err) {
      module.diagnostics.push(...toDiagnostics(err, module.content));
      continue;
    }
    const defs = locateDefinitions(module.content);
    if (!defs.module) {
      report(module, "file is not a module", defs.model ?? START);
      continue;
    }
    module.defs = defs;

    for (const type of parsed.authorizationModel.type_definitions ?? []) {
      if (parsed.typeDefExtensions.has(type.type)) {
        extensions.push({ module, defs, extension: type });
      } else if (types.has(type.type)) {
        report(module, `duplicate type definition ${type.type}`, defs.types.get(type.type));
      } else {
        // The transformer adds the file to its errors.
        types.set(type.type, { ...type, metadata: { ...type.metadata, source_info: { file: module.name } } });
      }
    }
    for (const [name, condition] of Object.entries(parsed.authorizationModel.conditions ?? {})) {
      if (conditions.has(name)) report(module, `duplicate condition ${name}`, defs.conditions.get(name));
      else conditions.set(name, condition);
    }
  }

  for (const { module, defs, extension } of extensions) {
    const type = types.get(extension.type);
    if (!type) {
      report(module, `extended type ${extension.type} does not exist`, defs.types.get(extension.type));
      continue;
    }
    const relations = { ...type.relations };
    const metadata = { ...type.metadata?.relations };
    for (const [name, relation] of Object.entries(extension.relations ?? {})) {
      if (Object.hasOwn(relations, name)) {
        report(module, `relation ${name} already exists on type ${type.type}`, defs.relations.get(`${type.type}#${name}`));
        continue;
      }
      relations[name] = relation;
      metadata[name] = { ...extension.metadata?.relations?.[name], source_info: { file: module.name } };
    }
    types.set(type.type, { ...type, relations, metadata: { ...type.metadata, relations: metadata } });
  }

  return { schema_version: "1.2", type_definitions: [...types.values()], conditions: Object.fromEntries(conditions) };
}

function validateModel(json: ModelJSON, { modules, diagnostics }: ModularModel): void {
  const report = (at: Place | undefined, messageText: string) =>
    (at?.module.diagnostics ?? diagnostics).push({
      messageText,
      start: at?.start ?? 0,
      length: at?.length ?? 0,
      code: DiagnosticCode.Validation,
    });

  const found = validateWithoutEntryPoints(json);
  const undefinedNames = modules.flatMap((module) =>
    module.defs ? undefinedBuiltIns(json, module.defs).map(({ at, msg }) => ({ at: { module, ...at }, msg })) : [],
  );
  for (const { at, msg } of undefinedNames) report(at, msg);
  if (undefinedNames.length === 0 && onlyUnusedConditions(found)) {
    for (const { type, relation, msg } of impossibleRelations(json)) report(findRelation(modules, type, relation), msg);
  }
  for (const error of found) report(findError(modules, error), error.msg);
}

type Place = Span & { module: Module };

function findRelation(modules: Module[], type: string, relation: string): Place | undefined {
  return find(modules, (defs) => defs.relations.get(`${type}#${relation}`));
}

function find(modules: Module[], get: (defs: Definitions) => Span | undefined): Place | undefined {
  for (const module of modules) {
    const at = module.defs && get(module.defs);
    if (at) return { module, start: at.start, length: at.length };
  }
  return undefined;
}

/** Where to show an error of the transformer. It names what is wrong, but has no position in the modules. */
function findError(modules: Module[], { metadata, file, msg }: errors.ModelValidationSingleError): Place | undefined {
  if (!metadata) return undefined;
  const { symbol, relation, errorType } = metadata;
  // For an invalid `type#relation`, `type` is the one that was referred to.
  const type = metadata.offendingType ?? metadata.type;
  const { ConditionNotUsed, ReservedRelationKeywords, TuplesetNotDirect } = errors.ValidationError;
  if (errorType === ConditionNotUsed) return find(modules, (defs) => defs.conditions.get(symbol));
  if (type === undefined || relation === undefined) {
    // An invalid or reserved name. Only the message for an invalid name of a relation has its type.
    const [, invalid] = /^relation '.*' of type '(.*)' does not match/.exec(msg) ?? [];
    if (invalid !== undefined) return findRelation(modules, invalid, symbol);
    const owner = modules.filter((m) => m.name === file);
    return find(owner, (defs) =>
      errorType === ReservedRelationKeywords
        ? [...defs.relations].find(([key]) => key.endsWith(`#${symbol}`))?.[1]
        : defs.types.get(symbol),
    );
  }

  const place = findRelation(modules, type, relation);
  const body = place?.module.defs?.relations.get(`${type}#${relation}`)?.body;
  if (!place || !body) return place;
  const words = symbol.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = `(?<![\\w./-])${words.join("\\s+")}(?![\\w./-])`;
  const text = blankComments(place.module.content ?? "").slice(body.start, body.start + body.length);
  const match = new RegExp(errorType === TuplesetNotDirect ? `(?<=\\bfrom\\s+)${pattern}` : pattern).exec(text);
  return match ? { module: place.module, start: body.start + match.index, length: match[0].length } : place;
}
