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

/**
 * @param defs used for JSDoc text and in-model references
 * @param base offset where this text will be appended
 */
export function generateConstants(m: Model, defs: Definitions, base: number): { text: string; anchors: ConstantAnchor[] } {
  let text = "";
  const anchors: ConstantAnchor[] = [];
  const key = (name: string, anchor: ConstantName) => {
    // Anchor the bare identifier (inside the quotes if it has to be quoted),
    // so the virtual text equals the original name.
    const quoted = !tsIdentifier.test(name);
    anchors.push({ ...anchor, start: base + text.length + (quoted ? 1 : 0), length: name.length });
    text += quoted ? JSON.stringify(name) : name;
  };
  const doc = (indent: string, line: string | undefined) => {
    if (!line) return;
    text += `${indent}/** \`${line.replaceAll("*/", "*\\/")}\` */\n`;
  };

  const types = m.types.filter((t) => t.relations.length > 0);

  const relationProperties = (t: Type, indent: string) => {
    for (const r of t.relations) {
      doc(indent, defs.relations.get(`${t.name}#${r.name}`)?.line);
      text += `${indent}readonly `;
      key(r.name, { kind: "relation", type: t.name, relation: r.name, section: "FgaRelations" });
      text += `: ${JSON.stringify(r.name)};\n`;
    }
  };

  const refs = defs.refs.map((r) => resolveRef(m, r));

  // With `define parent: [a, b]`, the `viewer` in `viewer from parent` is both
  // a#viewer and b#viewer. Renaming only one of them would silently drop access
  // through the other. So both types get an interface that inherits `viewer`
  // from a shared base: TS renames an inherited property together with its base
  // and every other override.
  const linked = linkedRelations(refs);
  const bases = new Map<string, string[]>(); // type -> names of the bases it extends
  if (linked.length > 0) text += "\n// Relations that one `x from y` reaches on several types. They are renamed together.\n";
  linked.forEach((group, i) => {
    const base = `FgaLinkedRelation${i + 1}`;
    const relation = JSON.stringify(group[0]!.relation);
    text += `interface ${base} { readonly ${relation}: ${relation} }\n`;
    for (const { type } of group) bases.set(type, [...(bases.get(type) ?? []), base]);
  });
  for (const t of types) {
    const extended = bases.get(t.name);
    if (!extended) continue;
    text += `interface ${interfaceName(t.name)} extends ${extended.join(", ")} {\n`;
    relationProperties(t, "  ");
    text += "}\n";
  }

  text += "\n// Relation names as runtime constants: rel.<type>.<relation> === \"<relation>\".\n";
  text += "export interface FgaRelations {\n";
  for (const t of types) {
    doc("  ", defs.types.get(t.name)?.line);
    text += "  readonly ";
    key(t.name, { kind: "type", type: t.name, section: "FgaRelations" });
    if (bases.has(t.name)) {
      // The mapped type turns the interface into a plain object type, which
      // stays assignable to Record<string, string> and is expanded in hovers.
      const name = interfaceName(t.name);
      text += `: { [K in keyof ${name}]: ${name}[K] };\n`;
      continue;
    }
    text += ": {\n";
    relationProperties(t, "    ");
    text += "  };\n";
  }
  text += "}\n\n";

  text += "export const rel: FgaRelations = {\n";
  for (const t of types) {
    doc("  ", defs.types.get(t.name)?.line);
    text += "  ";
    key(t.name, { kind: "type", type: t.name, section: "rel" });
    text += ": {\n";
    for (const r of t.relations) {
      doc("    ", defs.relations.get(`${t.name}#${r.name}`)?.line);
      text += "    ";
      key(r.name, { kind: "relation", type: t.name, relation: r.name, section: "rel" });
      text += `: ${JSON.stringify(r.name)},\n`;
    }
    text += "  },\n";
  }
  text += "};\n";

  // References to types/relations *inside* the model (`or editor`,
  // `viewer from parent`, `[group#member]`), as indexed-access types mapped
  // back to those tokens, so references/rename from TS also cover them.
  const targets = refs.flat();
  if (targets.length > 0) {
    text += "\n// Type and relation references inside the model (for find-references / rename).\n";
    text += "export type FgaModelReferences = [\n";
    for (const r of targets) {
      text += "  FgaRelations[";
      const tStart = base + text.length + 1;
      text += JSON.stringify(r.type);
      if (r.relation === undefined) {
        anchors.push({ kind: "ref", start: tStart, length: r.type.length, target: r.at, section: "refs" });
      } else {
        text += "][";
        anchors.push({ kind: "ref", start: base + text.length + 1, length: r.relation.length, target: r.at, section: "refs" });
        text += JSON.stringify(r.relation);
      }
      text += "],\n";
    }
    text += "];\n";
  }

  return { text, anchors };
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
