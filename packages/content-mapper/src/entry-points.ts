// Checks that every relation has an entry point, meaning that some tuple can
// give a user that relation. `define viewer: viewer from parent` has none. Also
// finds relations that are defined in terms of themselves.

import type { TypeDefinition, Userset } from "@openfga/sdk";

export interface MissingEntryPoint {
  type: string;
  relation: string;
  /** Whether relations of the same type refer to each other in a circle. */
  loop: boolean;
}

interface Relation {
  type: TypeDefinition;
  name: string;
  rewrite: Userset;
}

/**
 * The relations without an entry point, in model order. Expects a model that
 * defines every type and relation it refers to.
 */
export function findMissingEntryPoints(types: TypeDefinition[]): MissingEntryPoint[] {
  const relations = types.flatMap((type) =>
    Object.entries(type.relations ?? {}).map(([name, rewrite]): Relation => ({ type, name, rewrite })),
  );
  const reachable = settle(relations, (r, known) => hasEntryPoint(r, r.rewrite, known));
  const missing = relations.filter((r) => !reachable.has(key(r.type.type, r.name)));
  const withoutLoop = settle(missing, (r, known) => endsWithoutLoop(r, r.rewrite, reachable, known));
  return missing.map(({ type, name }) => ({
    type: type.type,
    relation: name,
    loop: !withoutLoop.has(key(type.type, name)),
  }));
}

/**
 * The relations that are defined in terms of themselves, such as
 * `define a: [user] or a`. OpenFGA rejects them even if they have an entry
 * point, but the transformer doesn't. Going through tuples is fine, as in
 * `viewer from parent` or `[group#member]`.
 */
export function findCycles(types: TypeDefinition[]): { type: string; relation: string }[] {
  return types.flatMap(({ type, relations = {} }) => {
    const targets = new Map(Object.entries(relations).map(([name, rewrite]) => [name, computedRelations(rewrite)]));
    const inCycle = (relation: string) => {
      const reached = new Set(targets.get(relation));
      // A Set also goes through the items that are added on the way.
      for (const name of reached) for (const next of targets.get(name) ?? []) reached.add(next);
      return reached.has(relation);
    };
    return [...targets.keys()].filter(inCycle).map((relation) => ({ type, relation }));
  });
}

/** The relations of the same type that a relation refers to directly. */
function computedRelations(rewrite: Userset): string[] {
  const { computedUserset, union } = rewrite;
  if (computedUserset?.relation) return [computedUserset.relation];
  return (union?.child ?? requiredParts(rewrite)).flatMap(computedRelations);
}

const key = (type: string, relation: string | undefined) => `${type}#${relation}`;

/** Collect the relations that pass `test`, which can depend on those collected so far, until no more do. */
function settle(relations: Relation[], test: (r: Relation, known: Set<string>) => boolean): Set<string> {
  const known = new Set<string>();
  let rest = relations;
  for (;;) {
    const next = rest.filter((r) => {
      if (!test(r, known)) return true;
      known.add(key(r.type.type, r.name));
      return false;
    });
    if (next.length === rest.length) return known;
    rest = next;
  }
}

const allowedTypes = (type: TypeDefinition, relation: string | undefined) =>
  type.metadata?.relations?.[relation ?? ""]?.directly_related_user_types ?? [];

/** The parts of `a and b` or `a but not b`. All of them need an entry point. */
const requiredParts = ({ intersection, difference }: Userset): Userset[] =>
  difference ? [difference.base, difference.subtract] : (intersection?.child ?? []);

function hasEntryPoint(r: Relation, rewrite: Userset, known: Set<string>): boolean {
  const { computedUserset, tupleToUserset, union } = rewrite;
  if (rewrite.this) {
    return allowedTypes(r.type, r.name).some((ref) => !ref.relation || known.has(key(ref.type, ref.relation)));
  }
  if (computedUserset) return known.has(key(r.type.type, computedUserset.relation));
  if (tupleToUserset) {
    const { tupleset, computedUserset } = tupleToUserset;
    return allowedTypes(r.type, tupleset.relation).some((ref) => known.has(key(ref.type, computedUserset.relation)));
  }
  if (union) return union.child.some((child) => hasEntryPoint(r, child, known));
  return requiredParts(rewrite).every((part) => hasEntryPoint(r, part, known));
}

/** Whether following the relations of the same type that `rewrite` waits for comes to an end. */
function endsWithoutLoop(r: Relation, rewrite: Userset, reachable: Set<string>, known: Set<string>): boolean {
  const { computedUserset, union } = rewrite;
  if (computedUserset) return known.has(key(r.type.type, computedUserset.relation));
  if (union) return union.child.every((child) => endsWithoutLoop(r, child, reachable, known));
  const blocking = requiredParts(rewrite).find((part) => !hasEntryPoint(r, part, reachable));
  return !blocking || endsWithoutLoop(r, blocking, reachable, known);
}
