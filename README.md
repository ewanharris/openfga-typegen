# openfga-typegen

Types for [OpenFGA](https://openfga.dev) authorization models, straight from the `.fga` file.

- **TypeScript:** [`packages/content-mapper`](packages/content-mapper/README.md)
- **Go:** [`cmd/fga-typegen`](cmd/fga-typegen/README.md)

## TypeScript

[`packages/content-mapper`](packages/content-mapper/README.md) is a TypeScript content mapper. It lets you import a
`.fga` file as if it were a TypeScript module, with no generated files to commit.

## Go

[`cmd/fga-typegen`](cmd/fga-typegen/README.md) generates a Go package from a `.fga` file. Its types build requests for
the official SDK, so a wrong relation or user type doesn't compile.
