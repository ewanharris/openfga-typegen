import { errors, transformer, validator } from "@openfga/syntax-transformer";
import { findCycles, findMissingEntryPoints } from "./entry-points.ts";
import type { ModelJSON } from "./ir.ts";
import { findTypeWithRelations, locateDefinitions } from "./locate.ts";
import type { Definitions, Span } from "./locate.ts";

/**
 * validateDSL, but with our own check that every relation has an entry point.
 * The one in @openfga/syntax-transformer 0.2.3 follows every path through the
 * model, which takes seconds on some small models, and it crashes on
 * `viewer from parent` if the parent has a condition.
 * @throws DSLSyntaxError or ModelValidationError
 */
export function validate(content: string): void {
  rejectBuiltInTypeNames(content);
  const model = transformer.transformDSLToJSONObject(content);
  const found = validateWithoutEntryPoints(model, content);
  const defs = locateDefinitions(content);
  found.unshift(...undefinedBuiltIns(model, defs).map(({ at, msg }) => errorAt(content, at, msg)));
  // Like the transformer, look for entry points only if nothing else is wrong
  // with the types.
  if (onlyUnusedConditions(found)) {
    const at = (r: { type: string; relation: string }) => defs.relations.get(`${r.type}#${r.relation}`) ?? { start: 0, length: 0 };
    found.unshift(...impossibleRelations(model).map((r) => errorAt(content, at(r), r.msg)));
  }
  if (found.length > 0) throw new errors.ModelValidationError(found);
}

/** Whether nothing is wrong with the types, so that their entry points can be checked. */
export const onlyUnusedConditions = (found: errors.ModelValidationSingleError[]) =>
  found.every((e) => e.metadata?.errorType === errors.ValidationError.ConditionNotUsed);

// No model can define this type, because a name can't have a $ in the DSL.
const DUPLICATE_TYPE = "$duplicate";

/**
 * validateJSON skips its entry point check once it has found another error. So
 * add a type twice, which it reports right before that check, and then remove
 * that error. The errors have positions only if there is a `content`.
 */
export function validateWithoutEntryPoints(model: ModelJSON, content?: string): errors.ModelValidationSingleError[] {
  const types = [...(model.type_definitions ?? []), { type: DUPLICATE_TYPE }, { type: DUPLICATE_TYPE }];
  try {
    validator.validateJSON({ id: "", ...model, type_definitions: types }, {}, content);
  } catch (err) {
    if (!(err instanceof errors.ModelValidationError)) throw err;
    return err.errors.filter((e) => e.metadata?.symbol !== DUPLICATE_TYPE);
  }
  return [];
}

function errorAt(content: string, at: Span, msg: string): errors.ModelValidationSingleError {
  const before = content.slice(0, at.start).split("\n");
  const line = before.length - 1;
  const column = before[line]!.length;
  return new errors.ModelValidationSingleError({
    line: { start: line, end: line },
    column: { start: column, end: column + at.length },
    msg,
  });
}

/** Relations that nobody can have, or if there are none, relations that are defined in terms of themselves. */
export function impossibleRelations(model: ModelJSON): { type: string; relation: string; msg: string }[] {
  const types = model.type_definitions ?? [];
  const missing = findMissingEntryPoints(types).map(({ type, relation, loop }) => ({
    type,
    relation,
    msg: `\`${relation}\` is an impossible relation for \`${type}\` (${loop ? "potential loop" : "no entrypoint"}).`,
  }));
  if (missing.length > 0) return missing;
  return findCycles(types).map(({ type, relation }) => ({
    type,
    relation,
    msg: `the relation \`${relation}\` can't be defined in terms of itself.`,
  }));
}

const BUILT_IN_NAMES = Object.getOwnPropertyNames(Object.prototype);

/**
 * The transformer keeps types in plain objects, so a type named after something
 * that every object has, such as `constructor`, gets the built-in value instead.
 * It then writes the type's relations to that value, for example to Object or
 * Object.prototype, which can break every model that this process reads later.
 * So stop before it sees the name.
 */
export function rejectBuiltInTypeNames(content: string): void {
  const names = BUILT_IN_NAMES.filter((name) => content.includes(name));
  if (names.length === 0) return;
  const token = findTypeWithRelations(content, names);
  if (!token) return;
  const line = token.line - 1; // ANTLR lines are one-based
  throw new errors.ModelValidationError([
    new errors.ModelValidationSingleError({
      line: { start: line, end: line },
      column: { start: token.column, end: token.column + token.text.length },
      msg: `a type with relations can't be named \`${token.text}\`, because JavaScript objects already use that name.`,
    }),
  ]);
}

/**
 * The transformer also looks up references in plain objects, so it finds
 * something for names such as `constructor` even if the model doesn't define
 * them. Finds those references. Only a type can really have such a name: the
 * transformer rejects relations and conditions that do.
 */
export function undefinedBuiltIns(model: ModelJSON, { refs, conditionRefs }: Definitions): { at: Span; msg: string }[] {
  const types = new Set(model.type_definitions?.map(({ type }) => type));
  const found = refs.flatMap((ref) => {
    const { kind, type, at } = ref;
    if (kind === "type") {
      return BUILT_IN_NAMES.includes(type) && !types.has(type) ? [{ at, msg: `\`${type}\` is not a valid type.` }] : [];
    }
    if (!BUILT_IN_NAMES.includes(ref.relation)) return [];
    const on = kind === "ttu" ? `any type of \`${ref.tupleset}\`` : `\`${type}\``;
    return [{ at, msg: `\`${ref.relation}\` is not a valid relation for ${on}.` }];
  });
  const conditions = conditionRefs.filter(({ condition }) => BUILT_IN_NAMES.includes(condition));
  return [
    ...found,
    ...conditions.map(({ condition, at }) => ({ at, msg: `\`${condition}\` is not a defined condition in the model.` })),
  ];
}
