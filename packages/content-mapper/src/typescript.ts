// Generates the TypeScript for a model. Besides the text, generate() also
// returns `anchors`: where each type / relation / condition name was written
// in the output, so the content mapper can build span mappings back to the
// .fga source.

import { errorMessage } from "./ir.ts";
import type { Model, Type, UserTypeRef } from "./ir.ts";

export const SCHEMA_VERSION = "1";

/** What a name in the output stands for, and which part of the output it is in. */
export type AnchorName =
  | { kind: "model"; section: string }
  | { kind: "type"; type: string; section: string }
  | { kind: "relation"; type: string; relation: string; section: string }
  | { kind: "condition"; condition: string; section: string };
export type Anchor = AnchorName & { start: number; length: number };

export interface GenerateOptions {
  name?: string;
  header?: string;
}

const quote = (s: string) => JSON.stringify(s);

/**
 * A string-building helper that remembers where quoted names landed.
 * Members are first rendered as "pieces" (strings with relative anchors) so
 * the union helpers can join them while keeping offsets correct.
 */
class Piece {
  text: string;
  anchors: Anchor[] = [];

  constructor(text = "") {
    this.text = text;
  }
  add(p: string | Piece): this {
    if (typeof p === "string") {
      this.text += p;
    } else {
      const base = this.text.length;
      for (const a of p.anchors) this.anchors.push({ ...a, start: a.start + base });
      this.text += p.text;
    }
    return this;
  }
  /** Append a quoted name and record an anchor on the unquoted name. */
  name(value: string, anchor: AnchorName): this {
    this.anchors.push({ ...anchor, start: this.text.length + 1, length: value.length });
    this.text += quote(value);
    return this;
  }
}

const join = (pieces: Piece[], sep: string) => {
  const out = new Piece();
  pieces.forEach((p, i) => {
    if (i > 0) out.add(sep);
    out.add(p);
  });
  return out;
};

const union = (parts: Piece[]) => (parts.length === 0 ? new Piece("never") : join(parts, " | "));
const multilineUnion = (members: Piece[]) =>
  members.length === 0 ? new Piece(" never") : new Piece("\n  | ").add(join(members, "\n  | "));

const objectID = (typeName: string) => `\`${typeName}:\${string}\``;

// `user:${string}` also matches "user:*", and a type can't exclude one string.
// Only a generic type, which sees the exact string, can reject it.
const CHECKED_TUPLE = `/**
 * The parameter type for a function that takes a write tuple, or an array of
 * them. Rejects "user:*" if the relation doesn't allow it:
 * \`function write<const T extends FgaWriteTuple>(tuple: FgaCheckedTuple<T>)\`
 */
export type FgaCheckedTuple<T> = FgaChecked<T, T>;
type FgaChecked<T, Whole> =
  [T] extends [never] ? T // also lets TypeScript infer T from the argument
  : T extends readonly unknown[] ? { [K in keyof T]: FgaCheckedTuple<T[K]> }
  : [FgaDisallowedWildcard<Whole>] extends [never] ? FgaWriteTuple
  : FgaWriteTuple & { "This relation doesn't allow wildcards": never };
// Goes through every combination, because any of these can be a union.
type FgaDisallowedWildcard<T> =
  T extends { object: \`\${infer Type}:\${string}\`; relation: infer Relation extends string; user: infer User } ?
    FgaWildcardExcept<\`\${Type}#\${Relation}\${FgaConditionSuffix<FgaConditionOf<T>>}\`, User>
  : never;
type FgaConditionOf<T> =
  T extends { condition: infer Condition } ? Condition
  : T extends { condition?: infer Condition } ? Condition | undefined
  : undefined;
type FgaConditionSuffix<Condition> =
  Condition extends { name: infer Name extends string } ?
    string extends Name ? "" : \` with \${Name}\` // without strictNullChecks, undefined gets here too
  : "";
type FgaWildcardExcept<Key, User> =
  Key extends unknown ? Exclude<Extract<User, \`\${string}:*\`>, Key extends keyof FgaWildcards ? FgaWildcards[Key] : never> : never;
`;

/** Generate produces the TypeScript binding for the given IR. */
export function generate(m: Model, opts: GenerateOptions = {}): { text: string; anchors: Anchor[] } {
  const name = opts.name || "FgaModel";
  const writeTuples = writeTupleMembers(m.types);

  const buf = new Piece();
  buf.add(opts.header ?? defaultHeader());

  buf.add("export type FgaType = ")
    .add(union(m.types.map((t) => new Piece().name(t.name, { kind: "type", type: t.name, section: "FgaType" }))))
    .add(";\n");
  buf.add("export type FgaUser = `${FgaType}:${string}`;\n\n");

  buf.add("export type FgaCondition =").add(multilineUnion(conditionMembers(m))).add(";\n\n");

  buf.add("// Every relation on each type: check, expand, listObjects, listUsers, listRelations.\n");
  buf.add("export type FgaTypeRelation =")
    .add(multilineUnion(relationMembers(m.types, "FgaTypeRelation", (t) => new Piece("type: ").add(quote(t)))))
    .add(";\n\n");

  buf.add("export type FgaRelationTuple =")
    .add(multilineUnion(relationMembers(m.types, "FgaRelationTuple", (t) => new Piece("object: " + objectID(t)))))
    .add(";\n\n");

  buf.add("// Only directly assignable relations: write, delete and contextual tuples.\n");
  buf.add("export type FgaWriteTuple =").add(multilineUnion(writeTuples)).add(";\n\n");

  buf.add(CHECKED_TUPLE);
  buf.add("interface FgaWildcards {\n").add(wildcardProperties(m.types).join("")).add("}\n\n");

  buf.add("export interface ");
  buf.anchors.push({ kind: "model", section: "interface", start: buf.text.length, length: name.length });
  buf.add(`${name} {\n`);
  buf.add(`  schemaVersion: ${quote(SCHEMA_VERSION)};\n`);
  buf.add("  type: FgaType;\n");
  buf.add("  user: FgaUser;\n");
  buf.add("  typeRelation: FgaTypeRelation;\n");
  buf.add("  relationTuple: FgaRelationTuple;\n");
  buf.add("  writeTuple: FgaWriteTuple;\n");
  buf.add("  condition: FgaCondition;\n");
  buf.add("}\n");

  return { text: buf.text, anchors: buf.anchors };
}

export function defaultHeader(modelPath?: string): string {
  return (
    `// Code generated by openfga content mapper${modelPath ? ` from ${modelPath}` : ""}.\n` +
    "// DO NOT EDIT.\n\n"
  );
}

/** One `{ <key>; relation: "a" | "b" }` member per type that has relations. */
function relationMembers(types: Type[], section: string, key: (typeName: string) => Piece): Piece[] {
  const members: Piece[] = [];
  for (const t of types) {
    if (t.relations.length === 0) continue;
    const relations = t.relations.map((rel) =>
      new Piece().name(rel.name, { kind: "relation", type: t.name, relation: rel.name, section }),
    );
    members.push(new Piece("{ ").add(key(t.name)).add("; relation: ").add(union(relations)).add(" }"));
  }
  return members;
}

/**
 * The tuples that can be written. Directly related user types are grouped by
 * condition; unconditioned users share one member (`condition?: never`),
 * each condition gets its own member requiring it.
 */
function writeTupleMembers(types: Type[]): Piece[] {
  const members: Piece[] = [];
  for (const t of types) {
    for (const rel of t.relations) {
      let groups: Map<string, Set<string>>;
      try {
        groups = usersByCondition(rel.allowedUsers);
      } catch (err) {
        throw new Error(`type ${quote(t.name)} relation ${quote(rel.name)}: ${errorMessage(err)}`, { cause: err });
      }
      for (const [cond, users] of groups) {
        const condition =
          cond !== "" ? `condition: Extract<FgaCondition, { name: ${quote(cond)} }>` : "condition?: never";
        members.push(
          new Piece(`{ object: ${objectID(t.name)}; relation: `)
            .name(rel.name, { kind: "relation", type: t.name, relation: rel.name, section: "FgaWriteTuple" })
            .add(`; user: ${[...users].join(" | ")}; ${condition} }`),
        );
      }
    }
  }
  return members;
}

/** The wildcards that each relation allows, such as `"doc#viewer with cond": "user:*"`. */
function wildcardProperties(types: Type[]): string[] {
  return types.flatMap((t) =>
    t.relations.flatMap((rel) =>
      [...usersByCondition(rel.allowedUsers.filter((ref) => ref.wildcard))].map(
        ([cond, users]) => `  ${quote(`${t.name}#${rel.name}${cond && ` with ${cond}`}`)}: ${[...users].join(" | ")};\n`,
      ),
    ),
  );
}

/** Group rendered user refs by condition ("" for none), first-seen order, de-duplicated per group. */
function usersByCondition(refs: UserTypeRef[]): Map<string, Set<string>> {
  const groups = new Map<string, Set<string>>();
  for (const ref of refs) {
    const user = renderUserTypeRef(ref);
    const users = groups.get(ref.condition);
    if (!users) groups.set(ref.condition, new Set([user]));
    else users.add(user);
  }
  return groups;
}

//	user         -> `user:${string}`
//	user:*       -> "user:*"
//	group#member -> `group:${string}#member`
function renderUserTypeRef(ref: UserTypeRef): string {
  if (ref.type === "") throw new Error("empty user type in reference");
  if (ref.wildcard) return quote(ref.type + ":*");
  if (ref.relation !== "") return `\`${ref.type}:\${string}#${ref.relation}\``;
  return objectID(ref.type);
}

/** One `{ name; context? }` member per condition; every parameter optional. */
function conditionMembers(m: Model): Piece[] {
  const members = m.conditions.map((c) => {
    const params = c.parameters.map((p) => `${tsKey(p.name)}?: ${mapConditionType(p.type)}`);
    const context = params.length > 0 ? "{ " + params.join("; ") + " }" : "Record<string, never>";
    return new Piece("{ name: ")
      .name(c.name, { kind: "condition", condition: c.name, section: "FgaCondition" })
      .add(`; context?: ${context} }`);
  });
  const inline = m.types.some((t) => t.relations.some((r) => r.allowedUsers.some((u) => u.condition === "$expression")));
  return inline ? [...members, new Piece(INLINE_EXPRESSION)] : members;
}

// `[user with $expression]` lets each tuple bring its own condition. The model
// doesn't declare it, so its shape is fixed: the CEL expression, optionally the
// types of its parameters, and any parameter values.
const INLINE_EXPRESSION =
  '{ name: "$expression"; context: ' +
  "{ expression: string; parameters?: Record<string, string>; [parameter: string]: unknown } }";

/** Map an IR condition parameter type to a TypeScript type. */
export function mapConditionType(t: string): string {
  if (t === "string" || t === "ipaddress") return "string";
  if (t === "int" || t === "uint" || t === "double") return "number";
  if (t === "bool") return "boolean";
  if (t === "timestamp") return "Date";
  if (t === "duration") return "string"; // Go duration, such as "1h30m"
  if (t === "any") return "unknown";
  if (t.startsWith("list<") && t.endsWith(">")) return mapConditionType(t.slice("list<".length, -1)) + "[]";
  if (t.startsWith("map<string,") && t.endsWith(">"))
    return "Record<string, " + mapConditionType(t.slice("map<string,".length, -1)) + ">";
  return "unknown";
}

const tsIdentifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const tsKey = (name: string) => (tsIdentifier.test(name) ? name : quote(name));
