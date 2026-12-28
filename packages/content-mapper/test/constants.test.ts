// The `constants` option.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transform, transformToJS } from "../src/index.ts";

const model = readFileSync(new URL("../example/model.fga", import.meta.url), "utf8");

test("constants: typed-union output is an unchanged prefix", () => {
  const base = transform(model, { fileName: "/x/model.fga" });
  const withConst = transform(model, { fileName: "/x/model.fga", constants: true });
  assert.ok(withConst.text.startsWith(base.text));
  assert.match(withConst.text, /schemaVersion: "1"/);
  assert.match(withConst.text, /export const rel: FgaRelations = \{/);
});

test("constants: verbatim segments are text-identical and ordered in virtual space", () => {
  const { text, mappings = [] } = transform(model, { constants: true });
  let last = 0;
  for (const [vs, vl, os, ol, kind] of mappings) {
    assert.ok(vs >= last);
    last = vs + vl;
    if (kind === 0) assert.equal(text.slice(vs, vs + vl), model.slice(os, os + ol));
  }
  // `define viewer` on document is the target of FgaRelations, rel (and not of refs)
  const at = model.indexOf("viewer", model.indexOf("define viewer", model.indexOf("type document")));
  assert.equal(mappings.filter((m) => m[2] === at && m[4] === 0).length, 2);
});

test("transformToJS: plain ESM constants", async () => {
  const js = transformToJS(model);
  const mod = await import("data:text/javascript," + encodeURIComponent(js));
  assert.equal(mod.rel.document.viewer, "viewer");
  assert.equal(mod.rel.group.member, "member");
  assert.equal(mod.rel.user, undefined);
});

const linkedModel = `model
  schema 1.1
type user
type a.b
  relations
    define edit: [user]
    define viewer: [user]
type c
  relations
    define viewer: [user]
type d
  relations
    define viewer: [user]
type doc
  relations
    define parent: [a.b, c]
    define only: [d, user]
    define x: viewer from parent or viewer from only
`;

test("constants: relations that `x from y` reaches on several types share a base interface", () => {
  const { text } = transform(linkedModel, { constants: true });
  assert.match(text, /interface FgaLinkedRelation1 \{ readonly "viewer": "viewer" \}/);
  assert.match(text, /interface FgaRelations_a\$2eb extends FgaLinkedRelation1 \{/);
  assert.match(text, /interface FgaRelations_c extends FgaLinkedRelation1 \{/);
  // `only` reaches viewer on one type, so d keeps the plain form
  assert.doesNotMatch(text, /FgaRelations_d|FgaLinkedRelation2/);
  // the common case has no extra declarations
  assert.doesNotMatch(transform(model, { constants: true }).text, /FgaLinkedRelation|FgaRelations_/);
});
