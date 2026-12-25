// Vite / Rollup plugin: `import { rel } from "./model.fga"` -> plain JS constants.
import { transformToJS } from "./index.ts";

export default function openfga() {
  return {
    name: "openfga",
    transform(code: string, id: string) {
      return id.endsWith(".fga") ? { code: transformToJS(code), map: null } : undefined;
    },
  };
}
