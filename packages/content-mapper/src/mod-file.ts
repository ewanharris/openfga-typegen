// Reads the files of a modular model from disk.

import { readdirSync, readFileSync, realpathSync } from "node:fs";
import type { Dirent } from "node:fs";
import path from "node:path";
import { generateConstantsJS } from "./constants.ts";
import type { Diagnostic } from "./diagnostics.ts";
import { combineModules, listModules } from "./modular.ts";
import type { ModularModel, Module } from "./modular.ts";

export const MOD_FILE = "fga.mod";

export interface OpenModularModel {
  /** The path of `fga.mod`. */
  file: string;
  /** Undefined if the file can't be read. */
  content: string | undefined;
  /** The path and text of each module, or undefined for one that can't be read. */
  modules: Map<string, string | undefined>;
  /** The result for these files. */
  combined?: Combined;
  /** The same model with the latest unsaved text of `fga.mod`, which can list other modules. */
  edited?: OpenModularModel | undefined;
}

export interface Combined {
  model: ModularModel;
  /** The modules by path. */
  modules: Map<string, Module>;
}

/** The absolute path of a file, without symbolic links, so that paths can be compared. */
export function findFile(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/** Every `fga.mod` in a directory, except in `node_modules`, hidden directories and symbolic links. */
export function searchModFiles(dir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (!entry.isDirectory()) return entry.name === MOD_FILE ? [file] : [];
      return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : searchModFiles(file);
    })
    .sort();
}

function read(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").replace(/^\uFEFF/, ""); // TypeScript also leaves out a byte order mark
  } catch {
    return undefined;
  }
}

const modulePath = (modFile: string, name: string) => findFile(path.resolve(path.dirname(modFile), name));

/** @param modFile the path of `fga.mod` */
export function openModularModel(modFile: string): OpenModularModel {
  const file = findFile(modFile);
  return openModules(file, read(file), new Map());
}

/** @param known modules that were read before */
function openModules(file: string, content: string | undefined, known: OpenModularModel["modules"]): OpenModularModel {
  const paths = listModules(content ?? "").names.map(({ name }) => modulePath(file, name));
  return { file, content, modules: new Map(paths.map((p) => [p, known.has(p) ? known.get(p) : read(p)])) };
}

/** Use other text for `fga.mod`, which can be unsaved. */
export function editModFile(opened: OpenModularModel, content: string): Combined {
  opened.edited = content === opened.content ? undefined : openModules(opened.file, content, opened.modules);
  return combine(opened.edited ?? opened);
}

/** The model that has the module `file`, with `content` as the text of that module. */
export function editModule(opened: OpenModularModel, file: string, content: string): Combined | undefined {
  const { edited } = opened;
  const model = !opened.modules.has(file) && edited ? edited : opened;
  if (!model.modules.has(file)) return undefined;
  if (content === model.modules.get(file)) return combine(model);
  return combine({ file: model.file, content: model.content, modules: new Map(model.modules).set(file, content) });
}

export const watchedFiles = (opened: OpenModularModel): string[] => [opened.file, ...opened.modules.keys()];

export function combine(opened: OpenModularModel): Combined {
  if (opened.combined) return opened.combined;
  const paths = new Map<string, string>(); // name -> path
  const model = combineModules(opened.content ?? "", (name) => {
    const file = modulePath(opened.file, name);
    paths.set(name, file);
    return opened.modules.get(file);
  });
  const modules = new Map(model.modules.map((m) => [paths.get(m.name)!, m]));
  return (opened.combined = { model, modules });
}

/** A JavaScript module with the `rel` constants. Throws if the model has errors. */
export function modularModelToJS(opened: OpenModularModel): string {
  if (opened.content === undefined) throw new Error(`Can't read ${opened.file}.`);
  const { model, modules } = combine(opened);
  if (model.model) return generateConstantsJS(model.model);

  const describe = (file: string, content: string, found: Diagnostic[]) =>
    found.map((d) => {
      const before = content.slice(0, d.start).split("\n");
      return `${file}:${before.length}:${before.at(-1)!.length + 1} ${d.messageText}`;
    });
  const problems = [
    ...describe(opened.file, opened.content, model.diagnostics),
    ...[...modules].flatMap(([file, m]) => describe(file, m.content ?? "", m.diagnostics)),
  ];
  throw new Error(problems.join("\n"));
}

/**
 * Turn a modular model into a JavaScript module that exports the `rel`
 * constants. Throws if the model has errors.
 * @param modFile the path of `fga.mod`
 */
export const transformModFileToJS = (modFile: string): string => modularModelToJS(openModularModel(modFile));
