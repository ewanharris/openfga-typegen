// End-to-end renames through `tsc --lsp`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openProject } from "./lsp.ts";
import type { Files, LspProject } from "./lsp.ts";
import { openProject as openInApi } from "./project.ts";
import { transform } from "../src/index.ts";

async function withProject(files: Files, run: (project: LspProject) => Promise<void>, options?: object) {
  const project = await openProject(files, options);
  try {
    await run(project);
  } finally {
    await project.close();
  }
}

test("rename: covers every in-model reference and leaves comments alone", { timeout: 60_000 }, async () => {
  const model = (member: string, view: string) => `model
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
  const usage = (member: string, view: string) => `import { rel } from "./model.fga";\nrel.group.${member};\nrel.doc[${JSON.stringify(view)}];\n`;
  for (const eol of ["\n", "\r\n"]) {
    const files = (member: string, view: string) => ({
      "model.fga": model(member, view).replaceAll("\n", eol),
      "usage.ts": usage(member, view),
    });
    await withProject(files("member", "can.view"), async (project) => {
      assert.deepEqual(await project.rename("usage.ts", "rel.group.m|ember", "participant"), files("participant", "can.view"));
      assert.deepEqual(await project.rename("model.fga", "define can|.view", "read"), files("member", "read"));
      const renamed = await project.rename("model.fga", "group#m|ember]", "participant");
      assert.equal(transform(renamed["model.fga"]!).diagnostics, undefined);
    });
  }
});

// `viewer from parent` reaches a#viewer and b#viewer, and mid's reaches
// b#viewer and c-1#viewer, so those three are one name. The rest are not.
const parents = (viewer: string) => ({
  "model.fga": `model
  schema 1.1
type user
type a
  relations
    define ${viewer}: [user]
    define edit: ${viewer}
type b
  relations
    define ${viewer}: [user]
type c-1
  relations
    define ${viewer}: [user]
type mid
  relations
    define parent: [b, c-1]
    define viewer: ${viewer} from parent
type unrelated
  relations
    define parent: [mid]
    define viewer: [user] or viewer from parent
type doc
  relations
    define parent: [a, b]
    define viewer: [user] or ${viewer} from parent
`,
  "usage.ts": `import { rel } from "./model.fga";
rel.a.${viewer};
rel.b.${viewer};
rel["c-1"].${viewer};
rel.mid.viewer;
rel.unrelated.viewer;
rel.doc.viewer;
`,
});

test("rename: a relation reached through several parent types is renamed on all of them", { timeout: 60_000 }, async () => {
  const files = parents("viewer");
  const expected = parents("reader");
  assert.equal(transform(expected["model.fga"]).diagnostics, undefined);
  await withProject(files, async (project) => {
    const cursors: [file: string, cursor: string][] = [
      ["model.fga", "type a\n  relations\n    define v|iewer"],
      ["model.fga", "type c-1\n  relations\n    define v|iewer"],
      ["model.fga", "define parent: [a, b]\n    define viewer: [user] or v|iewer"],
      ["usage.ts", "rel.b.v|iewer"],
    ];
    for (const [file, cursor] of cursors) {
      assert.deepEqual(await project.rename(file, cursor, "reader"), expected, cursor);
    }
  });
});

test("definition: each parent type's relation still leads to its own line", (t) => {
  const project = openInApi(t, parents("viewer"), { constants: true });
  assert.deepEqual(project.definitions("usage.ts", "rel.a.v|iewer"), ["model.fga:6 viewer"]);
  assert.deepEqual(project.definitions("usage.ts", "rel.b.v|iewer"), ["model.fga:10 viewer"]);
});

test("rename: types that only share a relation name are left alone", { timeout: 60_000 }, async () => {
  const files = parents("viewer");
  await withProject(files, async (project) => {
    const renamed = await project.rename("usage.ts", "rel.doc.v|iewer", "reader");
    assert.equal(renamed["usage.ts"], files["usage.ts"].replace("rel.doc.viewer", "rel.doc.reader"));
    const define = "define parent: [a, b]\n    define ";
    assert.equal(renamed["model.fga"], files["model.fga"].replace(`${define}viewer`, `${define}reader`));
  });
});

test("go to definition on a `relation` key leads to the model, and rename doesn't", { timeout: 60_000 }, async () => {
  const files = {
    "model.fga": `model
  schema 1.1
type user
type folder
  relations
    define viewer: [user]
type doc
  relations
    define editor: [user]
    define viewer: [user] or editor
`,
    "usage.ts": `import type { FgaWriteTuple } from "./model.fga";
export const a: FgaWriteTuple = { object: "doc:1", relation: "editor", user: "user:anne" };
export const b: FgaWriteTuple = { object: "doc:1", relation: "viewer", user: "user:anne" };
`,
  };
  await withProject(files, async (project) => {
    assert.deepEqual(await project.definitions("usage.ts", 'rel|ation: "editor"'), ["model.fga:9 editor"]);
    // TypeScript doesn't use the object to choose between the types.
    assert.deepEqual(await project.definitions("usage.ts", 'rel|ation: "viewer"'), ["model.fga:10 viewer", "model.fga:6 viewer"]);
    // The links don't add anything to a definition inside the model.
    assert.deepEqual(await project.definitions("model.fga", "define vi|ewer: [user] or"), ["model.fga:10 viewer"]);

    // TypeScript may refuse this rename. If it doesn't, the model must stay the same.
    const renamed = await project.rename("usage.ts", 'rel|ation: "editor"', "renamed").catch(() => files);
    assert.equal(renamed["model.fga"], files["model.fga"]);
  });
});

test("go to definition on a `relation` key works in the typed client", { timeout: 60_000 }, async () => {
  const files = {
    "model.fga": `model
  schema 1.1
type user
type doc
  relations
    define written: [user]
    define listed: [user]
    define removed: [user]
    define deleted: [user]
`,
    "usage.ts": `import type { TypedClient } from "@awam/openfga-content-mapper/client";
import type { FgaModel } from "./model.fga";
declare const fga: TypedClient<FgaModel>;
fga.write({
  writes: [{ object: "doc:1", relation: "written", user: "user:anne" }],
  deletes: [{ object: "doc:1", relation: "removed", user: "user:anne" }],
});
fga.writeTuples([{ object: "doc:1", relation: "listed", user: "user:anne" }]);
fga.deleteTuples([{ object: "doc:1", relation: "deleted", user: "user:anne" }]);
`,
  };
  for (const constants of [false, true]) {
    await withProject(files, async (project) => {
      assert.deepEqual(await project.definitions("usage.ts", 'rel|ation: "written"'), ["model.fga:6 written"]);
      assert.deepEqual(await project.definitions("usage.ts", 'rel|ation: "listed"'), ["model.fga:7 listed"]);
      assert.deepEqual(await project.definitions("usage.ts", 'rel|ation: "removed"'), ["model.fga:8 removed"]);
      assert.deepEqual(await project.definitions("usage.ts", 'rel|ation: "deleted"'), ["model.fga:9 deleted"]);
    }, { constants });
  }
});
