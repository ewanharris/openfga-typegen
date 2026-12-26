// Runs the mapper inside TypeScript.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openProject } from "./project.ts";

const model = `model
  schema 1.1
type user
type group
  relations
    define member: [user, group#member]
type document
  relations
    define owner: [user, group#member]
    define viewer: [user] or owner
`;

test("types a project from its model", (t) => {
  const usage = `import type { FgaModel } from "./model.fga";
export const good: FgaModel["writeTuple"] = { object: "document:1", relation: "viewer", user: "user:anne" };
export const bad: FgaModel["writeTuple"] = { object: "group:1", relation: "viewer", user: "user:anne" };
`;
  const errors = openProject(t, { "model.fga": model, "usage.ts": usage }).errors();
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /^usage\.ts:3:\d+ TS2322 /);
});

const checkedUsage = `import type { FgaCheckedTuple, FgaWriteTuple } from "./model.fga";
declare function send(tuple: FgaWriteTuple): void;
function write<const T extends FgaWriteTuple>(tuple: FgaCheckedTuple<T>) { send(tuple); }
function writeAll<const T extends readonly FgaWriteTuple[]>(tuples: FgaCheckedTuple<T>) { for (const t of tuples) send(t); }
declare const id: string, isPublic: boolean, tuple: FgaWriteTuple;
`;
const checkedModel = `${model
  .replace("viewer: [user]", "viewer: [user, user:*, user with ok]")
  .replace("    define owner", "    define editor: [user, user:* with ok]\n    define owner")}
condition ok(x: int) {
  x < 100
}
`;

test("FgaCheckedTuple rejects wildcards that the relation doesn't allow", (t) => {
  const lines = (statements: string) => {
    const project = openProject(t, { "model.fga": checkedModel, "usage.ts": checkedUsage + statements });
    return project.errors().map((e) => e.replace(/^usage\.ts:(\d+):\d+ /, (_, line) => `${line - checkedUsage.split("\n").length + 1} `));
  };
  assert.deepEqual(
    lines(`write(tuple);
writeAll([tuple]);
write({ object: "document:1", relation: "viewer", user: "user:*" });
write({ object: "document:1", relation: "owner", user: \`user:\${id}\` });
write({ object: \`document:\${id}\`, relation: "editor", user: "user:*", condition: { name: "ok" } });
writeAll([{ object: "document:1", relation: "viewer", user: "user:*" }, { object: "document:1", relation: "owner", user: "group:1#member" }]);
write({ object: "document:1", relation: "viewer", user: isPublic ? "user:*" : \`user:\${id}\` });
`),
    [],
  );

  const wildcards = lines(`write({ object: "document:1", relation: "owner", user: "user:*" });
write({ object: "document:1", relation: "owner", user: isPublic ? "user:*" : "user:anne" });
write({ object: "document:1", relation: "viewer", user: "user:*", condition: { name: "ok" } });
write({ object: "document:1", relation: "editor", user: "user:*" });
writeAll([{ object: "document:1", relation: "viewer", user: "user:*" }, { object: "document:1", relation: "owner", user: "user:*" }]);
write({ object: "document:1", relation: "editor", user: "user:*", condition: isPublic ? { name: "ok" } : undefined });
write(isPublic ? { object: "document:1", relation: "owner", user: "user:1" } : { object: "document:1", relation: "owner", user: "user:*" });
`);
  assert.deepEqual([...new Set(wildcards.map((e) => e[0]))], ["1", "2", "3", "4", "5", "6", "7"]);
  for (const error of wildcards) assert.match(error, /This relation doesn't allow wildcards/);

  assert.equal(lines(`write({ object: "document:1", relation: isPublic ? "viewer" : "owner", user: "user:*" });\n`).length, 1);
});

test("FgaCheckedTuple accepts an allowed wildcard without strictNullChecks", (t) => {
  const usage = `${checkedUsage}write({ object: "document:1", relation: "viewer", user: "user:*" });\n`;
  assert.deepEqual(openProject(t, { "model.fga": checkedModel, "usage.ts": usage }, {}, { strict: false }).errors(), []);
});

test("FgaCheckedTuple reports the same mistakes as FgaWriteTuple", (t) => {
  const errors = openProject(t, {
    "model.fga": checkedModel,
    "usage.ts": `${checkedUsage}write({ object: "document:1", relation: "nope", user: "user:anne" });
write({ object: "document:1", relation: "viewer", user: "user:anne", conditon: { name: "ok" } });
write({ object: "document:1", relation: "viewer", user: "user:anne", condition: { name: "ok", context: { y: 1 } } });
`,
  }).errors();
  assert.equal(errors.length, 3);
  assert.match(errors[0]!, /"nope"/);
  assert.match(errors[1]!, /'conditon' does not exist/);
  assert.match(errors[2]!, /'y' does not exist/);
});

test("FgaCheckedTuple adds no errors while the model has one", (t) => {
  const project = openProject(t, { "model.fga": checkedModel.replace("[user, group#member]", "[usr]"), "usage.ts": checkedUsage });
  const errors = project.errors();
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /^model\.fga:.*`usr` is not a valid type/);
});

test("reports errors in the model at their place in the .fga file", (t) => {
  const project = openProject(t, {
    "model.fga": model.replace("viewer: [user]", "viewer: [usr]"),
    "usage.ts": 'import type { FgaModel } from "./model.fga";\nexport type T = FgaModel["type"];\n',
  });
  assert.deepEqual(project.errors(), ["model.fga:10:21 openfga1002 `usr` is not a valid type."]);
});

test("reports unknown options in tsconfig.json", (t) => {
  const files = { "model.fga": model, "usage.ts": 'import type {} from "./model.fga";\n' };
  const errors = openProject(t, files, { bogus: true }).errors();
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /^tsconfig\.json:.* openfga2 Unknown openfga content mapper option 'bogus'\.$/);
});

test("constants link TypeScript to the .fga file", (t) => {
  const usage = `import { rel, type FgaRelations } from "./model.fga";
export const owner = rel.document.owner;
export const member = rel.group.member;
export type Owner = FgaRelations["document"]["owner"];
`;
  const project = openProject(t, { "model.fga": model, "usage.ts": usage }, { constants: true });
  assert.deepEqual(project.errors(), []);

  assert.deepEqual(project.definitions("usage.ts", "rel.document.ow|ner"), ["model.fga:9 owner"]);
  assert.deepEqual(project.definitions("usage.ts", "rel.gr|oup"), ["model.fga:4 group"]);

  assert.deepEqual(project.references("usage.ts", "rel.document.ow|ner"), [
    "model.fga:10 owner",
    "model.fga:9 owner",
    "usage.ts:2 owner",
    "usage.ts:4 owner",
  ]);
  assert.deepEqual(project.references("usage.ts", "rel.group.mem|ber"), [
    "model.fga:6 member",
    "model.fga:9 member",
    "usage.ts:3 member",
  ]);
});
