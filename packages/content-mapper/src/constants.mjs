// Experimental: runtime constants for relation names.
//
//   import { rel } from "./model.fga";
//   rel.document.viewer // "viewer"
//
// Appended *after* the typed-union output, so the existing FgaModel text (and
// its offsets/mappings) stays byte-identical. Emits two declarations of each
// relation: a property of the `FgaRelations` interface (type) and a property
// of the `rel` object (value). Both record anchors so the mapper can map them
// back to `define <name>` / `type <name>` in the .fga.

const tsIdentifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * @param {import("./ir.mjs").Model} m
 * @param {{ relations: Map<string, { line?: string }>, types: Map<string, { line?: string }> }} [defs]
 *   from locateDefinitions(); only used for JSDoc text.
 * @param {number} [base] offset where this text will be appended
 * @returns {{ text: string, anchors: { kind: "type"|"relation", type: string, relation?: string, section: "FgaRelations"|"rel", start: number, length: number }[] }}
 */
export function generateConstants(m, defs, base = 0) {
  let text = "";
  const anchors = [];
  const key = (name, anchor) => {
    // Anchor the bare identifier (inside the quotes if it has to be quoted),
    // so the virtual text equals the original name.
    const quoted = !tsIdentifier.test(name);
    anchors.push({ ...anchor, start: base + text.length + (quoted ? 1 : 0), length: name.length });
    text += quoted ? JSON.stringify(name) : name;
  };
  const doc = (indent, line) => {
    if (!line) return;
    text += `${indent}/** \`${line.replaceAll("*/", "*\\/")}\` */\n`;
  };

  const types = m.types.filter((t) => t.relations.length > 0);

  text += "\n// Relation names as runtime constants: rel.<type>.<relation> === \"<relation>\".\n";
  text += "export interface FgaRelations {\n";
  for (const t of types) {
    doc("  ", defs?.types.get(t.name)?.line);
    text += "  readonly ";
    key(t.name, { kind: "type", type: t.name, section: "FgaRelations" });
    text += ": {\n";
    for (const r of t.relations) {
      doc("    ", defs?.relations.get(`${t.name}#${r.name}`)?.line);
      text += "    readonly ";
      key(r.name, { kind: "relation", type: t.name, relation: r.name, section: "FgaRelations" });
      text += `: ${JSON.stringify(r.name)};\n`;
    }
    text += "  };\n";
  }
  text += "}\n\n";

  text += "export const rel: FgaRelations = {\n";
  for (const t of types) {
    doc("  ", defs?.types.get(t.name)?.line);
    text += "  ";
    key(t.name, { kind: "type", type: t.name, section: "rel" });
    text += ": {\n";
    for (const r of t.relations) {
      doc("    ", defs?.relations.get(`${t.name}#${r.name}`)?.line);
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
  const refs = (defs?.refs ?? []).flatMap((r) => resolveRef(m, r));
  if (refs.length > 0) {
    text += "\n// Type and relation references inside the model (for find-references / rename).\n";
    text += "export type FgaModelReferences = [\n";
    for (const r of refs) {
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

/**
 * Turn a located DSL reference into zero or more `FgaRelations[type][rel]`
 * accesses. `X from Y` fans out to every type Y can point at that has X.
 */
function resolveRef(m, r) {
  const typeOf = (n) => m.types.find((t) => t.name === n);
  const hasRel = (t, n) => typeOf(t)?.relations.some((x) => x.name === n);
  if (r.kind === "type") return typeOf(r.type)?.relations.length ? [{ type: r.type, at: r.at }] : [];
  if (r.kind === "relation") return hasRel(r.type, r.relation) ? [{ type: r.type, relation: r.relation, at: r.at }] : [];
  if (r.kind === "ttu") {
    const ts = typeOf(r.type)?.relations.find((x) => x.name === r.tupleset);
    const targets = [...new Set((ts?.allowedUsers ?? []).map((u) => u.type))];
    return targets.filter((t) => hasRel(t, r.relation)).map((t) => ({ type: t, relation: r.relation, at: r.at }));
  }
  return [];
}

/**
 * Plain JS module for runtimes/bundlers that don't run tsc (esbuild, Vite,
 * Node loader). Same values as the virtual TS, no types.
 * @param {import("./ir.mjs").Model} m
 */
export function generateConstantsJS(m) {
  const obj = {};
  for (const t of m.types) {
    if (t.relations.length === 0) continue;
    obj[t.name] = Object.fromEntries(t.relations.map((r) => [r.name, r.name]));
  }
  return `export const rel = ${JSON.stringify(obj, null, 2)};\n`;
}
