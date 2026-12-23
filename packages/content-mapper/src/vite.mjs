// Vite / Rollup plugin: `import { rel } from "./model.fga"` -> plain JS constants.
import { transformToJS } from "./index.mjs";

export default function openfga() {
  return {
    name: "openfga",
    transform(code, id) {
      if (id.endsWith(".fga")) return { code: transformToJS(code), map: null };
    },
  };
}
