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

test("still reports an unused condition, and only that one", () => {
  const got = problems(model({ conditions: ["ok", "spare"] }));
  assert.equal(got.length, 1);
  assert.match(got[0]![0], /`spare` condition is not used/);
  assert.equal(got[0]![1], "spare");
});

test("still reports an undefined condition", () => {
  const got = problems(model({ conditions: [] }));
  assert.ok(got.length > 0);
  for (const [message] of got) assert.match(message, /`ok` is not a defined condition/);
});
