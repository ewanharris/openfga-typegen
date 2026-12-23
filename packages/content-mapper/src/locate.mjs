// Finds where types, relations and conditions are defined and referenced in a
// .fga file, using the syntax transformer's ANTLR parse tree.
//
// The package's public API doesn't return the tree, so this loads its generated
// lexer and parser from dist/gen. That path isn't a documented entry point,
// which is one reason the dependency is pinned to an exact version. antlr4 is
// resolved from the transformer, because the parser must get token and stream
// objects from the same copy it was built on.

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Lexer = require("@openfga/syntax-transformer/dist/gen/OpenFGALexer").default;
const Parser = require("@openfga/syntax-transformer/dist/gen/OpenFGAParser").default;
const Listener = require("@openfga/syntax-transformer/dist/gen/OpenFGAParserListener").default;
const antlr = createRequire(require.resolve("@openfga/syntax-transformer"))("antlr4");

/**
 * @typedef {{ start: number, length: number }} Span UTF-16 offsets in the original text
 * @typedef {{ kind: "type", type: string, at: Span }
 *   | { kind: "relation", type: string, relation: string, at: Span }
 *   | { kind: "ttu", type: string, tupleset: string, relation: string, at: Span }} Ref
 *   "ttu" is the `relation` in `relation from tupleset`.
 * @typedef {{ model: Span | null, types: Map<string, Span & { line: string }>,
 *   relations: Map<string, Span & { line: string }>, conditions: Map<string, Span>, refs: Ref[] }} Definitions
 *   `relations` is keyed by `type#relation`; `line` is the trimmed source line.
 */

/**
 * The same comment and whitespace stripping the transformer does before it
 * parses. It only cuts the end of a line or empties it, so the line and column
 * of every remaining token are also right for the original text.
 */
function stripComments(line) {
  if (line.trimStart()[0] === "#") return "";
  return line.split(" #")[0].trimEnd();
}

/**
 * Locate definitions and in-model references. Expects a model that already
 * parsed without errors. `extend type` (modular models) is not handled.
 * @param {string} content
 * @returns {Definitions}
 */
export function locateDefinitions(content) {
  const lines = content.split("\n");
  const starts = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }

  const lexer = new Lexer(new antlr.InputStream(lines.map(stripComments).join("\n")));
  const parser = new Parser(new antlr.CommonTokenStream(lexer));
  lexer.removeErrorListeners();
  parser.removeErrorListeners();

  // Every name in the grammar is a single token. ANTLR lines are one-based.
  const span = (token) => ({ start: starts[token.line - 1] + token.column, length: token.text.length });
  const defSpan = (token) => ({ ...span(token), line: lines[token.line - 1].trim() });

  /** @type {Definitions} */
  const defs = { model: null, types: new Map(), relations: new Map(), conditions: new Map(), refs: [] };
  let type = null; // the type whose relations are being walked

  const listener = new Listener();
  listener.enterModelHeader = (ctx) => {
    const token = ctx.MODEL()?.symbol;
    if (token) defs.model = span(token);
  };
  listener.enterTypeDef = (ctx) => {
    type = null;
    if (!ctx._typeName || ctx.EXTEND()) return;
    type = ctx._typeName.getText();
    defs.types.set(type, defSpan(ctx._typeName.start));
  };
  listener.enterRelationDeclaration = (ctx) => {
    const name = ctx.relationName();
    if (type && name) defs.relations.set(`${type}#${name.getText()}`, defSpan(name.start));
  };
  // [user, user:*, group#member, user with cond]
  listener.enterRelationDefTypeRestrictionBase = (ctx) => {
    const target = ctx._relationDefTypeRestrictionType;
    const relation = ctx._relationDefTypeRestrictionRelation;
    if (!type || !target) return;
    defs.refs.push({ kind: "type", type: target.getText(), at: span(target.start) });
    if (relation) {
      defs.refs.push({ kind: "relation", type: target.getText(), relation: relation.getText(), at: span(relation.start) });
    }
  };
  // `relation`, or `relation from tupleset`
  listener.enterRelationDefRewrite = (ctx) => {
    const name = ctx._rewriteComputedusersetName;
    const tupleset = ctx._rewriteTuplesetName;
    if (!type || !name) return;
    const relation = name.getText();
    if (!tupleset) {
      defs.refs.push({ kind: "relation", type, relation, at: span(name.start) });
      return;
    }
    defs.refs.push({ kind: "ttu", type, tupleset: tupleset.getText(), relation, at: span(name.start) });
    defs.refs.push({ kind: "relation", type, relation: tupleset.getText(), at: span(tupleset.start) });
  };
  listener.enterCondition = (ctx) => {
    const name = ctx.conditionName();
    if (name) defs.conditions.set(name.getText(), span(name.start));
  };

  antlr.ParseTreeWalker.DEFAULT.walk(listener, parser.main());
  return defs;
}
