# @awam/openfga-content-mapper

Import an [OpenFGA](https://openfga.dev) authorization model in TypeScript and get types for it:

```ts
import type { FgaModel } from "./model.fga";

const tuple: FgaModel["writeTuple"] = {
  object: "document:readme",
  relation: "viewer", // an error if documents have no relation "viewer" that users can be assigned to
  user: "user:anne",
};
```

This is a [TypeScript content mapper](https://www.typescriptlang.org/docs/handbook/content-mappers/introduction.html).
`tsc` and your editor read `model.fga` directly, so there is no generate step and no generated file to commit.
Errors in the model are reported in the `.fga` file.

## Setup

You need TypeScript 7.1 or later, and Node 20.19 or later.

```sh
npm install --save-dev typescript@latest @awam/openfga-content-mapper
```

Add the mapper to `tsconfig.json`, at the top level rather than inside `compilerOptions`:

```jsonc
{
  "compilerOptions": { "module": "nodenext", "strict": true },
  "contentMappers": [{ "package": "@awam/openfga-content-mapper" }]
}
```

Content mappers run code from a package, so `tsc` needs a flag to allow them:

```sh
npx tsc --runExternalCode
```

VS Code runs them in trusted workspaces, once you allow it.

## Types

`model.fga` exports `FgaModel`, with these members:

| Member | What it covers |
| --- | --- |
| `type` | Type names, such as `"document"` |
| `user` | Any object, such as `"user:anne"` |
| `writeTuple` | Tuples you can write or delete: only relations with direct assignment, their allowed users and conditions |
| `relationTuple` | An object with any of its relations, including computed ones |
| `typeRelation` | A type with any of its relations |
| `condition` | Condition names, with their parameters |
| `wildcards` | Which relations allow wildcards such as `"user:*"`. The [typed client](#typed-client) uses this |
| `schemaVersion` | The version of this set of types, currently `"1"` |

The first six are also exported by themselves: `FgaType`, `FgaUser`, `FgaWriteTuple`, `FgaRelationTuple`,
`FgaTypeRelation` and `FgaCondition`.

JavaScript rounds whole numbers above 2^53. If an `int` or `uint` parameter of a condition can be that large, pass it as a
decimal string, such as `` `${id}` `` for a `bigint`, both in tuples and in the `context` of a check. OpenFGA reads it
exactly.

## Modular models

For a [modular model](https://openfga.dev/docs/modeling/modular-models), import its `fga.mod` instead of an `.fga` file:

```ts
import type { FgaModel } from "./model/fga.mod";
```

It exports the same types as an `.fga` file, for all modules together. Each error is reported in the module that causes it.
In the editor, save a module to update the types in other files.

The mapper finds every `fga.mod` in the folder of `tsconfig.json`, except in `node_modules` and hidden folders. After you
create one, restart `tsc --watch` or the TypeScript server of your editor. If yours is somewhere else, such as in another
package of a monorepo, list all the ones you import. Paths are relative to `tsconfig.json`:

```jsonc
"contentMappers": [
  { "package": "@awam/openfga-content-mapper", "options": { "modularModels": ["../authz/fga.mod"] } }
]
```

## Typed client

`TypedClient` gives the `OpenFgaClient` of [`@openfga/sdk`](https://www.npmjs.com/package/@openfga/sdk) the types of
your model. You need version 0.9.2 or later of the SDK, and the types of Node that it uses:

```sh
npm install @openfga/sdk
npm install --save-dev @types/node
```

Add `"types": ["node"]` to the `compilerOptions`. The top-level `await` in this example also needs `"type": "module"` in
`package.json`:

```ts
import { OpenFgaClient } from "@openfga/sdk";
import type { TypedClient } from "@awam/openfga-content-mapper/client";
import type { FgaModel } from "./model.fga";

const fga = new OpenFgaClient({
  apiUrl: "http://localhost:8080",
  storeId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", // your store
}) as TypedClient<FgaModel>;

await fga.writeTuples([{ object: "document:readme", relation: "viewer", user: "user:anne" }]);

// @ts-expect-error folders have no "editor"
await fga.check({ object: "folder:plans", relation: "editor", user: "user:anne" });

const { objects } = await fga.listObjects({ type: "document", relation: "viewer", user: "user:anne" });
// objects is `document:${string}`[]
```

These are only types, so nothing changes at runtime. Methods that don't depend on the model, such as `listStores`, stay
the same. `read` and `readChanges` still return plain strings, because a store can have tuples from an older model. To
delete a tuple that the current model doesn't allow, use the `OpenFgaClient` without these types.

`write` and `writeTuples` also reject wildcards such as `"user:*"` if the relation doesn't allow them, as long as
TypeScript can see the wildcard in the type. It can't in `` isPublic ? "user:*" : `user:${id}` ``, which has the type
`` `user:${string}` ``.

The `context` of a check takes the parameters of every condition in the model. If the model uses `$expression`, it takes
anything, because the parameters aren't in the model. OpenFGA only reads values for an `$expression` from the check, not
from the tuple.

## Relation constants

Turn on `constants` to get an object with every relation name:

```jsonc
"contentMappers": [{ "package": "@awam/openfga-content-mapper", "options": { "constants": true } }]
```

```ts
import { rel } from "./model.fga";

rel.document.viewer; // "viewer"
```

In the editor, go to definition, find references and rename then work between your TypeScript and the `.fga` file.
Hover shows the relation's definition.

`rel` is a runtime value, and `tsc` doesn't emit JavaScript for `.fga` and `fga.mod` files, so something else has to
load them:

| Runtime | Setup |
| --- | --- |
| esbuild | `import openfga from "@awam/openfga-content-mapper/esbuild"` and add `plugins: [openfga()]` |
| Vite or Rollup | `import openfga from "@awam/openfga-content-mapper/vite"` and add `plugins: [openfga()]` |
| Node | `node --import @awam/openfga-content-mapper/register app.js`, with the `.fga` or `fga.mod` file, and any modules, where the import points. `require` needs Node 22.15 or later |

Without `constants`, use `import type`, because there is nothing to import at runtime.

If `tsc` emits your JavaScript, you can write the module yourself instead of using a loader. Set
`"outputExtensions": { ".fga": ".js" }` on the mapper's entry in `tsconfig.json`, turn on
`rewriteRelativeImportExtensions`, and write the result of `transformToJS(source)` from `@awam/openfga-content-mapper` to
`model.js` in the output folder. For a modular model, add `".mod": ".js"`, and write the result of
`transformModFileToJS("model/fga.mod")` to `fga.js`.

## Options

| Option | Default | |
| --- | --- | --- |
| `constants` | `false` | Export `rel` and the `FgaRelations` type |
| `modularModels` | | Paths of the [`fga.mod` files](#modular-models) that you import, instead of searching for them |
| `mappings` | `true` | Link names in TypeScript to their definitions in the `.fga` file |

## Errors

| Code | Meaning |
| --- | --- |
| `openfga1001` | Syntax error in the model |
| `openfga1002` | Invalid model, such as an unknown type or an unused condition |
| `openfga1003` | No types could be generated from the model |
| `TS18068` | `tsc` was run without `--runExternalCode` |
| `TS5023` | `contentMappers` is inside `compilerOptions`, or TypeScript is older than 7.1 |

While a model has errors, everything it exports is `any`, so you only see the errors in the model itself.

## Limits

- If a module is in several `fga.mod` files, its names only link to one of them. Use `modularModels` to choose which.
- `"user:*"` is accepted wherever `"user:anne"` is, even if the relation doesn't allow wildcards. Only the `write` and
  `writeTuples` methods of the [typed client](#typed-client) check this.
- Conditions, and types without relations, can't be renamed from the editor.
- Renaming a relation doesn't warn you if the new name changes who has access. For example, with `viewer from parent`,
  if you rename a relation of a parent type to `viewer`, it starts to give access too.
- Rename misses `FgaRelations["document"]["viewer"]` in a file that doesn't use `viewer` in any other way. `tsc` then
  reports an error there.
- Names that every JavaScript object has, such as `constructor`, can't be used for relations or
  conditions, or for types that have relations.
- Plain strings such as `"viewer"` are type-checked, but don't link to the `.fga` file. In tuples that you write or
  delete, go to definition works on the word `relation` in `relation: "viewer"` instead. If several types have that
  relation, it can offer all of them. This doesn't work with [modular models](#modular-models). Use the constants for
  links everywhere.
