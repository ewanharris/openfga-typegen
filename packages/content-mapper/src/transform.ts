// Core of the content mapper: .fga text -> { text, extension, mappings, diagnostics }.
// Pure (no I/O), so it can be unit tested without TypeScript.

import { transformer, errors } from "@openfga/syntax-transformer";
import { errorMessage, from } from "./ir.ts";
import type { Model } from "./ir.ts";
import { generate, defaultHeader } from "./typescript.ts";
import type { Anchor } from "./typescript.ts";
import { generateConstants, generateConstantsJS } from "./constants.ts";
import type { ConstantAnchor } from "./constants.ts";
import { locateDefinitions } from "./locate.ts";
import type { Definitions, Span } from "./locate.ts";
import { validate } from "./validate.ts";

// Mapper-authored diagnostic codes. TS prefixes them with the diagnosticSource
// ("openfga"), e.g. "openfga1001".
export const DiagnosticCode = {
  Syntax: 1001,
  Validation: 1002,
  Generate: 1003,
  Internal: 1099,
} as const;

// SpanMapKind / SpanMapFeature from contentmapper.schema.json
const SpanKindVerbatim = 0;
const SpanKindAtom = 1;
const SpanKindAlias = 2;
const SpanFeatureDefinition = 8;

// Parts of the `constants` output whose names map back to the .fga file.
// Several parts may map to the same original span.
const CONSTANT_SECTIONS = ["FgaRelations", "rel", "refs"];

/** A problem in the `.fga` source. Offsets are UTF-16 code units. */
export interface Diagnostic {
  messageText: string;
  start: number;
  length: number;
  code: number;
}

/** Links a span of the generated TypeScript to a span of the `.fga` source. */
export type SpanMapSegment = [
  virtualStart: number,
  virtualLength: number,
  originalStart: number,
  originalLength: number,
  kind: number,
  features?: number,
];

export interface TransformOptions {
  /** Name of the model file, used in the header comment. */
  fileName?: string | undefined;
  /** Return `mappings`. Default: true. */
  mappings?: boolean | undefined;
  /** Also generate the `rel` constants. Default: false. */
  constants?: boolean | undefined;
}

export interface TransformResult {
  /** The generated TypeScript, or a module of `any` types if the model has errors. */
  text: string;
  extension: ".ts";
  mappings?: SpanMapSegment[];
  /** Present only if the model has errors. */
  diagnostics?: Diagnostic[];
}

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
 * Turn the text of an `.fga` model into TypeScript. Model errors are returned
 * as `diagnostics`, not thrown.
 */
export function transform(content: string, opts: TransformOptions = {}): TransformResult {
  const lines = lineStarts(content);
  const diagnostics: Diagnostic[] = [];

  // 1. Syntax + semantic validation. validate throws DSLSyntaxError or
  //    ModelValidationError, each with .errors[] carrying zero-based
  //    line/column ranges.
  try {
    validate(content);
  } catch (err) {
    diagnostics.push(...toDiagnostics(err, content, lines));
  }
  if (diagnostics.length > 0) {
    return { text: fallback(opts), extension: ".ts", diagnostics };
  }

  // 2. DSL -> JSON -> IR -> TypeScript.
  let ir: Model;
  let generated: { text: string; anchors: Anchor[] };
  try {
    ir = from(transformer.transformDSLToJSONObject(content));
    generated = generate(ir, { header: defaultHeader(baseName(opts.fileName)) });
  } catch (err) {
    const d = toDiagnostics(err, content, lines);
    return {
      text: fallback(opts),
      extension: ".ts",
      diagnostics: d.length
        ? d
        : [{ messageText: `openfga: ${errorMessage(err)}`, start: 0, length: 0, code: DiagnosticCode.Generate }],
    };
  }

  if (!opts.constants) {
    const result: TransformResult = { text: generated.text, extension: ".ts" };
    if (opts.mappings !== false) {
      result.mappings = buildMappings(generated.anchors, locateDefinitions(content));
    }
    return result;
  }

  // Append FgaRelations + `rel` after the unchanged typed output.
  const defs = locateDefinitions(content);
  const extra = generateConstants(ir, defs, generated.text.length);
  const result: TransformResult = { text: generated.text + extra.text, extension: ".ts" };
  if (opts.mappings !== false) {
    result.mappings = buildConstantMappings([...generated.anchors, ...extra.anchors], defs);
  }
  return result;
}

const fallback = (opts: TransformOptions) => (opts.constants ? FALLBACK + FALLBACK_CONSTANTS : FALLBACK);

/**
 * Turn the text of an `.fga` model into a JavaScript module that exports the
 * `rel` constants. Throws if the model has errors.
 */
export function transformToJS(content: string): string {
  validate(content);
  return generateConstantsJS(from(transformer.transformDSLToJSONObject(content)));
}

// ---------------------------------------------------------------------------
// Diagnostics

/** The offset of the start of each line. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) starts.push(i + 1);
  }
  return starts;
}

function offsetOf(lines: number[], content: string, line: number, column = 0): number {
  if (line < 0) return 0;
  if (line >= lines.length) return content.length;
  const lineEnd = line + 1 < lines.length ? lines[line + 1]! - 1 : content.length;
  return Math.min(lines[line]! + Math.max(column, 0), lineEnd);
}

/**
 * Convert syntax-transformer errors into content-mapper diagnostics
 * (UTF-16 offsets in the original file). Antlr columns are code-unit
 * based for BMP text, so this is exact for ASCII models.
 */
function toDiagnostics(err: unknown, content: string, lines: number[]): Diagnostic[] {
  const list: unknown[] = err instanceof errors.BaseMultiError ? err.errors : [err];
  const code =
    err instanceof errors.DSLSyntaxError
      ? DiagnosticCode.Syntax
      : err instanceof errors.ModelValidationError
        ? DiagnosticCode.Validation
        : DiagnosticCode.Internal;

  return list.map((e) => {
    const messageText = e instanceof errors.BaseError ? e.msg : errorMessage(e);
    if (!(e instanceof errors.BaseError) || !e.line) return { messageText, start: 0, length: 0, code };
    const start = offsetOf(lines, content, e.line.start, e.column?.start);
    let end = offsetOf(lines, content, e.line.end ?? e.line.start, e.column?.end ?? e.column?.start);
    if (end < start) end = start;
    return { messageText, start, length: end - start, code };
  });
}

// ---------------------------------------------------------------------------
// Mappings: map type / relation / condition names in the virtual
// TS back to where they are defined in the .fga.

/**
 * Links the `relation` key in FgaWriteTuple to the relation, so that go to
 * definition works on the key in `relation: "viewer"`. TypeScript has no
 * definition for the string itself. Other features, such as rename, must not use
 * this link. It isn't an alias, because errors would then call the key "viewer".
 *
 * The other tuple types have one key for all relations of a type. Splitting them
 * up would make TypeScript reject some variables that can be one of many
 * relations, because it only tries 25 combinations.
 */
function relationKeyMapping(a: Anchor | ConstantAnchor, defs: Definitions): SpanMapSegment | undefined {
  if (a.kind !== "relationKey") return undefined;
  const target = defs.relations.get(`${a.type}#${a.relation}`);
  return target && [a.start, a.length, target.start, target.length, SpanKindAtom, SpanFeatureDefinition];
}

/**
 * Build SpanMapSegments. Apart from the `relation` keys, each original
 * definition is the target of only one virtual span. We map the first
 * occurrence of each name: types in `FgaType`, relations in
 * `FgaTypeRelation`, conditions in `FgaCondition`.
 */
function buildMappings(anchors: Anchor[], defs: Definitions): SpanMapSegment[] {
  const used = new Set<string>();
  const segs: SpanMapSegment[] = [];
  for (const a of anchors) {
    const keyMapping = relationKeyMapping(a, defs);
    if (keyMapping) segs.push(keyMapping);
    let target: Span | null | undefined;
    let key = "";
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
 * span may be the target of several virtual spans (one per section in
 * CONSTANT_SECTIONS). Verbatim (kind 0) is used where the virtual text is identical
 * to the original; the FgaModel <-> `model` alias stays kind 2.
 */
function buildConstantMappings(anchors: (Anchor | ConstantAnchor)[], defs: Definitions): SpanMapSegment[] {
  const segs: SpanMapSegment[] = [];
  const used = new Set<string>();
  for (const a of anchors) {
    const keyMapping = relationKeyMapping(a, defs);
    if (keyMapping) segs.push(keyMapping);
    let target: Span | null | undefined;
    let key: string;
    if (a.kind === "model") {
      target = defs.model;
      key = "model";
    } else if (!CONSTANT_SECTIONS.includes(a.section)) {
      continue;
    } else if (a.kind === "ref") {
      target = a.target;
      key = `ref:${a.start}`;
    } else if (a.kind === "type") {
      target = defs.types.get(a.type);
      key = `${a.section}:${a.type}`;
    } else if (a.kind === "relation") {
      target = defs.relations.get(`${a.type}#${a.relation}`);
      key = `${a.section}:${a.type}#${a.relation}`;
    } else {
      continue; // conditions have no constants
    }
    if (!target) continue;
    if (used.has(key)) continue; // first occurrence per section
    used.add(key);
    segs.push([a.start, a.length, target.start, target.length, a.kind === "model" ? SpanKindAlias : SpanKindVerbatim]);
  }
  segs.sort((x, y) => x[0] - y[0]);
  return segs;
}

function baseName(fileName: string | undefined): string | undefined {
  if (!fileName) return undefined;
  const i = Math.max(fileName.lastIndexOf("/"), fileName.lastIndexOf("\\"));
  return fileName.slice(i + 1);
}
