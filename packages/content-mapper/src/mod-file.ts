// Reads the files of a modular model from disk.

import { readFileSync, realpathSync } from "node:fs";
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
  /** The result for the files as they are on disk. */
  combined?: ModularModel;
}

/** The absolute path of a file, without symbolic links, so that paths can be compared. */
export function findFile(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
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
  const content = read(file);
  const paths = listModules(content ?? "").names.map(({ name }) => modulePath(file, name));
  return { file, content, modules: new Map(paths.map((p) => [p, read(p)])) };
}

export const watchedFiles = (opened: OpenModularModel): string[] => [opened.file, ...opened.modules.keys()];

/** The model, with other text for one of its files. */
export function withContent(opened: OpenModularModel, file: string, content: string): ModularModel {
  const combine = (modContent: string, modules: Map<string, string | undefined>) =>
    combineModules(modContent, (name) => {
      const module = modulePath(opened.file, name);
      // An unsaved fga.mod can list files that weren't read before.
      return modules.has(module) ? modules.get(module) : read(module);
    });
  if (file === opened.file) {
    if (content !== opened.content) return combine(content, opened.modules);
  } else if (content !== opened.modules.get(file)) {
    return combine(opened.content ?? "", new Map(opened.modules).set(file, content));
  }
  return (opened.combined ??= combine(opened.content ?? "", opened.modules));
}

export function moduleOf(opened: OpenModularModel, model: ModularModel, file: string): Module | undefined {
  return model.modules.find((m) => modulePath(opened.file, m.name) === file);
}

/** A JavaScript module with the `rel` constants. Throws if the model has errors. */
export function modularModelToJS(opened: OpenModularModel): string {
  if (opened.content === undefined) throw new Error(`Can't read ${opened.file}.`);
  const { model, modules, diagnostics } = withContent(opened, opened.file, opened.content);
  if (model) return generateConstantsJS(model);

  const describe = (file: string, content: string, found: Diagnostic[]) =>
    found.map((d) => {
      const before = content.slice(0, d.start).split("\n");
      return `${file}:${before.length}:${before.at(-1)!.length + 1} ${d.messageText}`;
    });
  const problems = [
    ...describe(opened.file, opened.content, diagnostics),
    ...modules.flatMap((m) => describe(modulePath(opened.file, m.name), m.content ?? "", m.diagnostics)),
  ];
  throw new Error(problems.join("\n"));
}

/**
 * Turn a modular model into a JavaScript module that exports the `rel`
 * constants. Throws if the model has errors.
 * @param modFile the path of `fga.mod`
 */
export const transformModFileToJS = (modFile: string): string => modularModelToJS(openModularModel(modFile));
