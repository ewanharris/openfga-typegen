package java_test

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/ewanharris/openfga-typegen/internal/ir"
	"github.com/ewanharris/openfga-typegen/internal/java"
	"github.com/ewanharris/openfga-typegen/internal/model"
)

func generate(t *testing.T, src string, opts java.Options) (string, error) {
	t.Helper()

	m, err := model.Parse(src)
	require.NoError(t, err)

	lowered, err := ir.From(m)
	require.NoError(t, err)

	out, err := java.Generate(lowered, opts)

	return string(out), err
}

// examples/java compiles these files and runs them against a server. After a
// change, run `go generate ./internal/java`.
//
//go:generate go run -C ../.. ./cmd/fga-typegen --lang java --package example.fga -o examples/java/src/main/java/example/fga/Fga.java examples/model.fga
//go:generate go run -C ../.. ./cmd/fga-typegen --lang java --package example.names -o examples/java/src/main/java/example/names/Names.java examples/names.fga
func TestExamplesAreUpToDate(t *testing.T) {
	t.Parallel()

	const dir = "../../examples/"

	for file, opts := range map[string]java.Options{
		"fga/Fga.java":     {Package: "example.fga", Class: "Fga", ModelPath: "model.fga"},
		"names/Names.java": {Package: "example.names", Class: "Names", ModelPath: "names.fga"},
	} {
		src, err := os.ReadFile(dir + opts.ModelPath)
		require.NoError(t, err)
		want, err := os.ReadFile(dir + "java/src/main/java/example/" + file)
		require.NoError(t, err)

		got, err := generate(t, string(src), opts)
		require.NoError(t, err)
		assert.Equal(t, string(want), got)
	}
}

func TestErrors(t *testing.T) {
	t.Parallel()

	const header = "model\n  schema 1.1\ntype user\n"

	for _, tt := range []struct{ src, pkg, class, want string }{
		{
			header + "type doc\n  relations\n    define can_view: [user]\n    define can-view: [user]\n", "app", "Fga",
			`relation "can-view" of type "doc" and relation "can_view" of type "doc" would both be named canView in Java`,
		},
		{header + "type User\n", "app", "Fga", `type "User" and type "user" would both be named User in Java`},
		{header, "app.class", "Fga", `"app.class" is not a valid package name`},
		{header, "app", "my-fga", "the class has the name of the file, which has to be like Fga.java, not my-fga.java"},
		{header, "app", "var", "the class has the name of the file, which has to be like Fga.java, not var.java"},
		{header, "app", "List", "the class has the name of the file, and the generated code needs List for another class"},
		{
			header + "type team_member\ntype teammember\n", "app", "Fga",
			`type "team_member" and type "teammember" would be named TeamMember and Teammember in Java, which only differ in case`,
		},
	} {
		_, err := generate(t, tt.src, java.Options{Package: tt.pkg, Class: tt.class, ModelPath: "model.fga"})
		assert.EqualError(t, err, tt.want)
	}
}

// A class can't have the name of the class around it.
func TestTypeNamedLikeClass(t *testing.T) {
	t.Parallel()

	out, err := generate(t, "model\n  schema 1.1\ntype fga\n", java.Options{Package: "app", Class: "Fga"})
	require.NoError(t, err)
	assert.Contains(t, out, "record Fga_(String id)")

	// Some file systems ignore case, and the class Relation has its own file.
	out, err = generate(t, "model\n  schema 1.1\ntype RELATION\n", java.Options{Package: "app", Class: "Fga"})
	require.NoError(t, err)
	assert.Contains(t, out, "record RELATION_(String id)")
}
