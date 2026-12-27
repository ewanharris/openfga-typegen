// Node module customization hooks: load .fga and fga.mod files as ESM constants.
import { readFile } from "node:fs/promises";
import type { LoadHook } from "node:module";
import { fileURLToPath } from "node:url";
import { transformModFileToJS, transformToJS } from "./index.ts";

export const load: LoadHook = async (url, context, nextLoad) => {
  const isModFile = url.endsWith("/fga.mod");
  if (!url.startsWith("file:") || !(isModFile || url.endsWith(".fga"))) return nextLoad(url, context);
  const file = fileURLToPath(url);
  const source = isModFile ? transformModFileToJS(file) : transformToJS(await readFile(file, "utf8"));
  return { format: "module", source, shortCircuit: true };
};
