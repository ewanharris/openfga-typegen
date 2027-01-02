package model_test

import (
	"os"
	"testing"

	"github.com/openfga/language/pkg/go/transformer"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The tests of the examples write the JSON form of a model to a server.
func TestExampleJSONIsUpToDate(t *testing.T) {
	t.Parallel()

	for _, name := range []string{"model", "names"} {
		dsl, err := os.ReadFile("../../examples/" + name + ".fga")
		require.NoError(t, err)
		want, err := os.ReadFile("../../examples/" + name + ".json")
		require.NoError(t, err)

		got, err := transformer.TransformDSLToJSON(string(dsl))
		require.NoError(t, err)
		assert.JSONEq(t, string(want), got)
	}
}
