// Node module customization hooks: load .fga and fga.mod files as ESM constants.
import { readFileSync } from "node:fs";
import type { LoadFnOutput, LoadHook, LoadHookSync } from "node:module";
import { fileURLToPath } from "node:url";
import { transformModFileToJS, transformToJS } from "./index.ts";

/** For `registerHooks`, which also covers `require`. */
export const loadSync: LoadHookSync = (url, context, nextLoad) => loadModel(url) ?? nextLoad(url, context);

/** For `register`. */
export const load: LoadHook = (url, context, nextLoad) => loadModel(url) ?? nextLoad(url, context);

function loadModel(url: string): LoadFnOutput | undefined {
  const isModFile = url.endsWith("/fga.mod");
  if (!url.startsWith("file:") || !(isModFile || url.endsWith(".fga"))) return undefined;
  const file = fileURLToPath(url);
  const source = isModFile ? transformModFileToJS(file) : transformToJS(readFileSync(file, "utf8"));
  return { format: "module", source, shortCircuit: true };
}
