# openfga-typegen

Types for [OpenFGA](https://openfga.dev) authorization models, straight from the `.fga` file.

- **TypeScript:** [`packages/content-mapper`](packages/content-mapper/README.md)
- **C#:** [`fga-typegen`](cmd/fga-typegen/csharp.md)
- **Go:** [`fga-typegen`](cmd/fga-typegen/go.md)
- **Java:** [`fga-typegen`](cmd/fga-typegen/java.md)
- **Python:** [`fga-typegen`](cmd/fga-typegen/python.md)

## TypeScript

[`packages/content-mapper`](packages/content-mapper/README.md) is a TypeScript content mapper. It lets you import a
`.fga` file as if it were a TypeScript module, with no generated files to commit.

## C#, Go, Java and Python

[`cmd/fga-typegen`](cmd/fga-typegen/README.md) generates a file with types from a `.fga` file. They build requests for the
official SDK, so that the compiler or type checker finds a wrong relation or user type.
