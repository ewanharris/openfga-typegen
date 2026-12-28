import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { transform, transformToJS, DiagnosticCode } from "../src/index.ts";

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);
const model = readFileSync(new URL("../example/model.fga", import.meta.url), "utf8");

test("example model snapshot (regenerate with UPDATE=1)", () => {
  const { text, diagnostics } = transform(model, { fileName: "/x/model.fga" });
  assert.equal(diagnostics, undefined);
  if (process.env.UPDATE || !existsSync(fixture("example.model.ts"))) writeFileSync(fixture("example.model.ts"), text);
  assert.equal(text, readFileSync(fixture("example.model.ts"), "utf8"));
});

test("$expression is a condition that the model doesn't declare", () => {
  const src = "model\n  schema 1.1\ntype user\ntype doc\n  relations\n    define viewer: [user with $expression]\n";
  const { text, diagnostics } = transform(src);
  assert.equal(diagnostics, undefined);
  assert.ok(
    text.includes(`export type FgaCondition =
  | { name: "$expression"; context: { expression: string; parameters?: Record<string, string>; [parameter: string]: unknown } };
`),
  );
  assert.ok(text.includes('condition: Extract<FgaCondition, { name: "$expression" }>'));
});

test("a model without types yet is valid", () => {
  const src = "model\n  schema 1.1\n";
  const { text, diagnostics } = transform(src, { constants: true });
  assert.equal(diagnostics, undefined);
  assert.match(text, /export type FgaType = never;/);
  assert.equal(transformToJS(src), "export const rel = {};\n");
});

test("syntax error -> diagnostic at the offending token", () => {
  const src = "model\n  schema 1.1\ntype user\ntype doc\n  relations\n    define viewer: [user\n";
  const { diagnostics, text } = transform(src);
  assert.equal(diagnostics?.[0]?.code, DiagnosticCode.Syntax);
  assert.match(text, /export type FgaModel = any/);
});

test("validation error -> diagnostic spans the bad identifier", () => {
  const src = "model\n  schema 1.1\ntype user\ntype doc\n  relations\n    define viewer: [usr]\n";
  const { diagnostics = [] } = transform(src);
  assert.equal(diagnostics.length, 1);
  const d = diagnostics[0]!;
  assert.equal(d.code, DiagnosticCode.Validation);
  assert.equal(src.slice(d.start, d.start + d.length), "usr");
  assert.match(d.messageText, /not a valid type/);
});

test("CRLF line endings keep offsets right", () => {
  const src = "model\r\n  schema 1.1\r\ntype user\r\ntype doc\r\n  relations\r\n    define viewer: [usr]\r\n";
  const d = transform(src).diagnostics![0]!;
  assert.equal(src.slice(d.start, d.start + d.length), "usr");
});

test("mappings: ordered, disjoint in virtual space, and each span names the same identifier", () => {
  const { text, mappings: all = [] } = transform(model);
  const mappings = all.filter(([, , , , kind]) => kind !== 1); // the `relation` keys have their own test
  assert.ok(mappings.length > 0);
  let lastEnd = 0;
  const seenOriginal: [start: number, end: number][] = [];
  for (const [vs, vl, os, ol, kind] of mappings) {
    assert.equal(kind, 2);
    assert.ok(vs >= lastEnd, "ordered + disjoint in virtual space");
    lastEnd = vs + vl;
    if (text.slice(vs, vs + vl) !== "FgaModel") assert.equal(text.slice(vs, vs + vl), model.slice(os, os + ol));
    for (const [s, e] of seenOriginal) assert.ok(os >= e || os + ol <= s, "disjoint in original");
    seenOriginal.push([os, os + ol]);
  }
  // every type, relation and the condition is mapped exactly once
  // types: user, group, folder, document (4); relations: 1 + 2 + 6 (9); conditions: 1
  assert.equal(mappings.length, 1 + 4 + 9 + 1); // + FgaModel <-> `model`
});

test("mappings: every `relation` key in FgaWriteTuple links to its relation, for go to definition only", () => {
  for (const constants of [false, true]) {
    const { text, mappings = [] } = transform(model, { constants });
    let lastEnd = 0;
    for (const [start, length] of mappings) {
      assert.ok(start >= lastEnd, "ordered + disjoint in virtual space");
      lastEnd = start + length;
    }
    const keys = mappings.filter(([, , , , kind]) => kind === 1);
    assert.equal(keys.length, text.match(/; relation: "[^"]*"; user: /g)!.length);
    for (const [vs, vl, os, ol, , features] of keys) {
      assert.equal(text.slice(vs, vs + vl), "relation");
      assert.ok(text.startsWith(`relation: "${model.slice(os, os + ol)}"`, vs));
      assert.equal(features, 8);
    }
  }
});
