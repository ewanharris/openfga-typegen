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

test("a user can be a wildcard or another allowed user", (t) => {
  const usage = `import type { FgaWriteTuple } from "./model.fga";
declare const isPublic: boolean;
export const tuple: FgaWriteTuple = { object: "document:1", relation: "viewer", user: isPublic ? "user:*" : "group:1#member" };
`;
  const fga = `${model.replace("viewer: [user]", "viewer: [user:*, user with ok, group#member]")}
condition ok(x: int) {
  x < 100
}
`;
  assert.deepEqual(openProject(t, { "model.fga": fga, "usage.ts": usage }).errors(), []);
});

test("whole numbers in conditions can be strings", (t) => {
  const usage = `import type { FgaCondition } from "./model.fga";
declare const id: bigint;
export const good: FgaCondition[] = [
  { name: "ok", context: { x: 1, y: "9007199254740993", ids: [1, "2"], score: 0.5 } },
  { name: "ok", context: { x: \`\${id}\`, y: \`\${id}\` } },
];
export const words: FgaCondition = { name: "ok", context: { x: "many" } };
export const fraction: FgaCondition = { name: "ok", context: { y: "1.5" } };
export const double: FgaCondition = { name: "ok", context: { score: "1" } };
`;
  const fga = `${model.replace("viewer: [user]", "viewer: [user with ok]")}
condition ok(x: int, y: uint, ids: list<int>, score: double) {
  x < 100 && y < 100u && x in ids && score > 0.5
}
`;
  const errors = openProject(t, { "model.fga": fga, "usage.ts": usage }).errors();
  assert.deepEqual(errors.map((e) => e.split(" ").slice(0, 2).join(" ").replace(/:\d+ /, " ")), [
    "usage.ts:7 TS2322",
    "usage.ts:8 TS2322",
    "usage.ts:9 TS2322",
  ]);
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
