import { errors, transformer, validator } from "@openfga/syntax-transformer";
import { findMissingEntryPoints } from "./entry-points.ts";
import type { MissingEntryPoint } from "./entry-points.ts";
import type { ModelJSON } from "./ir.ts";
import { findTypeWithRelations, locateDefinitions } from "./locate.ts";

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
  // Like the transformer, look for entry points only if nothing else is wrong
  // with the types.
  if (onlyUnusedConditions(found)) {
    found.unshift(...entryPointErrors(model, content));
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

function entryPointErrors(model: ModelJSON, content: string): errors.ModelValidationSingleError[] {
  const missing = findMissingEntryPoints(model.type_definitions ?? []);
  if (missing.length === 0) return [];
  const { relations } = locateDefinitions(content);
  return missing.map((m) => {
    const { type, relation } = m;
    const at = relations.get(`${type}#${relation}`) ?? { start: 0, length: 0 };
    const before = content.slice(0, at.start).split("\n");
    const line = before.length - 1;
    const column = before[line]!.length;
    return new errors.ModelValidationSingleError({
      line: { start: line, end: line },
      column: { start: column, end: column + at.length },
      msg: entryPointMessage(m),
    });
  });
}

export const entryPointMessage = ({ type, relation, loop }: MissingEntryPoint) =>
  `\`${relation}\` is an impossible relation for \`${type}\` (${loop ? "potential loop" : "no entrypoint"}).`;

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
