import test from "node:test";
import assert from "node:assert/strict";
import { transform, transformToJS } from "../src/index.ts";

const model = ({ parent = "folder with ok", folderViewer = "[user]", conditions = ["ok"] } = {}) => `model
  schema 1.1

type user

type folder
  relations
    define parent: [folder with ok]
    define viewer: ${folderViewer}

type document
  relations
    define parent: [${parent}]
    define viewer: viewer from parent
${conditions.map((c) => `\ncondition ${c}(x: int) {\n  x < 100\n}\n`).join("")}`;

/** The diagnostics as [message, text they point at] */
const problems = (content: string): [string, string][] =>
  (transform(content).diagnostics ?? []).map((d) => [d.messageText, content.slice(d.start, d.start + d.length)]);

test("accepts `x from y` when the parent has a condition", () => {
  for (const parent of ["folder with ok", "folder, folder with ok", "folder with ok, document"]) {
    const content = model({ parent });
    assert.deepEqual(problems(content), [], parent);
    assert.match(transform(content, { constants: true }).text, /FgaRelations\["folder"\]\["viewer"\]/);
    assert.match(transformToJS(content), /"viewer": "viewer"/);
  }
});

test("still reports a relation without an entry point", () => {
  // folder#viewer needs a folder#viewer to start from
  const content = model({ folderViewer: "viewer from parent" });
  const got = problems(content);
  assert.equal(got.length, 2);
  for (const [message] of got) assert.match(message, /`viewer` is an impossible relation/);
});

test("tells a loop from other relations without an entry point", () => {
  const got = problems(`model
  schema 1.1
type user
type folder
  relations
    define parent: [folder]
    define a: b
    define b: [user] and a
    define c: [user] but not (a or c from parent)
    define d: d from parent
    define e: [folder#e] or d
`);
  assert.deepEqual(got, [
    ["`a` is an impossible relation for `folder` (potential loop).", "a"],
    ["`b` is an impossible relation for `folder` (potential loop).", "b"],
    ["`c` is an impossible relation for `folder` (potential loop).", "c"],
    ["`d` is an impossible relation for `folder` (no entrypoint).", "d"],
    ["`e` is an impossible relation for `folder` (no entrypoint).", "e"],
  ]);
});

test("rejects relations that are defined in terms of themselves, like OpenFGA", () => {
  const got = problems(`model
  schema 1.1
type user
type folder
  relations
    define parent: [folder]
    define a: [user] or a
    define b: [user] and (c or a)
    define c: [user] but not b
    define leads_to_loop: c
    define viewer: [user, folder#viewer] or viewer from parent
`);
  assert.deepEqual(got, ["a", "b", "c"].map((name) => [`the relation \`${name}\` can't be defined in terms of itself.`, name]));
});

test("reports undefined names that every JavaScript object has", () => {
  const got = problems(`model
  schema 1.1
type user
type doc
  relations
    define parent: [doc]
    define a: [constructor, toString:*, doc#hasOwnProperty, user with valueOf]
    define b: [user] or toString or valueOf from parent
`);
  assert.deepEqual(got, [
    ["`constructor` is not a valid type.", "constructor"],
    ["`toString` is not a valid type.", "toString"],
    ["`hasOwnProperty` is not a valid relation for `doc`.", "hasOwnProperty"],
    ["`toString` is not a valid relation for `doc`.", "toString"],
    ["`valueOf` is not a valid relation for any type of `parent`.", "valueOf"],
    ["`valueOf` is not a defined condition in the model.", "valueOf"],
  ]);
});

test("validates relations that share many references in reasonable time", () => {
  // Following every path would take 1.6 times as long for each relation added.
  const names = Array.from({ length: 200 }, (_, i) => `r${i}`);
  const relations = names.map((r, i) => `    define ${r}: ${i < 2 ? "[user]" : `r${i - 1} and r${i - 2}`}\n`);
  const start = performance.now();
  assert.deepEqual(problems(`model\n  schema 1.1\ntype user\ntype doc\n  relations\n${relations.join("")}`), []);
  assert.ok(performance.now() - start < 5_000);
});

test("still reports an unused condition, and only that one", () => {
  const got = problems(model({ conditions: ["ok", "spare"] }));
  assert.equal(got.length, 1);
  assert.match(got[0]![0], /`spare` condition is not used/);
  assert.equal(got[0]![1], "spare");
});

test("a type named after a built-in property is an error, and doesn't affect other models", () => {
  const named = (type: string, relation = "viewer") =>
    `model\n  schema 1.1\ntype user\ntype ${type}\n  relations\n    define ${relation}: [user]\n`;
  const expected = (name: string) => [
    [`a type with relations can't be named \`${name}\`, because JavaScript objects already use that name.`, name],
  ];
  const proto = named("__proto__");
  // a form feed is whitespace in the grammar too, and the last model also has a syntax error
  for (const content of [proto, proto.replace("type _", "type\f_"), proto.replace("type _", "extend type _"), `${proto}type\n`]) {
    assert.deepEqual(problems(content), expected("__proto__"));
    assert.equal("viewer" in {}, false);
  }
  const { keys } = Object;
  assert.deepEqual(problems(named("constructor", "keys")), expected("constructor"));
  assert.equal(Object.keys, keys);
  // without relations, there is nothing to write
  assert.deepEqual(problems(`${named("doc").replace("[user]", "[user, constructor]")}type constructor\n`), []);
  assert.equal("viewer" in Object, false);
  assert.deepEqual(problems(model()), []);
});

test("built-in property names are fine as part of a name and in a string", () => {
  const content = `model
  schema 1.1
type user
type __proto__x
  relations
    define viewer: [user with ok]
condition ok(x: string) {
  x != """
type __proto__
"""
}
`;
  assert.deepEqual(problems(content), []);
});

test("still reports an undefined condition", () => {
  const got = problems(model({ conditions: [] }));
  assert.ok(got.length > 0);
  for (const [message] of got) assert.match(message, /`ok` is not a defined condition/);
});
