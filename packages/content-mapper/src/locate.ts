// Finds where types, relations and conditions are defined and referenced in a
// .fga file, using the syntax transformer's ANTLR parse tree.
//
// The package's public API doesn't return the tree, so this loads its generated
// lexer and parser from dist/gen. That path isn't a documented entry point,
// which is one reason the dependency is pinned to an exact version. antlr4 is
// resolved from the transformer, because the parser must get token and stream
// objects from the same copy it was built on.

import { createRequire } from "node:module";
import type * as Antlr from "antlr4";
import type LexerClass from "@openfga/syntax-transformer/dist/gen/OpenFGALexer.js";
import type ParserClass from "@openfga/syntax-transformer/dist/gen/OpenFGAParser.js";
import type ListenerClass from "@openfga/syntax-transformer/dist/gen/OpenFGAParserListener.js";

const require = createRequire(import.meta.url);
const Lexer: typeof LexerClass = require("@openfga/syntax-transformer/dist/gen/OpenFGALexer").default;
const Parser: typeof ParserClass = require("@openfga/syntax-transformer/dist/gen/OpenFGAParser").default;
const Listener: typeof ListenerClass = require("@openfga/syntax-transformer/dist/gen/OpenFGAParserListener").default;
const antlr: typeof Antlr = createRequire(require.resolve("@openfga/syntax-transformer"))("antlr4");

/** UTF-16 offsets in the original text. */
export interface Span {
  start: number;
  length: number;
}

/** A name used inside the model. "ttu" is the `relation` in `relation from tupleset`. */
export type Ref =
  | { kind: "type"; type: string; at: Span }
  | { kind: "relation"; type: string; relation: string; at: Span }
  | { kind: "ttu"; type: string; tupleset: string; relation: string; at: Span };

export interface Definitions {
  model: Span | null;
  /** The name in `module name`, the header of a file of a modular model. */
  module: Span | null;
  /** `line` is the trimmed source line. */
  types: Map<string, Span & { line: string }>;
  /** Keyed by `type#relation`. `body` is everything after the name. */
  relations: Map<string, Span & { line: string; body: Span }>;
  conditions: Map<string, Span>;
  refs: Ref[];
  /** Conditions after `with`. */
  conditionRefs: { condition: string; at: Span }[];
}

/**
 * The same comment and whitespace stripping the transformer does before it
 * parses. It only cuts the end of a line or empties it, so the line and column
 * of every remaining token are also right for the original text.
 */
function stripComments(line: string): string {
  if (line.trimStart()[0] === "#") return "";
  return line.split(" #")[0]!.trimEnd();
}

/** The text with every comment replaced by spaces, so that offsets stay the same. */
export function blankComments(content: string): string {
  return content
    .split("\n")
    .map((line) => stripComments(line).padEnd(line.length))
    .join("\n");
}

function createLexer(content: string) {
  const lexer = new Lexer(new antlr.CharStream(content.split("\n").map(stripComments).join("\n")));
  lexer.removeErrorListeners();
  return lexer;
}

/**
 * The name token of the first type that is called one of `names` and has
 * relations. This only reads tokens, so it also works if the model has errors.
 */
export function findTypeWithRelations(content: string, names: string[]): Antlr.Token | undefined {
  const tokens = createLexer(content)
    .getAllTokens()
    .filter((token) => token.type !== Parser.WHITESPACE && token.type !== Parser.NEWLINE);
  return tokens.find(
    (token, i) =>
      names.includes(token.text) &&
      tokens[i - 1]?.type === Parser.TYPE &&
      tokens[i + 1]?.type === Parser.RELATIONS,
  );
}

/**
 * Locate definitions and in-model references. Expects a model or module that
 * already parsed without errors. `extend type x` counts as a definition of x.
 */
export function locateDefinitions(content: string): Definitions {
  const lines = content.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }

  const parser = new Parser(new antlr.CommonTokenStream(createLexer(content)));
  parser.removeErrorListeners();

  // Every name in the grammar is a single token. ANTLR lines are one-based.
  const span = (token: Antlr.Token): Span => ({ start: starts[token.line - 1]! + token.column, length: token.text.length });
  const defSpan = (token: Antlr.Token) => ({ ...span(token), line: lines[token.line - 1]!.trim() });

  const defs: Definitions = { model: null, module: null, types: new Map(), relations: new Map(), conditions: new Map(), refs: [], conditionRefs: [] };
  let type = ""; // the type whose relations are being walked

  const listener = new Listener();
  listener.enterModelHeader = (ctx) => {
    const token = ctx.MODEL()?.symbol;
    if (token) defs.model = span(token);
  };
  listener.enterModuleHeader = (ctx) => {
    if (ctx._moduleName) defs.module = span(ctx._moduleName.start);
  };
  listener.enterTypeDef = (ctx) => {
    type = "";
    if (!ctx._typeName) return;
    type = ctx._typeName.getText();
    defs.types.set(type, defSpan(ctx._typeName.start));
  };
  listener.enterRelationDeclaration = (ctx) => {
    const name = ctx.relationName();
    if (!type || !name) return;
    const def = defSpan(name.start);
    const start = def.start + def.length;
    const last = span(ctx.stop ?? name.start);
    const body = { start, length: last.start + last.length - start };
    defs.relations.set(`${type}#${name.getText()}`, { ...def, body });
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
  listener.enterRelationDefTypeRestriction = (ctx) => {
    const name = ctx.conditionName(); // not set for $expression
    if (type && name) defs.conditionRefs.push({ condition: name.getText(), at: span(name.start) });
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
