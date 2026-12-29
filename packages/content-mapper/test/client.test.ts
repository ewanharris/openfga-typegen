// Type tests for TypedClient, which has no code of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openProject } from "./project.ts";

const model = `model
  schema 1.1
type user
type group
  relations
    define member: [user, group#member]
type folder
  relations
    define viewer: [user]
type document
  relations
    define owner: [user, group#member]
    define viewer: [user, user:*, user with ok] or owner
    define reader: [user, user:* with ok]
condition ok(x: int, at: timestamp) {
  x < 100
}
`;

const setup = `import { OpenFgaClient } from "@openfga/sdk";
import type { TypedClient } from "@awam/openfga-content-mapper/client";
import type { FgaModel } from "./model.fga";
const fga = new OpenFgaClient({ apiUrl: "http://localhost:8080" }) as TypedClient<FgaModel>;
declare const id: string, isPublic: boolean, tuple: FgaModel["writeTuple"], tuples: FgaModel["writeTuple"][];
`;

const valid = `${setup}await fga.write({ writes: [{ object: "document:1", relation: "viewer", user: "user:*" }, { object: \`document:\${id}\`, relation: "viewer", user: \`user:\${id}\`, condition: { name: "ok", context: { x: 1, at: new Date() } } }], deletes: [{ object: "document:1", relation: "owner", user: "group:1#member" }] }, { transaction: { disable: true } });
await fga.write({ writes: tuples });
await fga.write({ deletes: tuples });
await fga.writeTuples([tuple]);
await fga.writeTuples(tuples);
await fga.writeTuples([]);
await fga.write({ writes: isPublic ? [tuple] : [] });
await fga.writeTuples(isPublic ? [{ object: "document:1", relation: "viewer", user: "user:*" }] : []);
await fga.writeTuples([...tuples, { object: "document:1", relation: "viewer", user: "user:*" }]);
await fga.listUsers({ object: { type: isPublic ? "document" : "folder", id: "1" }, relation: "viewer", user_filters: [{ type: "user" }] });
await fga.read({ object: isPublic ? "document:1" : "folder:1", relation: "viewer" });
await fga.read({ object: isPublic ? "document:1" : "group:1" });
await fga.read({ relation: "member" });
await fga.listObjects({ type: isPublic ? "document" : "folder", relation: "viewer", user: "user:1" });
await fga.listRelations({ object: isPublic ? "document:1" : "folder:1", relations: ["viewer"], user: "user:1" });
await fga.deleteTuples([tuple]);
await fga.writeTuples([{ object: "document:1", relation: "reader", user: "user:*", condition: { name: "ok" } }]);
const { allowed } = await fga.check({ object: "document:1", relation: "viewer", user: \`user:\${id}\`, context: { x: 1, at: new Date().toISOString() }, contextualTuples: [tuple] }, { authorizationModelId: "1" });
export const result: boolean | undefined = allowed;
const lo = await fga.listObjects({ type: "document", relation: "viewer", user: "user:1" });
await fga.check({ object: lo.objects[0]!, relation: "owner", user: "user:1" });
lo.$response.status;
for await (const { object } of fga.streamedListObjects({ type: "group", relation: "member", user: "user:1" })) await fga.check({ object, relation: "member", user: "user:1" });
const lr = await fga.listRelations({ user: "user:1", object: "document:1", relations: ["viewer", "owner"] });
export const relations: ("viewer" | "owner")[] = lr.relations;
await fga.listUsers({ object: { type: "document", id: "1" }, relation: "viewer", user_filters: [{ type: "user" }, { type: "group", relation: "member" }] });
await fga.batchCheck({ checks: [{ object: "document:1", relation: "viewer", user: "user:1", correlationId: "a", contextualTuples: { tuple_keys: [tuple] } }] }, { maxBatchSize: 2 });
await fga.clientBatchCheck([{ object: "document:1", relation: "viewer", user: "user:1" }]);
await fga.expand({ object: "document:1", relation: "viewer" });
await fga.read();
await fga.read({ object: "document:" });
await fga.read({ user: "user:1", object: "document:", relation: "owner" }, { pageSize: 5 });
await fga.readChanges({ type: "document" });
await fga.readChanges();
await fga.writeAssertions([{ object: "document:1", relation: "viewer", user: "user:1", expectation: true }]);
await fga.listStores();
fga.storeId;
await fga.readAuthorizationModel();
`;

// One mistake in each line.
const invalid = `await fga.write({ writes: [{ object: "document:1", relation: "owner", user: "user:*" }] });
await fga.writeTuples([{ object: "document:1", relation: "owner", user: isPublic ? "user:*" : "user:1" }]);
await fga.writeTuples([{ object: "document:1", relation: "reader", user: "user:*" }]);
await fga.writeTuples([{ object: "document:1", relation: "viewer", user: "user:1", conditon: { name: "ok" } }]);
await fga.write({ writes: [{ object: "document:1", relation: "viewer", user: "user:1", condition: { name: "ok", context: { y: 1 } } }] });
await fga.deleteTuples([{ object: "document:1", relation: "nope", user: "user:1" }]);
await fga.check({ object: "document:1", relation: "member", user: "user:1" });
await fga.check({ object: "document:1", relation: "viewer", user: "team:1" });
await fga.check({ object: "document:1", relation: "viewer", user: "user:1", contextualTuples: [{ object: "document:1", relation: "x", user: "user:1" }] });
await fga.check({ object: "document:1", relation: "viewer", user: "user:1", contextualTuple: [] });
await fga.listObjects({ type: "document", relation: "member", user: "user:1" });
await fga.listObjects({ type: "nope", relation: "member", user: "user:1" });
await fga.listRelations({ user: "user:1", object: "document:1", relations: ["member"] });
await fga.listUsers({ object: { type: "document", id: "1" }, relation: "member", user_filters: [{ type: "user" }] });
await fga.listUsers({ object: { type: "document", id: "1" }, relation: "viewer", user_filters: [{ type: "user", relation: "member" }] });
await fga.batchCheck({ checks: [{ object: "document:1", relation: "member", user: "user:1" }] });
await fga.clientBatchCheck([{ object: "document:1", relation: "member", user: "user:1" }]);
await fga.expand({ object: "document:1", relation: "member" });
await fga.read({ object: "document:1", relation: "member" });
await fga.readChanges({ type: "nope" });
await fga.writeAssertions([{ object: "document:1", relation: "member", user: "user:1", expectation: true }]);
await fga.nothing();
await fga.check({ object: "document:1", relation: "viewer", user: "user:1", context: { x: "many" } });
await fga.check({ object: "document:1", relation: "viewer", user: "user:1", context: { y: 1 } });
await fga.batchCheck({ checks: [{ object: "document:1", relation: "viewer", user: "user:1", context: { at: 5 } }] });
await fga.listObjects({ type: "document", relation: "viewer", user: "user:1", context: { x: true } });
await fga.writeTuples([{ object: "document:1", relation: "owner", user: "user:1" }, { object: "document:1", relation: "owner", user: "user:*" }]);
await fga.writeTuples(isPublic ? [{ object: "document:1", relation: "owner", user: "user:*" }] : [{ object: "document:1", relation: "owner", user: "user:1" }]);
await fga.listUsers({ object: { type: isPublic ? "document" : "folder", id: "1" }, relation: "owner", user_filters: [{ type: "user" }] });
await fga.read({ object: isPublic ? "document:1" : "folder:1", relation: "owner" });
await fga.read({ relation: "nope" });
await fga.listObjects({ type: isPublic ? "document" : "folder", relation: "owner", user: "user:1" });
await fga.listRelations({ object: isPublic ? "document:1" : "folder:1", relations: ["owner"], user: "user:1" });
await fga.listRelations({ object: "document:1", user: "user:1" });
`;

test("TypedClient accepts valid calls and narrows results", (t) => {
  for (const strict of [true, false]) {
    const project = openProject(t, { "model.fga": model, "usage.ts": valid }, {}, { strict });
    assert.deepEqual(project.errors(), [], `strict: ${strict}`);
  }
});

test("TypedClient rejects what the model doesn't allow", (t) => {
  const errors = openProject(t, { "model.fga": model, "usage.ts": setup + invalid }).errors();
  const line = (error: string) => Number(error.split(":")[1]) - setup.split("\n").length + 1;
  assert.deepEqual(
    [...new Set(errors.map(line))],
    invalid.trim().split("\n").map((_, i) => i + 1),
  );
  for (const error of errors.slice(0, 3)) assert.match(error, /This relation doesn't allow wildcards/);
  assert.match(errors[3]!, /'conditon' does not exist/);
  assert.match(errors[4]!, /'y' does not exist/);
});

test("the context of a check takes the parameters of every condition", (t) => {
  const check = (context: string) => `await fga.check({ object: "document:1", relation: "viewer", user: "user:1", context: ${context} });\n`;
  const errorLines = (conditions: string, allowed: string, usage: string) => {
    const fga = model.replace(", user with ok", allowed).replace(", user:* with ok", "").replace(/condition ok[^]*/, "") + conditions;
    const errors = openProject(t, { "model.fga": fga, "usage.ts": setup + usage }).errors();
    return errors.map((e) => `${e.split(":")[0]}:${Number(e.split(":")[1]) - setup.split("\n").length + 1}`);
  };

  // `x` is an int in one condition and a string in the other.
  const two = 'condition a(x: int, y: bool) {\n  x < 1 && y\n}\ncondition b(x: string) {\n  x == "b"\n}\n';
  const calls = check('{ x: 1, y: true }') + check('{ x: "b" }') + check("{}") + check("{ x: true }") + check("{ z: 1 }");
  assert.deepEqual(errorLines(two, ", user with a, user with b", calls), ["usage.ts:4", "usage.ts:5"]);

  // An inline expression can need any parameter, and nothing is known without conditions.
  assert.deepEqual(errorLines("", ", user with $expression", check("{ limit: 5 }")), []);
  assert.deepEqual(errorLines("", "", check("{ limit: 5 }")), []);
});

test("an inline expression can't store parameter values", (t) => {
  const usage = `${setup}const viewer = { object: "document:1", relation: "viewer", user: "user:1" } as const;
await fga.writeTuples([{ ...viewer, condition: { name: "$expression", context: { expression: "x > limit", parameters: { x: "int", limit: "int" } } } }]);
await fga.writeTuples([{ ...viewer, condition: { name: "$expression", context: { expression: "x > limit", limit: 5 } } }]);
`;
  const errors = openProject(t, { "model.fga": model.replace("user with ok]", "user with $expression]"), "usage.ts": usage }).errors();
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0]!, /^usage\.ts:8:.*'limit' does not exist/);
});

test("TypedClient works with a large model", (t) => {
  const relations = Array.from({ length: 10 }, (_, i) => `    define r${i}: [user, user:*, user with ok]\n`).join("");
  const types = Array.from({ length: 80 }, (_, i) => `type t${i}\n  relations\n${relations}`).join("");
  const large = model.replace("condition ok", `${types}condition ok`);
  const usage = `${setup}await fga.writeTuples([{ object: "t1:1", relation: "r1", user: "user:*" }, { object: "t2:1", relation: "r2", user: "user:1" }]);
await fga.writeTuples(tuples);
await fga.writeTuples([{ object: "t1:1", relation: "r1", user: "user:*", condition: { name: "ok" } }]);
`;
  const errors = openProject(t, { "model.fga": large, "usage.ts": usage }).errors();
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /This relation doesn't allow wildcards/);
});

test("TypedClient adds no errors while the model has one", (t) => {
  const broken = model.replace("[user, group#member]", "[usr]");
  const errors = openProject(t, { "model.fga": broken, "usage.ts": valid + invalid }).errors();
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /^model\.fga:.*`usr` is not a valid type/);
});
