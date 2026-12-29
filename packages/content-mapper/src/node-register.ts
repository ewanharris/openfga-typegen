// node --import @awam/openfga-content-mapper/register app.js
import module from "node:module";
import { loadSync } from "./node-hooks.ts";

// Node before 22.15 only has `register`, which doesn't cover `require`.
const registerHooks = module.registerHooks as typeof module.registerHooks | undefined;
if (registerHooks) registerHooks({ load: loadSync });
else module.register("./node-hooks.js", import.meta.url);
