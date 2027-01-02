package csharp_test

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/ewanharris/openfga-typegen/internal/csharp"
	"github.com/ewanharris/openfga-typegen/internal/ir"
	"github.com/ewanharris/openfga-typegen/internal/model"
)

func generate(t *testing.T, src string, opts csharp.Options) (string, error) {
	t.Helper()

	m, err := model.Parse(src)
	require.NoError(t, err)

	lowered, err := ir.From(m)
	require.NoError(t, err)

	out, err := csharp.Generate(lowered, opts)

	return string(out), err
}

// examples/csharp compiles these files and runs them against a server. After a
// change, run `go generate ./internal/csharp`.
//
//go:generate go run -C ../.. ./cmd/fga-typegen --lang csharp --package Example -o examples/csharp/Fga.cs examples/model.fga
//go:generate go run -C ../.. ./cmd/fga-typegen --lang csharp --package Example -o examples/csharp/Names.cs examples/names.fga
func TestExamplesAreUpToDate(t *testing.T) {
	t.Parallel()

	const dir = "../../examples/"

	for class, modelPath := range map[string]string{"Fga": "model.fga", "Names": "names.fga"} {
		src, err := os.ReadFile(dir + modelPath)
		require.NoError(t, err)
		want, err := os.ReadFile(dir + "csharp/" + class + ".cs")
		require.NoError(t, err)

		got, err := generate(t, string(src), csharp.Options{Namespace: "Example", Class: class, ModelPath: modelPath})
		require.NoError(t, err)
		assert.Equal(t, string(want), got)
	}
}

func TestErrors(t *testing.T) {
	t.Parallel()

	const header = "model\n  schema 1.1\ntype user\n"

	for _, tt := range []struct{ src, namespace, class, want string }{
		{
			header + "type doc\n  relations\n    define can_view: [user]\n    define can-view: [user]\n", "App", "Fga",
			`relation "can-view" of type "doc" and relation "can_view" of type "doc" would both be named CanView in C#`,
		},
		{header + "type User\n", "App", "Fga", `type "User" and type "user" would both be named User in C#`},
		{header, "App.class", "Fga", `"App.class" is not a valid namespace`},
		{header, "App", "my-fga", "the class has the name of the file, which has to be like Fga.cs, not my-fga.cs"},
		{header, "App", "Userset", "the class has the name of the file, and the generated code needs Userset for another class"},
	} {
		_, err := generate(t, tt.src, csharp.Options{Namespace: tt.namespace, Class: tt.class, ModelPath: "model.fga"})
		assert.EqualError(t, err, tt.want)
	}
}

// A member can't have the name of its class.
func TestRelationNamedLikeType(t *testing.T) {
	t.Parallel()

	out, err := generate(t, "model\n  schema 1.1\ntype member\n  relations\n    define member: [member]\n",
		csharp.Options{Namespace: "App", Class: "Fga"})
	require.NoError(t, err)
	assert.Contains(t, out, "public MemberMember Member_ => new(this);")
}
