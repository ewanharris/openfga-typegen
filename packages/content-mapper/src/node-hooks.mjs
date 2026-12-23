// Node module customization hooks: load .fga files as ESM constants.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { transformToJS } from "./index.mjs";

export async function load(url, context, nextLoad) {
  if (!url.startsWith("file:") || !url.endsWith(".fga")) return nextLoad(url, context);
  const source = transformToJS(await readFile(fileURLToPath(url), "utf8"));
  return { format: "module", source, shortCircuit: true };
}
