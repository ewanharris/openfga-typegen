// The client of @openfga/sdk with the types of one model. Types only: at
// runtime this is the SDK's own client.

import type { OpenFgaClient } from "@openfga/sdk";

/** What the client needs from the `FgaModel` of an `.fga` file. */
export interface ModelTypes {
  type: string;
  user: string;
  typeRelation: { type: string; relation: string };
  relationTuple: { object: string; relation: string };
  writeTuple: Tuple;
  condition: { name: string; context?: object };
  wildcards: object;
}

type Tuple = { object: string; relation: string; user: string; condition?: { name: string; context?: object } };

/**
 * `OpenFgaClient`, limited to the types, relations and conditions of a model:
 *
 *     const fga = new OpenFgaClient({ apiUrl, storeId }) as TypedClient<FgaModel>;
 */
export type TypedClient<M extends ModelTypes> =
  // While the model has errors, FgaModel is `any`. So the client is too.
  0 extends 1 & M ? any : Omit<OpenFgaClient, keyof TypedMethods<M>> & TypedMethods<M>;

type Method = keyof OpenFgaClient;
type Options<K extends Method> = OpenFgaClient[K] extends (body: any, options?: infer O) => unknown ? O : never;
type Result<K extends Method> = OpenFgaClient[K] extends (...args: any) => infer R ? R : never;
/** The result of a method, with some of its properties replaced. */
type ResultWith<K extends Method, Properties> = Promise<Omit<Awaited<Result<K>>, keyof Properties> & Properties>;

interface TypedMethods<M extends ModelTypes> {
  /** Write and delete tuples in one transaction. */
  write<const T extends M["writeTuple"]>(
    body: { writes?: CheckedTuple<M, T>[]; deletes?: DeleteTuple<M>[] },
    options?: Options<"write">,
  ): Result<"write">;
  /** Write tuples. */
  writeTuples<const T extends M["writeTuple"]>(
    tuples: CheckedTuple<M, T>[],
    options?: Options<"writeTuples">,
  ): Result<"writeTuples">;
  /** Delete tuples. */
  deleteTuples(tuples: DeleteTuple<M>[], options?: Options<"deleteTuples">): Result<"deleteTuples">;

  /** Read the stored tuples that match. This doesn't evaluate the model. */
  read<const O extends M["relationTuple"]["object"] = never>(
    body?: { user?: M["user"]; object?: O; relation?: [O] extends [never] ? M["relationTuple"]["relation"] : RelationOf<M, O> },
    options?: Options<"read">,
  ): Result<"read">;
  /** Read the history of written and deleted tuples. */
  readChanges(body?: { type: M["type"]; startTime?: string }, options?: Options<"readChanges">): Result<"readChanges">;

  /** Check if a user has a relation with an object. */
  check(body: CheckRequest<M>, options?: Options<"check">): Result<"check">;
  /** Run several checks through the batch check endpoint. */
  batchCheck(body: { checks: BatchCheckItem<M>[] }, options?: Options<"batchCheck">): Result<"batchCheck">;
  /** Run several checks as separate requests. */
  clientBatchCheck(body: CheckRequest<M>[], options?: Options<"clientBatchCheck">): Result<"clientBatchCheck">;
  /** Show how a relation of an object is made up. */
  expand(body: M["relationTuple"] & ContextualTuples<M>, options?: Options<"expand">): Result<"expand">;

  /** List the objects of a type that a user has a relation with. */
  listObjects<const T extends M["typeRelation"]["type"]>(
    body: ListObjectsRequest<M, T>,
    options?: Options<"listObjects">,
  ): ResultWith<"listObjects", { objects: `${T}:${string}`[] }>;
  /** Like listObjects, but returns the objects as they are found. */
  streamedListObjects<const T extends M["typeRelation"]["type"]>(
    body: ListObjectsRequest<M, T>,
    options?: Options<"streamedListObjects">,
  ): AsyncGenerator<{ object: `${T}:${string}` }>;
  /** Of the given relations, list the ones that a user has with an object. */
  listRelations<const O extends M["relationTuple"]["object"], const R extends RelationOf<M, O>>(
    body: { user: M["user"]; object: O; relations: R[] } & Context<M>,
    options?: Options<"listRelations">,
  ): ResultWith<"listRelations", { relations: R[] }>;
  /** List the users that have a relation with an object. */
  listUsers<const T extends M["typeRelation"]["type"]>(
    body: ListUsersRequest<M, T>,
    options?: Options<"listUsers">,
  ): Result<"listUsers">;

  /** Replace the assertions of an authorization model. */
  writeAssertions(
    assertions: (UserRelation<M> & { expectation: boolean })[],
    options?: Options<"writeAssertions">,
  ): Result<"writeAssertions">;
}

// ---------------------------------------------------------------------------
// Requests

type ContextualTuples<M extends ModelTypes> = { contextualTuples?: M["writeTuple"][] };
type Context<M extends ModelTypes> = ContextualTuples<M> & { context?: ConditionContext<M["condition"]> };

/**
 * Parameters for any of the conditions, because a check can evaluate several.
 * An `$expression` isn't in the model, so it can need any parameter.
 */
type ConditionContext<Condition extends { name: string; context?: object }> =
  [Condition] extends [never] ? object
  : "$expression" extends Condition["name"] ? object
  : { [Name in ParameterName<ConditionParameters<Condition>>]?: ParameterType<ConditionParameters<Condition>, Name> };
type ConditionParameters<Condition> = Condition extends { context?: infer Context } ? NonNullable<Context> : never;
type ParameterName<Context> = Context extends unknown ? keyof Context : never;
type ParameterType<Context, Name> = Context extends unknown ? (Name extends keyof Context ? Context[Name] : never) : never;

type UserRelation<M extends ModelTypes> = M["relationTuple"] & { user: M["user"] };
type CheckRequest<M extends ModelTypes> = UserRelation<M> & Context<M>;
type BatchCheckItem<M extends ModelTypes> = UserRelation<M> & {
  correlationId?: string;
  contextualTuples?: { tuple_keys: M["writeTuple"][] };
  context?: ConditionContext<M["condition"]>;
};

type DeleteTuple<M extends ModelTypes> = WithoutCondition<M["writeTuple"]>;
type WithoutCondition<T extends Tuple> = T extends unknown ? Pick<T, "object" | "relation" | "user"> : never;

type ListObjectsRequest<M extends ModelTypes, T> = {
  type: T;
  relation: RelationOfType<M, T>;
  user: M["user"];
} & Context<M>;

type RelationOfType<M extends ModelTypes, T> = CommonRelation<
  T extends unknown ? [Extract<M["typeRelation"], { type: T }>["relation"]] : never
>;
type RelationOf<M extends ModelTypes, Obj> = CommonRelation<Obj extends unknown ? [RelationOfTuple<M["relationTuple"], Obj>] : never>;
type RelationOfTuple<T extends { object: string; relation: string }, Obj> = T extends unknown
  ? Obj extends T["object"]
    ? T["relation"]
    : never
  : never;
/** The relations that are in every member of a union such as `["owner" | "viewer"] | ["viewer"]`. */
type CommonRelation<R> = (R extends [infer Relation] ? (relation: Relation) => void : never) extends (relation: infer Common) => void
  ? Common & string
  : never;

type ListUsersRequest<M extends ModelTypes, T> = {
  object: { type: T; id: string };
  relation: RelationOfType<M, T>;
  user_filters: ({ type: M["type"]; relation?: undefined } | M["typeRelation"])[];
} & Context<M>;

// ---------------------------------------------------------------------------
// Wildcards. `user:${string}` also matches "user:*", and a type can't exclude
// one string. Only a type parameter, which gets the exact string, shows it.

/**
 * The type for an array element, where T is the union of all elements. If T has
 * a wildcard that isn't allowed, only the tuples without one are accepted.
 */
type CheckedTuple<M extends ModelTypes, T> =
  [T] extends [never] ? T // also lets TypeScript infer T from the argument
  : [DisallowedWildcard<M, T>] extends [never] ? M["writeTuple"]
  : WithAllowedUser<M, T> | (M["writeTuple"] & { "This relation doesn't allow wildcards": never });
type WithAllowedUser<M extends ModelTypes, T> = T extends unknown ? ([DisallowedWildcard<M, T>] extends [never] ? T : never) : never;

type DisallowedWildcard<M extends ModelTypes, T> = T extends { user: infer User }
  ? ExceptAllowed<M["wildcards"], TupleKey<T>, Extract<User, `${string}:*`>>
  : never;
// Goes through the keys one by one, because each of them has to allow the wildcard.
type ExceptAllowed<Allowed, Key, Wildcard> = Key extends unknown
  ? Exclude<Wildcard, Key extends keyof Allowed ? Allowed[Key] : never>
  : never;

/** A key of `FgaModel["wildcards"]`, such as `"doc#viewer with cond"`. */
type TupleKey<T> = T extends { object: `${infer Type}:${string}`; relation: infer Relation extends string }
  ? `${Type}#${Relation}${ConditionSuffix<ConditionOf<T>>}`
  : never;
type ConditionOf<T> =
  T extends { condition: infer Condition } ? Condition
  : T extends { condition?: infer Condition } ? Condition | undefined
  : undefined;
// Without strictNullChecks, a missing condition is `never`, and `undefined` matches `{ name: string }`.
type ConditionSuffix<Condition> =
  [Condition] extends [never] ? ""
  : Condition extends { name: infer Name extends string } ? (string extends Name ? "" : ` with ${Name}`)
  : "";
