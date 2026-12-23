// Opens a temporary project that uses this package as its content mapper, with
// TypeScript's own API (typescript/sync), and reports what TypeScript makes of it.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isStringLiteral } from "typescript/ast/is";
import { API } from "typescript/sync";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const { name } = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));

/**
 * @param {import("node:test").TestContext} t closes the project when the test ends
 * @param {Record<string, string>} files name to content
 * @param {object} [options] the mapper's options in tsconfig.json
 */
export function openProject(t, files, options = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "fga-project-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = path.join(dir, "node_modules", name);
  mkdirSync(path.dirname(link), { recursive: true });
  symlinkSync(packageDir, link, "junction");
  const tsconfig = {
    compilerOptions: { module: "nodenext", target: "es2022", strict: true, noEmit: true, types: [] },
    contentMappers: [{ package: name, options }],
    include: ["*.ts"],
  };
  for (const [file, text] of Object.entries({ "tsconfig.json": JSON.stringify(tsconfig), ...files })) {
    writeFileSync(path.join(dir, file), text);
  }

  const api = new API({ cwd: dir, runExternalCode: true });
  t.after(() => api.close());
  const configFile = path.join(dir, "tsconfig.json");
  const project = api.createSnapshot({ openProjects: [configFile] }).getProject(configFile);
  const { program, checker, languageService } = project;

  /** `file:line text` of a name, in the file as written rather than as generated. */
  const locate = (handle) => {
    const node = handle.resolve(project);
    const file = node.getSourceFile();
    const name = node.name ?? node;
    const quote = isStringLiteral(name) ? 1 : 0;
    let range = { pos: name.getStart(file) + quote, end: name.end - quote };
    if (file.spanMap) ({ range } = file.spanMap.virtualToOriginalSpan(range));
    const text = file.originalText ?? file.text;
    const line = text.slice(0, range.pos).split("\n").length;
    return `${path.basename(file.fileName)}:${line} ${text.slice(range.pos, range.end)}`;
  };

  /** The innermost node at the `|` in `marked`, which is a snippet of `file`. */
  const nodeAt = (file, marked) => {
    const start = files[file].indexOf(marked.replace("|", ""));
    if (start < 0) throw new Error(`not found in ${file}: ${marked}`);
    const position = start + marked.indexOf("|");
    const sourceFile = program.getSourceFile(path.join(dir, file));
    let found = sourceFile;
    const visit = (node) => {
      if (position < node.getStart(sourceFile) || position > node.end) return;
      found = node;
      node.forEachChild(visit);
    };
    sourceFile.forEachChild(visit);
    return { node: found, position };
  };

  return {
    /** Every error, as `file:line:column source+code message`. */
    errors() {
      const all = [
        program.getConfigFileParsingDiagnostics(),
        program.getProgramDiagnostics(),
        program.getSyntacticDiagnostics(),
        program.getSemanticDiagnostics(),
      ].flat();
      return all.map((d) => {
        const at = d.startPosition ? `${path.basename(d.fileName)}:${d.startPosition.line + 1}:${d.startPosition.character + 1} ` : "";
        return `${at}${d.source ?? "TS"}${d.code} ${d.text}`;
      });
    },
    /** Where the symbol at the cursor is defined. */
    definitions(file, marked) {
      return checker.getSymbolAtLocation(nodeAt(file, marked).node).declarations.map(locate);
    },
    /** Every place that uses or defines the symbol at the cursor, without repeats. */
    references(file, marked) {
      const { node, position } = nodeAt(file, marked);
      const entries = languageService.getReferencedSymbolsForNode(node, position);
      return [...new Set(entries.flatMap((e) => [e.definition, ...e.references]).map(locate))].sort();
    },
  };
}
