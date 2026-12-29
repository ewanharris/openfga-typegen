// Modular models: fga.mod and the modules it lists.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import module from "node:module";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { build as esbuild } from "esbuild";
import { build as vite } from "vite";
import openfgaEsbuild from "../src/esbuild.ts";
import { transformModFileToJS } from "../src/index.ts";
import { combineModules } from "../src/modular.ts";
import { transformModFile, transformModule } from "../src/modular-transform.ts";
import openfgaVite from "../src/vite.ts";
import { openProject as openInEditor } from "./lsp.ts";
import { openProject } from "./project.ts";

const withConstants = { constants: true };

const modFile = (...modules: string[]) => `schema: "1.2"\ncontents:\n${modules.map((m) => `  - ${m}\n`).join("")}`;

const model = ({ member = "member", viewer = "viewer", project = "project" } = {}) => ({
  "model/fga.mod": modFile("core.fga", "wiki/pages.fga", "issues.fga"),
  "model/core.fga": `module core

type user

type org
  relations
    define ${member}: [user]
`,
  "model/wiki/pages.fga": `module wiki

type page
  relations
    define parent: [org, ${project}]
    define ${viewer}: [user with recent] or ${viewer} from parent

condition recent(age: int) {
  age < 30
}
`,
  "model/issues.fga": `module issues

extend type org
  relations
    define ${viewer}: ${member}

type ${project}
  relations
    define org: [org]
    define ${viewer}: ${member} from org # not member
`,
});

const usage = `import { rel } from "./model/fga.mod";
import type { FgaModel } from "./model/fga.mod";
export const page: FgaModel["writeTuple"] = {
  object: "page:home",
  relation: "viewer",
  user: "user:anne",
  condition: { name: "recent", context: { age: 1 } },
};
export const relations: ["viewer", "member"] = [rel.org.viewer, rel.org.member];
rel.project.viewer;
`;

/** The problems as `file: message [text they point at]` */
function problems(files: Record<string, string>, mod = modFile(...Object.keys(files))): string[] {
  const { diagnostics, modules, model } = combineModules(mod, (name) => files[name]);
  const all = [{ name: "fga.mod", content: mod, diagnostics }, ...modules].flatMap(({ name, content = "", diagnostics }) =>
    diagnostics.map((d) => `${name}: ${d.messageText} [${content.slice(d.start, d.start + d.length)}]`),
  );
  assert.equal(model === undefined, all.length > 0);
  return all;
}

const type = (name: string, ...relations: string[]) =>
  `type ${name}\n${relations.length ? "  relations\n" : ""}${relations.map((r) => `    define ${r}\n`).join("")}`;
const condition = (name: string) => `condition ${name}(x: int) {\n  x < 1\n}\n`;

test("types cover every module", (t) => {
  // `strict` unused checks too, because the generated files import from each other
  const strict = { noUnusedLocals: true, noUnusedParameters: true, isolatedModules: true, verbatimModuleSyntax: true };
  for (const opts of [withConstants, { ...withConstants, mappings: false }]) {
    assert.deepEqual(openProject(t, { ...model(), "usage.ts": usage }, opts, strict).errors(), []);
  }
  const wrong = `import type { FgaModel, FgaWriteTuple } from "./model/fga.mod";
export const type: FgaModel["type"][] = ["user", "org", "page", "project", "pages"];
export const tuple: FgaWriteTuple = { object: "org:acme", relation: "viewer", user: "user:anne" };
`;
  const errors = openProject(t, { ...model(), "usage.ts": wrong }, {}, strict).errors();
  assert.equal(errors.length, 2);
  assert.match(errors[0]!, /^usage\.ts:2:.* Type '"pages"' is not assignable/);
  assert.match(errors[1]!, /^usage\.ts:3:.*TS2322/);
});

test("go to definition and find references work across modules", (t) => {
  const project = openProject(t, { ...model(), "usage.ts": usage }, withConstants);
  assert.deepEqual(project.definitions("usage.ts", "rel.org.v|iewer"), ["issues.fga:5 viewer"]);
  assert.deepEqual(project.definitions("usage.ts", "rel.org.m|ember"), ["core.fga:7 member"]);
  assert.deepEqual(project.definitions("usage.ts", "rel.o|rg.member").sort(), ["core.fga:5 org", "issues.fga:3 org"]);
  assert.deepEqual(project.references("usage.ts", "rel.org.m|ember"), [
    "core.fga:7 member",
    "issues.fga:5 member",
    "issues.fga:10 member",
    "usage.ts:9 member",
  ].sort());
});

test("rename changes every module", { timeout: 60_000 }, async () => {
  const project = await openInEditor({ ...model(), "usage.ts": usage }, withConstants);
  try {
    assert.deepEqual(await project.rename("usage.ts", "rel.org.m|ember", "participant"), {
      ...model({ member: "participant" }),
      "usage.ts": usage.replace("rel.org.member", "rel.org.participant"),
    });
    // `viewer from parent` in wiki/pages.fga reaches both org#viewer and project#viewer
    const renamed = await project.rename("usage.ts", "rel.project.v|iewer", "reader");
    assert.match(renamed["model/issues.fga"]!, /define reader: member\n[^]*define reader: member from org/);
    assert.match(renamed["model/wiki/pages.fga"]!, /or reader from parent/);
    assert.match(renamed["usage.ts"]!, /rel\.org\.reader[^]*rel\.project\.reader/);
    assert.deepEqual(await project.rename("usage.ts", "rel.p|roject.viewer", "repo"), {
      ...model({ project: "repo" }),
      "usage.ts": usage.replace("rel.project", "rel.repo"),
    });
  } finally {
    await project.close();
  }
});

test("errors are shown in the module that has them, and don't affect files that use the model", (t) => {
  const files = model();
  files["model/issues.fga"] = files["model/issues.fga"].replace("member from org", "membr from org");
  assert.deepEqual(openProject(t, { ...files, "usage.ts": usage }, withConstants).errors(), [
    "issues.fga:10:20 openfga1002 the `membr` relation definition on type `project` is not valid: `membr` does not exist on `org`, which is of type `org`.",
  ]);
});

test("problems with the modularModels option", (t) => {
  const files = { ...model(), "usage.ts": usage };
  assert.deepEqual(openProject(t, files, { ...withConstants, modularModels: ["./model/fga.mod"] }).errors(), []);
  assert.deepEqual(openProject(t, files, { ...withConstants, modularModels: [] }).errors().slice(0, 1), [
    'fga.mod:1:1 openfga1002 Add this file to the options of the openfga content mapper in tsconfig.json: "modularModels": ["./model/fga.mod"].',
  ]);
  const optionErrors = (modularModels: unknown) =>
    openProject(t, { "usage.ts": 'import type {} from "./model.fga";', "model.fga": "model\n  schema 1.1\n" }, { modularModels }).errors();
  assert.match(optionErrors("fga.mod")[0]!, /must be a list of paths to fga\.mod files/);
  assert.match(optionErrors(["core.fga"])[0]!, /Expected the path of an fga\.mod file/);
  assert.match(optionErrors(["fga.mod"])[0]!, /Can't read .*fga\.mod/);
});

test("a module can be part of several models", (t) => {
  const files = {
    "a/fga.mod": modFile("core.fga", "ext.fga"),
    "a/core.fga": `module core\n${type("user")}${type("doc", "viewer: [user]")}${condition("ok")}`,
    "a/ext.fga": `module ext\nextend ${type("doc", "editor: [user]")}`,
    "fga.mod": modFile("a/core.fga", "uses.fga"),
    "uses.fga": `module uses\nextend ${type("doc", "owner: [user with ok]")}`,
  };
  const errors = (usage: string) => openProject(t, { ...files, "usage.ts": usage }, withConstants).errors();
  // Nothing in a/fga.mod uses the condition, but that only matters if it's imported.
  const used = 'import { rel } from "./fga.mod";\nrel.doc.viewer;\nrel.doc.owner;\nrel.doc.editor;\n';
  const found = errors(used);
  assert.equal(found.length, 1);
  assert.match(found[0]!, /^usage\.ts:4:9 TS2339/);
  assert.deepEqual(errors('import "./a/fga.mod";\n'), [
    "fga.mod:3:5 openfga1002 In 'core.fga': `ok` condition is not used in the model.",
  ]);
  files["a/core.fga"] = files["a/core.fga"].replace("[user]", "[usr]");
  assert.deepEqual(errors(used), ["core.fga:5:21 openfga1002 `usr` is not a valid type."]);
});

test("a byte order mark in a module is ignored", (t) => {
  const files = model();
  files["model/core.fga"] = `\uFEFF${files["model/core.fga"]}`;
  const wrong = 'import type { FgaType } from "./model/fga.mod";\nexport const t: FgaType = "nope";\n';
  assert.match(openProject(t, { ...files, "usage.ts": wrong }).errors()[0]!, /^usage\.ts:2:14 TS2322/);
});

test("other .mod files in the project are ignored", (t) => {
  const files = { "go.mod": "module example.com/app\n", "usage.ts": 'import "./go.mod";\n' };
  assert.deepEqual(openProject(t, files).errors(), []);
});

test("problems in fga.mod", () => {
  const core = { "core.fga": `module core\n${type("user")}` };
  assert.deepEqual(problems(core, modFile("core.fga", "other.fga")), ["fga.mod: Can't read the module 'other.fga'. [other.fga]"]);
  assert.deepEqual(problems(core, modFile("../core.fga")), ["fga.mod: invalid contents item ../core.fga [../core.fga]"]);
  assert.deepEqual(problems(core, 'schema: "1.1"\ncontents:\n  - core.fga\n'), [
    'fga.mod: unsupported schema version, fga.mod only supported in version `1.2` ["1.1"]',
  ]);
  assert.deepEqual(problems(core, modFile("core.fga", "./core.fga")), ["fga.mod: The module './core.fga' is listed twice. [./core.fga]"]);
  assert.deepEqual(problems({ "core.fga": `${core["core.fga"]}${type("doc", "x: [constructor#x]")}` }).length, 1);
  assert.deepEqual(problems(core, ""), ["fga.mod: missing schema field []", "fga.mod: missing contents field []"]);
  const mod = 'schema: "1.2"\ncontents: [core.fga\n';
  const [syntax] = combineModules(mod, () => "").diagnostics;
  assert.equal(syntax?.code, 1001);
  assert.ok(syntax.start > mod.indexOf("contents"));
  assert.ok(syntax.start <= mod.length);
  assert.doesNotMatch(syntax.messageText, /\n/);
});

test("names that clash or don't exist", () => {
  assert.deepEqual(
    problems({
      "a.fga": `module a\n${type("user")}${type("doc", "viewer: [user]")}${condition("ok")}`,
      "b.fga": `module b\n${type("user")}extend ${type("doc", "editor: [user]", "viewer: [user]")}${condition("ok")}`,
      "c.fga": `module c\nextend ${type("folder", "viewer: [user]")}`,
      "d.fga": `model\n  schema 1.1\n${type("user")}`,
      "e.fga": `module e\ntype\n`,
    }).map((p) => p.replace(/(e\.fga: ).*/, "$1syntax")),
    [
      "b.fga: duplicate type definition user [user]",
      "b.fga: duplicate condition ok [ok]",
      "b.fga: relation viewer already exists on type doc [viewer]",
      "c.fga: extended type folder does not exist [folder]",
      "d.fga: file is not a module [model]",
      "e.fga: syntax",
    ],
  );
});

test("validation errors point at the right name in the right module", () => {
  const core = `module core\n${type("user")}${type("group", "member: [user]")}`;
  const check = (relation: string, expected: string, rest = "") =>
    assert.deepEqual(
      problems({ "core.fga": core, "docs.fga": `module docs\n${type("other", "x: [user]")}extend ${type("group", "parent: [group]", relation)}${rest}` }),
      [`docs.fga: ${expected}`],
    );
  check("x: [group-user, group]", "`group-user` is not a valid type. [group-user]");
  check("x: [\n      user, # usr\n      usr\n    ]", "`usr` is not a valid type. [usr]");
  check("x: [user] or member from group-parent", "`group-parent` is not a valid relation for `group`. [member from group-parent]");
  check("member2: [user, group#membr]", "`membr` is not a valid relation for `group`. [group#membr]");
  check("x: member or  y", "the relation `y` does not exist. [y]");
  assert.deepEqual(problems({ "core.fga": `module core\n${type("user")}${type("doc", "a: [user]", "b: a", "c: b from b")}` }), [
    "core.fga: `b` relation used inside from allows only direct relation. [b]",
  ]);
  check("x: [user with no]", "`no` is not a defined condition in the model. [no]");
  check("x: x from parent", "`x` is an impossible relation for `group` (no entrypoint). [x]");
  check("x: [user] or x", "the relation `x` can't be defined in terms of itself. [x]");
  check("x: [user, constructor]", "`constructor` is not a valid type. [constructor]");
  check("x: [user]", "`spare` condition is not used in the model. [spare]", condition("spare"));
});

test("errors about names point at the module that has the name", () => {
  const long = "r".repeat(60);
  const found = problems({
    "a.fga": `module a\n${type("user")}${type(long)}${type("a", "self: [user]")}`,
    "b.fga": `module b\n${type("b", "self: [user]", `${long}: [user]`)}`,
  });
  assert.deepEqual(found.map((p) => p.replace(/: .* \[/, " [")), ["a.fga [self]", "b.fga [self]", `b.fga [${long}]`]);
});

test("imports use forward slashes for Windows paths", () => {
  const files: Record<string, string> = { "core.fga": `module core\n${type("user")}`, "wiki\\pages.fga": `module wiki\n${type("page", "viewer: [user]")}` };
  const mod = modFile(...Object.keys(files));
  const model = combineModules(mod, (name) => files[name]);
  assert.match(transformModFile(mod, model, { constants: true }).text, /from "\.\/wiki\/pages\.fga"/);
  assert.match(transformModule(model.modules[1]!, model, { constants: true }).text, /from "\.\.\/fga\.mod"/);
});

test("a parent type can have a condition, and a type can't be named after a built-in property", () => {
  const core = `module core\n${type("user")}${type("constructor")}`;
  const docs = `module docs\n${type("folder", "viewer: [user]")}${type("doc", "parent: [folder with ok]", "viewer: viewer from parent")}${condition("ok")}`;
  assert.deepEqual(problems({ "core.fga": core, "docs.fga": docs }), []);
  assert.deepEqual(problems({ "core.fga": core, "docs.fga": `${docs}extend ${type("constructor", "keys: [user]")}` }), [
    "docs.fga: a type with relations can't be named `constructor`, because JavaScript objects already use that name. [constructor]",
  ]);
});

function writeFiles(t: TestContext, files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "fga-modular-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

test("esbuild, Vite and Node load the constants from fga.mod", async (t) => {
  const main = 'import { rel } from "./model/fga.mod";\nconsole.log(JSON.stringify(rel));\n';
  const require = 'const { rel } = require("./model/fga.mod");\nconsole.log(JSON.stringify(rel));\n';
  const dir = writeFiles(t, { ...model(), "main.mjs": main, "main.cjs": require });
  const expected = '{"org":{"member":"member","viewer":"viewer"},"page":{"parent":"parent","viewer":"viewer"},"project":{"org":"org","viewer":"viewer"}}\n';
  const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8" });
  const entry = path.join(dir, "main.mjs");

  await esbuild({ entryPoints: [entry], bundle: true, format: "esm", outfile: path.join(dir, "esbuild.mjs"), plugins: [openfgaEsbuild()] });
  assert.equal(run("esbuild.mjs").stdout, expected);

  await vite({ root: dir, logLevel: "silent", plugins: [openfgaVite()], build: { ssr: entry, outDir: "vite" } });
  assert.equal(run("vite/main.mjs").stdout, expected);

  const register = new URL("../dist/node-register.js", import.meta.url).href;
  assert.equal(run("--import", register, "main.mjs").stdout, expected);
  // Node before 22.15 can't do this.
  if ("registerHooks" in module) assert.equal(run("--import", register, "main.cjs").stdout, expected);
});

test("loading a model with errors says where they are", (t) => {
  const files = model();
  files["model/core.fga"] = files["model/core.fga"].replace("[user]", "[usr]");
  const dir = writeFiles(t, files);
  const core = path.join(dir, "model", "core.fga");
  assert.throws(() => transformModFileToJS(path.join(dir, "model", "fga.mod")), { message: `${core}:7:21 \`usr\` is not a valid type.` });
});
