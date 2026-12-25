import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transform } from "../src/index.ts";
import { locateDefinitions } from "../src/locate.ts";

const HEADER = "model\n  schema 1.1\n";

/** Refs as strings, after checking that each span holds the name it stands for. */
function refsOf(src: string): string[] {
  assert.equal(transform(src).diagnostics, undefined);
  return locateDefinitions(src).refs.map((r) => {
    const text = src.slice(r.at.start, r.at.start + r.at.length);
    assert.equal(text, r.kind === "type" ? r.type : r.relation);
    if (r.kind === "type") return r.type;
    return r.kind === "ttu" ? `${r.type}#${r.relation} from ${r.tupleset}` : `${r.type}#${r.relation}`;
  });
}

/** Refs of `define x: <rhs>` on a type `doc` that has relations a, b, c, parent. */
const refsIn = (rhs: string) =>
  refsOf(
    `${HEADER}type user\ntype group\n  relations\n    define member: [user]\ntype doc\n  relations\n` +
      `    define a: [user with a]\n    define b: [user]\n    define c: [user]\n    define parent: [doc]\n    define x: ${rhs}\n` +
      "condition a(n: int) {\n  n < 1\n}\n",
  ).slice(5); // skip the refs in member, a, b, c and parent

test("locate: usersets, wildcards and conditions in a type restriction", () => {
  assert.deepEqual(refsIn("[user, user:*, group#member, user with a, group#member with a]"), [
    "user", "user", "group", "group#member", "user", "group", "group#member",
  ]);
});

test("locate: operators and parentheses", () => {
  assert.deepEqual(refsIn("a or b or c"), ["doc#a", "doc#b", "doc#c"]);
  assert.deepEqual(refsIn("a and b"), ["doc#a", "doc#b"]);
  assert.deepEqual(refsIn("a but not b"), ["doc#a", "doc#b"]);
  assert.deepEqual(refsIn("[user] or (a and (b but not c))"), ["user", "doc#a", "doc#b", "doc#c"]);
});

test("locate: x from y", () => {
  assert.deepEqual(refsIn("a from parent"), ["doc#a from parent", "doc#parent"]);
  assert.deepEqual(refsIn("b or (a from parent but not parent)"), ["doc#b", "doc#a from parent", "doc#parent", "doc#parent"]);
});

test("locate: comments are skipped", () => {
  assert.deepEqual(refsIn("a or b # was: c from parent, [user]"), ["doc#a", "doc#b"]);
  assert.deepEqual(refsIn("a\n    # define y: b or c"), ["doc#a"]);
});

test("locate: multi-line type restriction with comments", () => {
  assert.deepEqual(refsIn("[\n      user, # not group\n      # group#member\n      group#member,\n      user:*\n    ] or a"), [
    "user", "group", "group#member", "user", "doc#a",
  ]);
});

test("locate: names with dots, dashes and slashes, and names that are keywords", () => {
  const names = ["can.view", "can-view", "can/view", "type", "model", "schema", "module", "extend", "relation"];
  for (const name of names) {
    const src =
      `${HEADER}type user\ntype ${name}\n  relations\n    define ${name}: [user, ${name}#${name}]\n` +
      `    define p: [${name}]\n    define x: ${name} or ${name} from p\n`;
    const own = `${name}#${name}`;
    assert.deepEqual(refsOf(src), ["user", name, own, name, own, `${own} from p`, `${name}#p`]);
    const defs = locateDefinitions(src);
    assert.equal(defs.types.get(name)?.start, src.indexOf(`type ${name}\n`) + "type ".length);
    assert.equal(defs.relations.get(own)?.start, src.indexOf(`define ${name}:`) + "define ".length);
  }
});

test("locate: definitions keep their source line and ignore comments", () => {
  const src = `# type fake\n${HEADER}# 😀 define fake: [user]\ntype user # type fake\ntype doc\n  relations\n    define a: [user] # 😀\ncondition c(n: int) {\n  n < 1\n}\n`;
  const defs = locateDefinitions(src);
  assert.deepEqual(defs.model, { start: src.indexOf("model"), length: 5 });
  assert.deepEqual([...defs.types.keys()], ["user", "doc"]);
  assert.deepEqual([...defs.relations.keys()], ["doc#a"]);
  assert.equal(defs.relations.get("doc#a")?.line, "define a: [user] # 😀");
  assert.deepEqual(defs.conditions.get("c"), { start: src.indexOf("c(n"), length: 1 });
});

test("mappings: every verbatim span holds the same text on both sides, with LF and CRLF", () => {
  const tricky = `${HEADER}# 😀
type user
type group
  relations
    define can.view: [user, group#can.view] # can.view
type type
  relations
    define parent: [
      group, # 😀 group
      type
    ]
    define can.view: ([user:*, user with cond] or can.view from parent) but not parent
condition cond(s: string) {
  s == "😀"
}
`;
  const example = readFileSync(new URL("../example/model.fga", import.meta.url), "utf8");
  for (const lf of [tricky, example]) {
    for (const src of [lf, lf.replaceAll("\n", "\r\n")]) {
      const { text, mappings = [], diagnostics } = transform(src, { constants: true });
      assert.equal(diagnostics, undefined);
      const verbatim = mappings.filter((m) => m[4] === 0);
      assert.ok(verbatim.length > 10);
      for (const [vs, vl, os, ol] of verbatim) assert.equal(text.slice(vs, vs + vl), src.slice(os, os + ol));
      // every reference to something with a declaration is mapped
      const mapped = new Set(mappings.map((m) => m[2]));
      for (const r of locateDefinitions(src).refs) {
        if (r.kind !== "type" || r.type !== "user") assert.ok(mapped.has(r.at.start), JSON.stringify(r));
      }
    }
  }
});
