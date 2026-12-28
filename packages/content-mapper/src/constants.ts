// Runtime constants for relation names.
//
//   import { rel } from "./model.fga";
//   rel.document.viewer // "viewer"
//
// Appended *after* the typed-union output, so the existing FgaModel text (and
// its offsets/mappings) stays byte-identical. Emits two declarations of each
// relation: a property of the `FgaRelations` interface (type) and a property
// of the `rel` object (value). Both record anchors so the mapper can map them
// back to `define <name>` / `type <name>` in the .fga.

import type { Model, Type } from "./ir.ts";
import type { Definitions, Ref, Span } from "./locate.ts";

/** Where a name was written in the output. A "ref" stands for a name used inside the model. */
export type ConstantAnchor = { start: number; length: number } & ConstantName;
type ConstantName =
  | { kind: "type"; type: string; section: "FgaRelations" | "rel" }
  | { kind: "relation"; type: string; relation: string; section: "FgaRelations" | "rel" }
  | { kind: "ref"; target: Span; section: "refs" };

/** A type or relation that a reference stands for. */
type Target = { type: string; relation?: string; at: Span };
type LinkedRelation = { type: string; relation: string };

const tsIdentifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Builds the text, and remembers where names were written. */
class Writer {
  text = "";
  anchors: ConstantAnchor[] = [];
  base: number;

  /** @param base offset where this text will be appended */
  constructor(base = 0) {
    this.base = base;
  }
  key(name: string, anchor: ConstantName) {
    // Anchor the bare identifier (inside the quotes if it has to be quoted),
    // so the virtual text equals the original name.
    const quoted = !tsIdentifier.test(name);
    this.anchors.push({ ...anchor, start: this.base + this.text.length + (quoted ? 1 : 0), length: name.length });
    this.text += quoted ? JSON.stringify(name) : name;
  }
  doc(indent: string, line: string | undefined) {
    if (!line) return;
    this.text += `${indent}/** \`${line.replaceAll("*/", "*\\/")}\` */\n`;
  }
}

/** Relations of several types that are renamed together, and the interface they share. */
export interface LinkedGroup {
  base: string;
  relations: LinkedRelation[];
}

/**
 * With `define parent: [a, b]`, the `viewer` in `viewer from parent` is both
 * a#viewer and b#viewer. Renaming only one of them would silently drop access
 * through the other. So both types get an interface that inherits `viewer`
 * from a shared base: TS renames an inherited property together with its base
 * and every other override.
 */
export function linkRelations(m: Model, refs: Ref[]): LinkedGroup[] {
  return linkedRelations(refs.map((r) => resolveRef(m, r))).map((relations, i) => ({
    base: `FgaLinkedRelation${i + 1}`,
    relations,
  }));
}

function linkedBases(linked: LinkedGroup[], modifier = ""): string {
  if (linked.length === 0) return "";
  let text = "\n// Relations that one `x from y` reaches on several types. They are renamed together.\n";
  for (const { base, relations } of linked) {
    const relation = JSON.stringify(relations[0]!.relation);
    text += `${modifier}interface ${base} { readonly ${relation}: ${relation} }\n`;
  }
  return text;
}

/** The interface `name`, with the relation names of each type. */
function writeRelations(w: Writer, name: string, types: Type[], defs: Definitions, linked: LinkedGroup[]): void {
  const relationProperties = (t: Type, indent: string) => {
    for (const r of t.relations) {
      w.doc(indent, defs.relations.get(`${t.name}#${r.name}`)?.line);
      w.text += `${indent}readonly `;
      w.key(r.name, { kind: "relation", type: t.name, relation: r.name, section: "FgaRelations" });
      w.text += `: ${JSON.stringify(r.name)};\n`;
    }
  };

  const bases = new Map<string, string[]>(); // type -> names of the bases it extends
  for (const t of types) {
    const extended = linked.filter((group) =>
      group.relations.some(({ type, relation }) => type === t.name && t.relations.some((r) => r.name === relation)),
    );
    if (extended.length > 0) bases.set(t.name, extended.map((group) => group.base));
  }
  for (const t of types) {
    const extended = bases.get(t.name);
    if (!extended) continue;
    w.text += `interface ${interfaceName(t.name)} extends ${extended.join(", ")} {\n`;
    relationProperties(t, "  ");
    w.text += "}\n";
  }

  w.text += "\n// Relation names as runtime constants: rel.<type>.<relation> === \"<relation>\".\n";
  w.text += `export interface ${name} {\n`;
  for (const t of types) {
    w.doc("  ", defs.types.get(t.name)?.line);
    w.text += "  readonly ";
    w.key(t.name, { kind: "type", type: t.name, section: "FgaRelations" });
    if (bases.has(t.name)) {
      // The mapped type turns the interface into a plain object type, which
      // stays assignable to Record<string, string> and is expanded in hovers.
      const name = interfaceName(t.name);
      w.text += `: { [K in keyof ${name}]: ${name}[K] };\n`;
      continue;
    }
    w.text += ": {\n";
    relationProperties(t, "    ");
    w.text += "  };\n";
  }
  w.text += "}\n";
}

/**
 * References to types/relations *inside* the model (`or editor`,
 * `viewer from parent`, `[group#member]`), as indexed-access types mapped
 * back to those tokens, so references/rename from TS also cover them.
 */
function writeReferences(w: Writer, m: Model, refs: Ref[]): void {
  const targets = refs.flatMap((r) => resolveRef(m, r));
  if (targets.length === 0) return;
  w.text += "\n// Type and relation references inside the model (for find-references / rename).\n";
  w.text += "export type FgaModelReferences = [\n";
  for (const r of targets) {
    w.text += "  FgaRelations[";
    const tStart = w.base + w.text.length + 1;
    w.text += JSON.stringify(r.type);
    if (r.relation === undefined) {
      w.anchors.push({ kind: "ref", start: tStart, length: r.type.length, target: r.at, section: "refs" });
    } else {
      w.text += "][";
      w.anchors.push({ kind: "ref", start: w.base + w.text.length + 1, length: r.relation.length, target: r.at, section: "refs" });
      w.text += JSON.stringify(r.relation);
    }
    w.text += "],\n";
  }
  w.text += "];\n";
}

/**
 * @param defs used for JSDoc text and in-model references
 * @param base offset where this text will be appended
 */
export function generateConstants(m: Model, defs: Definitions, base: number): { text: string; anchors: ConstantAnchor[] } {
  const w = new Writer(base);
  const types = m.types.filter((t) => t.relations.length > 0);
  const linked = linkRelations(m, defs.refs);
  w.text += linkedBases(linked);
  writeRelations(w, "FgaRelations", types, defs, linked);

  w.text += "\nexport const rel: FgaRelations = {\n";
  for (const t of types) {
    w.doc("  ", defs.types.get(t.name)?.line);
    w.text += "  ";
    w.key(t.name, { kind: "type", type: t.name, section: "rel" });
    w.text += ": {\n";
    for (const r of t.relations) {
      w.doc("    ", defs.relations.get(`${t.name}#${r.name}`)?.line);
      w.text += "    ";
      w.key(r.name, { kind: "relation", type: t.name, relation: r.name, section: "rel" });
      w.text += `: ${JSON.stringify(r.name)},\n`;
    }
    w.text += "  },\n";
  }
  w.text += "};\n";

  writeReferences(w, m, defs.refs);
  return { text: w.text, anchors: w.anchors };
}

/**
 * The constants of a modular model, for `fga.mod`. The names are declared in
 * the modules (see generateModule), because mappings can't point to other files.
 * @param imports the import path of each module
 */
export function generateModularConstants(linked: LinkedGroup[], imports: string[]): string {
  const names = imports.map((_, i) => `FgaModule${i + 1}`);
  return (
    linkedBases(linked, "export ") +
    "\n" +
    imports.map((path, i) => `import type { FgaModuleRelations as ${names[i]} } from ${JSON.stringify(path)};\n`).join("") +
    `export type FgaRelations = ${names.join(" & ") || "{}"};\n` +
    "export declare const rel: FgaRelations;\n"
  );
}

/**
 * The names that one module of a modular model defines and refers to.
 * @param m the whole model
 * @param modFile the import path of `fga.mod`
 */
export function generateModule(m: Model, defs: Definitions, linked: LinkedGroup[], modFile: string): { text: string; anchors: ConstantAnchor[] } {
  const w = new Writer();
  const types = m.types
    .filter((t) => t.relations.length > 0 && defs.types.has(t.name))
    .map((t) => ({ ...t, relations: t.relations.filter((r) => defs.relations.has(`${t.name}#${r.name}`)) }));
  const imported = ["FgaRelations", ...linked.map((group) => group.base)];
  w.text += `import type { ${imported.join(", ")} } from ${JSON.stringify(modFile)};\n`;
  writeRelations(w, "FgaModuleRelations", types, defs, linked);
  writeReferences(w, m, defs.refs);

  // TypeScript 7.1.2 only searches a file for a name if the file has it outside
  // of indexed access types. So that it finds the references above to names from
  // other modules, declare something else with the same names.
  const names = new Set(defs.refs.flatMap((r) => resolveRef(m, r)).map((r) => r.relation ?? r.type));
  if (names.size > 0) {
    w.text += `\nexport interface FgaReferencedNames {\n${[...names].map((n) => `  ${JSON.stringify(n)}: never;\n`).join("")}}\n`;
  }
  return { text: w.text, anchors: w.anchors };
}

/** Escapes the characters a type name can have but an identifier can't, such as `-` and `.`. */
function interfaceName(type: string): string {
  return "FgaRelations_" + type.replace(/[^A-Za-z0-9_]/g, (c) => "$" + c.charCodeAt(0).toString(16));
}

/**
 * Group the relations that have to be renamed together: those that share a
 * reference, directly or through a chain of other relations.
 * @param refs the targets of each reference
 */
function linkedRelations(refs: Target[][]): LinkedRelation[][] {
  const groups = new Map<string, Map<string, LinkedRelation>>(); // `type#relation` -> its group, a Map of such keys to targets
  for (const targets of refs) {
    if (targets.length < 2) continue;
    const merged = new Map<string, LinkedRelation>();
    for (const { type, relation } of targets) {
      if (relation === undefined) continue; // only relations have several targets
      const id = `${type}#${relation}`;
      for (const [k, v] of groups.get(id) ?? new Map([[id, { type, relation }]])) merged.set(k, v);
    }
    for (const id of merged.keys()) groups.set(id, merged);
  }
  return [...new Set(groups.values())].map((group) => [...group.values()]);
}

/**
 * Turn a located DSL reference into zero or more `FgaRelations[type][rel]`
 * accesses. `X from Y` fans out to every type Y can point at that has X.
 */
function resolveRef(m: Model, r: Ref): Target[] {
  const typeOf = (n: string) => m.types.find((t) => t.name === n);
  const hasRel = (t: string, n: string) => typeOf(t)?.relations.some((x) => x.name === n);
  if (r.kind === "type") return typeOf(r.type)?.relations.length ? [{ type: r.type, at: r.at }] : [];
  if (r.kind === "relation") return hasRel(r.type, r.relation) ? [{ type: r.type, relation: r.relation, at: r.at }] : [];
  const ts = typeOf(r.type)?.relations.find((x) => x.name === r.tupleset);
  const targets = [...new Set((ts?.allowedUsers ?? []).map((u) => u.type))];
  return targets.filter((t) => hasRel(t, r.relation)).map((t) => ({ type: t, relation: r.relation, at: r.at }));
}

/**
 * Plain JS module for runtimes/bundlers that don't run tsc (esbuild, Vite,
 * Node loader). Same values as the virtual TS, no types.
 */
export function generateConstantsJS(m: Model): string {
  const obj: Record<string, Record<string, string>> = {};
  for (const t of m.types) {
    if (t.relations.length === 0) continue;
    obj[t.name] = Object.fromEntries(t.relations.map((r) => [r.name, r.name]));
  }
  return `export const rel = ${JSON.stringify(obj, null, 2)};\n`;
}
