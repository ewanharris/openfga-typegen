// Core of the content mapper: .fga text -> { text, extension, mappings, diagnostics }.
// Pure (no I/O), so it can be unit tested without TypeScript.

import { transformer, validator, errors } from "@openfga/syntax-transformer";
import { from } from "./ir.mjs";
import { generate, defaultHeader } from "./typescript.mjs";
import { generateConstants, generateConstantsJS } from "./constants.mjs";
import { locateDefinitions } from "./locate.mjs";

export { from } from "./ir.mjs";
export { generate } from "./typescript.mjs";
export { locateDefinitions } from "./locate.mjs";

// Mapper-authored diagnostic codes. TS prefixes them with the diagnosticSource
// ("openfga"), e.g. "openfga1001".
export const DiagnosticCode = {
  Syntax: 1001,
  Validation: 1002,
  Generate: 1003,
  Internal: 1099,
};

// SpanMapKind / SpanMapFeature from contentmapper.schema.json
const SpanKindVerbatim = 0;
const SpanKindAlias = 2;

// Experimental `constants` option: which generated sections map a type /
// relation name back to its definition in the .fga. Several sections may map
// to the same original span.
const DEFAULT_CONSTANT_SECTIONS = ["FgaRelations", "rel", "refs"];

/**
 * @typedef {{ messageText: string, start: number, length: number, code: number }} Diagnostic
 * @typedef {[number, number, number, number, number, number?]} SpanMapSegment
 * @typedef {{ text: string, extension: ".ts", mappings?: SpanMapSegment[], diagnostics?: Diagnostic[] }} TransformResult
 */

/**
 * Fallback module returned when the model does not parse/validate. Every export
 * is `any` so the only errors the user sees are the mapper's own diagnostics
 * on the .fga file instead of a cascade in every importing file.
 */
const FALLBACK = `// openfga content mapper: model has errors, see diagnostics on the .fga file.
export type FgaType = any;
export type FgaUser = any;
export type FgaCondition = any;
export type FgaTypeRelation = any;
export type FgaRelationTuple = any;
export type FgaWriteTuple = any;
export type FgaModel = any;
`;
const FALLBACK_CONSTANTS = `export type FgaRelations = any;
export const rel: any = {};
`;

/**
 * @param {string} content original .fga source
 * @param {{ fileName?: string, mappings?: boolean, constants?: boolean, constantSections?: string[], constantKind?: 0 | 2 }} [opts]
 * @returns {TransformResult}
 */
export function transform(content, opts = {}) {
  const lines = lineStarts(content);
  /** @type {Diagnostic[]} */
  const diagnostics = [];

  // 1. Syntax + semantic validation. validateDSL throws DSLSyntaxError or
  //    ModelValidationError, each with .errors[] carrying zero-based
  //    line/column ranges.
  try {
    validator.validateDSL(content);
  } catch (err) {
    diagnostics.push(...toDiagnostics(err, content, lines));
  }
  if (diagnostics.length > 0) {
    return { text: fallback(opts), extension: ".ts", diagnostics };
  }

  // 2. DSL -> JSON -> IR -> TypeScript.
  let generated;
  try {
    const model = transformer.transformDSLToJSONObject(content);
    generated = generate(from(model), { header: defaultHeader(baseName(opts.fileName)) });
  } catch (err) {
    const d = toDiagnostics(err, content, lines);
    return {
      text: fallback(opts),
      extension: ".ts",
      diagnostics: d.length
        ? d
        : [{ messageText: `openfga: ${err?.message ?? err}`, start: 0, length: 0, code: DiagnosticCode.Generate }],
    };
  }

  if (!opts.constants) {
    /** @type {TransformResult} */
    const result = { text: generated.text, extension: ".ts" };
    if (opts.mappings !== false) {
      result.mappings = buildMappings(generated.anchors, locateDefinitions(content));
    }
    return result;
  }

  // Experimental: append FgaRelations + `rel` after the unchanged typed output.
  const defs = locateDefinitions(content);
  const ir = from(transformer.transformDSLToJSONObject(content));
  const extra = generateConstants(ir, defs, generated.text.length);
  /** @type {TransformResult} */
  const result = { text: generated.text + extra.text, extension: ".ts" };
  if (opts.mappings !== false) {
    result.mappings = buildConstantMappings(
      [...generated.anchors, ...extra.anchors],
      defs,
      opts.constantSections ?? DEFAULT_CONSTANT_SECTIONS,
      opts.constantKind ?? SpanKindVerbatim,
    );
  }
  return result;
}

const fallback = (opts) => (opts.constants ? FALLBACK + FALLBACK_CONSTANTS : FALLBACK);

/**
 * Plain-JS module for bundler plugins / loaders: `export const rel = {...}`.
 * Throws with the mapper diagnostics if the model has errors.
 * @param {string} content
 */
export function transformToJS(content) {
  validator.validateDSL(content);
  return generateConstantsJS(from(transformer.transformDSLToJSONObject(content)));
}

// ---------------------------------------------------------------------------
// Diagnostics

/** @param {string} text @returns {number[]} offset of the start of each line */
export function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) starts.push(i + 1);
  }
  return starts;
}

function offsetOf(lines, content, line, column) {
  if (line == null || line < 0) return 0;
  if (line >= lines.length) return content.length;
  const lineEnd = line + 1 < lines.length ? lines[line + 1] - 1 : content.length;
  return Math.min(lines[line] + Math.max(column ?? 0, 0), lineEnd);
}

/**
 * Convert syntax-transformer errors into content-mapper diagnostics
 * (UTF-16 offsets in the original file). Antlr columns are code-unit
 * based for BMP text, so this is exact for ASCII models.
 * @returns {Diagnostic[]}
 */
export function toDiagnostics(err, content, lines = lineStarts(content)) {
  const list = Array.isArray(err?.errors) ? err.errors : [err];
  const code =
    err instanceof errors.DSLSyntaxError
      ? DiagnosticCode.Syntax
      : err instanceof errors.ModelValidationError
        ? DiagnosticCode.Validation
        : DiagnosticCode.Internal;

  return list.map((e) => {
    const msg = e?.msg ?? e?.message ?? String(e);
    if (!e?.line) {
      return { messageText: msg, start: 0, length: 0, code };
    }
    const start = offsetOf(lines, content, e.line.start, e.column?.start);
    let end = offsetOf(lines, content, e.line.end ?? e.line.start, e.column?.end ?? e.column?.start);
    if (end < start) end = start;
    return { messageText: msg, start, length: end - start, code };
  });
}

// ---------------------------------------------------------------------------
// Mappings: map type / relation / condition names in the virtual
// TS back to where they are defined in the .fga.

/**
 * Build SpanMapSegments. The protocol requires segments to be ordered and
 * disjoint in virtual space *and* within the original text, so each original
 * definition can be the target of only one virtual span. We map the first
 * occurrence of each name: types in `FgaType`, relations in
 * `FgaTypeRelation`, conditions in `FgaCondition`.
 * @returns {SpanMapSegment[]}
 */
export function buildMappings(anchors, defs) {
  const used = new Set();
  /** @type {SpanMapSegment[]} */
  const segs = [];
  for (const a of anchors) {
    let target;
    let key;
    if (a.kind === "model") {
      // `interface FgaModel` <-> the `model` keyword
      key = "m";
      target = defs.model;
    } else if (a.kind === "type" && a.section === "FgaType") {
      key = `t:${a.type}`;
      target = defs.types.get(a.type);
    } else if (a.kind === "relation" && a.section === "FgaTypeRelation") {
      key = `r:${a.type}#${a.relation}`;
      target = defs.relations.get(`${a.type}#${a.relation}`);
    } else if (a.kind === "condition" && a.section === "FgaCondition") {
      key = `c:${a.condition}`;
      target = defs.conditions.get(a.condition);
    }
    if (!target || used.has(key)) continue;
    used.add(key);
    segs.push([a.start, a.length, target.start, target.length, SpanKindAlias]);
  }
  segs.sort((x, y) => x[0] - y[0]);
  return segs;
}

/**
 * Mappings for the `constants` variant. Unlike buildMappings, an original
 * span may be the target of several virtual spans (one per section listed in
 * `sections`). Verbatim (kind 0) is used where the virtual text is identical
 * to the original; the FgaModel <-> `model` alias stays kind 2.
 * @returns {SpanMapSegment[]}
 */
export function buildConstantMappings(anchors, defs, sections, kind) {
  const segs = [];
  const used = new Set();
  for (const a of anchors) {
    let target;
    if (a.kind === "model") target = defs.model;
    else if (!sections.includes(a.section)) continue;
    else if (a.kind === "ref") target = a.target;
    else if (a.kind === "type") target = defs.types.get(a.type);
    else if (a.kind === "relation") target = defs.relations.get(`${a.type}#${a.relation}`);
    else if (a.kind === "condition") target = defs.conditions.get(a.condition);
    if (!target) continue;
    const key = a.kind === "ref" ? `ref:${a.start}` : `${a.section}:${a.kind}:${a.type ?? ""}#${a.relation ?? a.condition ?? ""}`;
    if (used.has(key)) continue; // first occurrence per section
    used.add(key);
    segs.push([a.start, a.length, target.start, target.length, a.kind === "model" ? SpanKindAlias : kind]);
  }
  segs.sort((x, y) => x[0] - y[0]);
  return segs;
}

function baseName(fileName) {
  if (!fileName) return undefined;
  const i = Math.max(fileName.lastIndexOf("/"), fileName.lastIndexOf("\\"));
  return fileName.slice(i + 1);
}
