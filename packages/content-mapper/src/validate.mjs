import { transformer, validator, errors } from "@openfga/syntax-transformer";

/**
 * validateDSL, with a workaround for a crash in @openfga/syntax-transformer
 * 0.2.3. Its last check, that every relation has an entry point, looks up the
 * parents of `viewer from parent` by type name, but uses "folder with ok" as
 * the name when the parent has a condition, and throws a TypeError.
 *
 * Conditions make no difference to that check, and all the earlier ones have
 * passed when it runs. So validate again without them.
 * @param {string} content
 * @throws {errors.DSLSyntaxError | errors.ModelValidationError}
 */
export function validate(content) {
  try {
    validator.validateDSL(content);
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    const model = withoutConditions(transformer.transformDSLToJSONObject(content));
    if (!model) throw err;
    validator.validateJSON(model, {}, content);
  }
}

/**
 * Remove the conditions from every type restriction. Only the conditions that
 * nothing uses stay defined, so they are still reported as unused.
 * @returns the changed model, or undefined if it uses no conditions
 */
function withoutConditions(model) {
  const used = new Set();
  for (const type of model.type_definitions ?? []) {
    for (const relation of Object.values(type.metadata?.relations ?? {})) {
      const seen = new Set();
      relation.directly_related_user_types = (relation.directly_related_user_types ?? []).filter((ref) => {
        if (ref.condition) used.add(ref.condition);
        delete ref.condition;
        // [folder, folder with ok] would now be reported as a duplicate
        const key = JSON.stringify([ref.type, ref.relation, Boolean(ref.wildcard)]);
        return !seen.has(key) && seen.add(key);
      });
    }
  }
  if (used.size === 0) return undefined;
  model.conditions = Object.fromEntries(Object.entries(model.conditions ?? {}).filter(([name]) => !used.has(name)));
  return model;
}
