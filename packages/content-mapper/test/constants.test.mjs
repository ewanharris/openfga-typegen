// The `constants` option.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transform, transformToJS } from "../src/index.mjs";

const model = readFileSync(new URL("../example/model.fga", import.meta.url), "utf8");

test("constants: typed-union output is an unchanged prefix", () => {
  const base = transform(model, { fileName: "/x/model.fga" });
  const withConst = transform(model, { fileName: "/x/model.fga", constants: true });
  assert.ok(withConst.text.startsWith(base.text));
  assert.match(withConst.text, /schemaVersion: "1"/);
  assert.match(withConst.text, /export const rel: FgaRelations = \{/);
});

test("constants: verbatim segments are text-identical and ordered in virtual space", () => {
  const { text, mappings } = transform(model, { constants: true });
  let last = 0;
  for (const [vs, vl, os, ol, kind] of mappings) {
    assert.ok(vs >= last);
    last = vs + vl;
    if (kind === 0) assert.equal(text.slice(vs, vs + vl), model.slice(os, os + ol));
  }
  // `define viewer` on document is the target of FgaRelations, rel (and not of refs)
  const at = model.indexOf("viewer", model.indexOf("define viewer", model.indexOf("type document")));
  assert.equal(mappings.filter((m) => m[2] === at).length, 2);
});

test("transformToJS: plain ESM constants", async () => {
  const js = transformToJS(model);
  const mod = await import("data:text/javascript," + encodeURIComponent(js));
  assert.equal(mod.rel.document.viewer, "viewer");
  assert.equal(mod.rel.group.member, "member");
  assert.equal(mod.rel.user, undefined);
});
