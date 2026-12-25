// node --import @awam/openfga-content-mapper/register app.js
import { register } from "node:module";
register("./node-hooks.js", import.meta.url);
