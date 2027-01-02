package golang_test

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/ewanharris/openfga-typegen/internal/golang"
	"github.com/ewanharris/openfga-typegen/internal/ir"
	"github.com/ewanharris/openfga-typegen/internal/model"
)

func generate(t *testing.T, src, pkg, modelPath string) (string, error) {
	t.Helper()

	m, err := model.Parse(src)
	require.NoError(t, err)

	lowered, err := ir.From(m)
	require.NoError(t, err)

	out, err := golang.Generate(lowered, golang.Options{Package: pkg, ModelPath: modelPath})

	return string(out), err
}

// examples/go compiles these files and runs them against a server. After a
// change, run `go generate ./...` there.
func TestExamplesAreUpToDate(t *testing.T) {
	t.Parallel()

	const dir = "../../examples/"

	for pkg, files := range map[string]struct{ model, out string }{
		"fga":   {"model.fga", "go/fga/fga.go"},
		"names": {"names.fga", "go/names/names.go"},
	} {
		src, err := os.ReadFile(dir + files.model)
		require.NoError(t, err)
		want, err := os.ReadFile(dir + files.out)
		require.NoError(t, err)

		got, err := generate(t, string(src), pkg, files.model)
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
			`relation "can-view" of type "doc" and relation "can_view" of type "doc" would both be named CanView in Go`,
		},
		{
			header + "type User\n",
			`type "User" and type "user" would both be named User in Go`,
		},
		{
			header + "type doc\n  relations\n    define a: [user with doc]\ncondition doc(x: int) {\n  x > 1\n}\n",
			`type "doc" and condition "doc" would both be named Doc in Go`,
		},
		{
			header + "type doc\n  relations\n    define a: [user with c]\ncondition c(x: int, X: int) {\n  x > X\n}\n",
			`parameter "X" of condition "c" and parameter "x" of condition "c" would both be named X in Go`,
		},
	} {
		_, err := generate(t, tt.src, "fga", "model.fga")
		assert.EqualError(t, err, tt.want)
	}
}

func TestSameNamesAcrossTypes(t *testing.T) {
	t.Parallel()

	src := "model\n  schema 1.1\ntype user\ntype team_member\n  relations\n    define admin: [user]\ntype team\n  relations\n"

	before, err := generate(t, src+"    define owner: [user]\n", "fga", "model.fga")
	require.NoError(t, err)
	assert.Contains(t, before, "func ListTeamMemberAdmin(")

	after, err := generate(t, src+"    define member_admin: [user]\n", "fga", "model.fga")
	require.NoError(t, err)
	assert.NotContains(t, after, "func ListTeamMemberAdmin(")
	assert.Contains(t, after, "func ListTeamMember_Admin(")
	assert.Contains(t, after, "func ListTeam_MemberAdmin(")
}

func TestRelationNamedLikeWildcard(t *testing.T) {
	t.Parallel()

	out, err := generate(t, "model\n  schema 1.1\ntype a\n  relations\n    define b_wildcard: [a_b:*]\ntype a_b\n", "fga", "model.fga")
	require.NoError(t, err)
	assert.Contains(t, out, "type ABWildcard struct{}\n")
	assert.Contains(t, out, "type ABWildcard_ struct{ object A }\n")
}

func TestSmallModels(t *testing.T) {
	t.Parallel()

	for _, src := range []string{"model\n  schema 1.1\n", "model\n  schema 1.1\ntype user\n"} {
		out, err := generate(t, src, "fga", "model.fga")
		require.NoError(t, err)
		assert.NotContains(t, out, "go-sdk")
	}
}
