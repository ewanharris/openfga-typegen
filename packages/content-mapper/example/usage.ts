import type { FgaModel } from "./model.fga";

// --- writeTuple: only directly assignable relations ------------------------
type WriteTuple = FgaModel["writeTuple"];

export const ok1: WriteTuple = { object: "document:readme", relation: "viewer", user: "user:anne" };
export const ok2: WriteTuple = { object: "document:readme", relation: "viewer", user: "user:*" };
export const ok3: WriteTuple = { object: "document:readme", relation: "editor", user: "group:eng#member" };
export const ok4: WriteTuple = { object: "folder:root", relation: "owner", user: "user:bob" };

// conditioned tuple: condition is required and its context is typed
export const ok5: WriteTuple = {
  object: "document:readme",
  relation: "viewer",
  user: "user:anne",
  condition: { name: "non_expired", context: { expires_at: new Date(), tags: ["a"], attrs: { x: 1 } } },
};

// @ts-expect-error wrong relation: "can_view" is computed, not directly assignable
export const bad1: WriteTuple = { object: "document:readme", relation: "can_view", user: "user:anne" };

// @ts-expect-error wrong relation: folders have no "editor"
export const bad2: WriteTuple = { object: "folder:root", relation: "editor", user: "user:anne" };

// @ts-expect-error wrong user type: folder#owner only accepts user, not group usersets
export const bad3: WriteTuple = { object: "folder:root", relation: "owner", user: "group:eng#member" };

// @ts-expect-error wrong user type: document#parent only accepts folder
export const bad4: WriteTuple = { object: "document:readme", relation: "parent", user: "user:anne" };

// NOTE: a wildcard where none is allowed is NOT caught: "user:*" is assignable to
// `user:${string}`. This is a known limit.
export const wildcardGap: WriteTuple = { object: "document:readme", relation: "editor", user: "user:*" };

// @ts-expect-error missing required condition: temp_viewer only accepts `user with non_expired`
export const bad5: WriteTuple = { object: "document:readme", relation: "temp_viewer", user: "user:anne" };
export const ok6: WriteTuple = { object: "document:readme", relation: "temp_viewer", user: "user:anne", condition: { name: "non_expired" } };

// @ts-expect-error condition not allowed: group#member on editor has no conditioned variant
export const bad5b: WriteTuple = { object: "document:readme", relation: "editor", user: "group:eng#member", condition: { name: "non_expired" } };

// @ts-expect-error wrong condition context type: expires_at is a timestamp, not a number
export const bad6: WriteTuple = { object: "document:readme", relation: "viewer", user: "user:anne", condition: { name: "non_expired", context: { expires_at: 1767225600 } } };

// --- typeRelation: every relation, used by check/listObjects/listUsers --------
type TypeRelation = FgaModel["typeRelation"];
export const tr1: TypeRelation = { type: "document", relation: "can_view" };
export const tr2: TypeRelation = { type: "folder", relation: "viewer" };
// @ts-expect-error folder has no can_view relation
export const tr3: TypeRelation = { type: "folder", relation: "can_view" };
// @ts-expect-error user has no relations at all
export const tr4: TypeRelation = { type: "user", relation: "member" };

// --- relationTuple -----------------------------------------------------------
type RelationTuple = FgaModel["relationTuple"];
export const rt1: RelationTuple = { object: "group:eng", relation: "member" };
// @ts-expect-error object id must be prefixed with a known type
export const rt2: RelationTuple = { object: "team:eng", relation: "member" };

// --- conditions / misc -------------------------------------------------------
type Condition = FgaModel["condition"];
export const c1: Condition = { name: "non_expired", context: { current_time: new Date() } };
// @ts-expect-error unknown condition
export const c2: Condition = { name: "is_weekday" };

export const types: FgaModel["type"][] = ["user", "group", "folder", "document"];
// @ts-expect-error unknown type
export const badType: FgaModel["type"] = "team";
export const user: FgaModel["user"] = "group:eng";
export const version: FgaModel["schemaVersion"] = "1";

// FgaModel can be used as a type parameter, for example by a wrapper around a client.
interface FgaModelSchema {
  schemaVersion: "1";
  type: string;
  user: string;
  typeRelation: { type: string; relation: string };
  relationTuple: { object: string; relation: string };
  writeTuple: { object: string; relation: string; user: string; condition?: { name: string; context?: object } };
  condition: { name: string; context?: object };
}
declare function check<M extends FgaModelSchema>(req: M["relationTuple"] & { user: M["user"] }): Promise<boolean>;
export const allowed = check<FgaModel>({ object: "document:readme", relation: "can_view", user: "user:anne" });
// @ts-expect-error relation does not exist on document
export const notAllowed = check<FgaModel>({ object: "document:readme", relation: "member", user: "user:anne" });
