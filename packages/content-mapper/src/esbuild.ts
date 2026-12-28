// esbuild plugin: `import { rel } from "./model.fga"` -> plain JS constants.
import { readFile } from "node:fs/promises";
import type { Plugin } from "esbuild";
import { transformToJS } from "./index.ts";
import { errorMessage } from "./ir.ts";
import { modularModelToJS, openModularModel, watchedFiles } from "./mod-file.ts";

export default function openfga(): Plugin {
  return {
    name: "openfga",
    setup(build) {
      build.onLoad({ filter: /\.fga$/ }, async (args) => ({
        contents: transformToJS(await readFile(args.path, "utf8")),
        loader: "js",
      }));
      build.onLoad({ filter: /[\\/]fga\.mod$/ }, (args) => {
        const model = openModularModel(args.path);
        const watchFiles = watchedFiles(model);
        try {
          return { contents: modularModelToJS(model), loader: "js", watchFiles };
        } catch (err) {
          return { errors: [{ text: errorMessage(err) }], watchFiles };
        }
      });
    },
  };
}
