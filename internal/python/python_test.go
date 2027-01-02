package python_test

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/ewanharris/openfga-typegen/internal/ir"
	"github.com/ewanharris/openfga-typegen/internal/model"
	"github.com/ewanharris/openfga-typegen/internal/python"
)

func generate(t *testing.T, src, modelPath string) (string, error) {
	t.Helper()

	m, err := model.Parse(src)
	require.NoError(t, err)

	lowered, err := ir.From(m)
	require.NoError(t, err)

	out, err := python.Generate(lowered, modelPath)

	return string(out), err
}

// examples/python checks the types of these files and runs them against a
// server. After a change, run `go generate ./internal/python`.
//
//go:generate go run -C ../.. ./cmd/fga-typegen --lang python -o examples/python/fga.py examples/model.fga
//go:generate go run -C ../.. ./cmd/fga-typegen --lang python -o examples/python/names.py examples/names.fga
func TestExamplesAreUpToDate(t *testing.T) {
	t.Parallel()

	const dir = "../../examples/"

	for modelPath, out := range map[string]string{"model.fga": "fga.py", "names.fga": "names.py"} {
		src, err := os.ReadFile(dir + modelPath)
		require.NoError(t, err)
		want, err := os.ReadFile(dir + "python/" + out)
		require.NoError(t, err)

		got, err := generate(t, string(src), modelPath)
		require.NoError(t, err)
		assert.Equal(t, string(want), got)
	}
}

func TestSameNames(t *testing.T) {
	t.Parallel()

	const header = "model\n  schema 1.1\ntype user\n"

	for _, tt := range []struct{ src, want string }{
		{
			header + "type doc\n  relations\n    define can_view: [user]\n    define can-view: [user]\n",
			`relation "can-view" of type "doc" and relation "can_view" of type "doc" would both be named can_view in Python`,
		},
		{
			header + "type User\n",
			`type "User" and type "user" would both be named User in Python`,
		},
		{
			header + "type doc\n  relations\n    define a: [user with c]\ncondition c(float: int, float_: int) {\n  float_ > 1\n}\n",
			`parameter "float" of condition "c" and parameter "float_" of condition "c" would both be named float_ in Python`,
		},
		{
			header + "type team\n  relations\n    define _member_admin: [user]\n    define member_admin: [user]\n" +
				"type team_member\n  relations\n    define admin: [user]\n",
			`list function of relation "_member_admin" of type "team" and list function of relation "member_admin" of type "team"` +
				` would both be named list_team__member_admin in Python`,
		},
	} {
		_, err := generate(t, tt.src, "model.fga")
		assert.EqualError(t, err, tt.want)
	}
}

// A property hides the class with the same name from the annotations below it.
func TestRelationNamedLikeClass(t *testing.T) {
	t.Parallel()

	out, err := generate(t, "model\n  schema 1.1\ntype group\n  relations\n    define GroupMember: [group]\n    define member: [group]\n", "model.fga")
	require.NoError(t, err)
	assert.Contains(t, out, "def GroupMember_(self) -> GroupGroupMember:\n")
	assert.Contains(t, out, "def member(self) -> GroupMember:\n")
}
