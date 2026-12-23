// End-to-end renames through `tsc --lsp`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openProject } from "./lsp.mjs";
import { transform } from "../src/index.mjs";

async function withProject(files, run) {
  const project = await openProject(files);
  try {
    await run(project);
  } finally {
    await project.close();
  }
}

test("rename: covers every in-model reference and leaves comments alone", { timeout: 60_000 }, async () => {
  const model = (member, view) => `model
  schema 1.1
type user
type group
  relations
    define ${member}: [user, group#${member}] # member of the group
type doc
  relations
    define parent: [doc]
    define owner: [
      user,
      # group#member
      group#${member} # not user#member
    ]
    define ${view}: [user] or owner # can.view or member
    define edit: (${view} and owner) but not ${view} from parent
`;
  const usage = (member, view) => `import { rel } from "./model.fga";\nrel.group.${member};\nrel.doc[${JSON.stringify(view)}];\n`;
  for (const eol of ["\n", "\r\n"]) {
    const files = (member, view) => ({
      "model.fga": model(member, view).replaceAll("\n", eol),
      "usage.ts": usage(member, view),
    });
    await withProject(files("member", "can.view"), async (project) => {
      assert.deepEqual(await project.rename("usage.ts", "rel.group.m|ember", "participant"), files("participant", "can.view"));
      assert.deepEqual(await project.rename("model.fga", "define can|.view", "read"), files("member", "read"));
      const renamed = await project.rename("model.fga", "group#m|ember]", "participant");
      assert.equal(transform(renamed["model.fga"]).diagnostics, undefined);
    });
  }
});
