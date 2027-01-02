# fga-typegen

Generate types from an [OpenFGA](https://openfga.dev) authorization model, and use them to build requests for the
official SDK of your language. The compiler or type checker then finds wrong relations and user types:

```go
doc := fga.Document("readme")

doc.Viewer().Tuple(fga.Group("eng").Member())
doc.Viewer().Tuple(fga.Folder("plans")) // doesn't compile, because folders can't be viewers
```

- [C#](csharp.md)
- [Go](go.md)
- [Java](java.md)
- [Python](python.md)

For TypeScript, use the [content mapper](../../packages/content-mapper/README.md).

## Usage

With Go 1.25 or later:

```sh
go run github.com/ewanharris/openfga-typegen/cmd/fga-typegen@latest --lang python -o fga.py model.fga
```

| Flag | Default | |
| --- | --- | --- |
| `--lang` | | `csharp`, `go`, `java` or `python` |
| `-o`, `--output` | Standard output | File to write |
| `--package` | `fga` for `go` | Name of the generated package, or namespace for `csharp`. Not for `python` |
| `--check` | | Write nothing, and fail if the file given with `-o` is not up to date |

Commit the generated file. To check in CI that it matches the model, run the same command with `--check`.

## Limits

- Models have to be in a single `.fga` file. Modular models (`fga.mod`) and JSON models aren't supported.
- The SDK still accepts requests that you write by hand with plain strings, and doesn't check them.
- The expressions of conditions aren't checked. OpenFGA does this when you write the model.
