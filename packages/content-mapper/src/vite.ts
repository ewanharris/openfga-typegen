// Vite / Rollup plugin: `import { rel } from "./model.fga"` -> plain JS constants.
import { transformToJS } from "./index.ts";
import { modularModelToJS, openModularModel, watchedFiles } from "./mod-file.ts";

/** The part of Rollup's plugin context that this uses. */
interface Context {
  addWatchFile(id: string): void;
}

export default function openfga() {
  return {
    name: "openfga",
    transform(this: Context, code: string, id: string) {
      if (/[\\/]fga\.mod$/.test(id)) {
        const model = openModularModel(id);
        for (const file of watchedFiles(model)) this.addWatchFile(file);
        return { code: modularModelToJS(model), map: null };
      }
      return id.endsWith(".fga") ? { code: transformToJS(code), map: null } : undefined;
    },
  };
}
