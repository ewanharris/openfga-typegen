package model_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/ewanharris/openfga-typegen/internal/model"
)

const header = "model\n  schema 1.1\ntype user\n"

func TestParse(t *testing.T) {
	t.Parallel()

	src := header + `# a comment
type folder # trailing comment
  relations
    define viewer: [user, user:*, folder#viewer]
type document
  relations
    define parent: [folder with recent]
    define owner: [user]
    define viewer: ([user] or viewer from parent) but not owner

condition recent(age: duration) {
  age < duration("1h30m")
}
`

	for name, src := range map[string]string{
		"LF":                src,
		"CRLF":              strings.ReplaceAll(src, "\n", "\r\n"),
		"comment after tab": strings.Replace(src, "# a comment", "\t# a comment", 1),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			m, err := model.Parse(src)
			require.NoError(t, err)
			assert.Len(t, m.GetTypeDefinitions(), 3)
			assert.Len(t, m.GetConditions(), 1)
		})
	}
}

// Following every path through this model would take longer than anyone waits.
func TestParseSharedReferences(t *testing.T) {
	t.Parallel()

	for start, want := range map[string]string{
		"[user]": "",
		"r60":    "`r60` is an impossible relation for `doc` (potential loop).",
	} {
		var src strings.Builder
		src.WriteString(header + "type doc\n  relations\n    define r0: " + start + "\n    define r1: r0\n")

		for i := 2; i <= 60; i++ {
			fmt.Fprintf(&src, "    define r%d: r%d or r%d\n", i, i-1, i-2)
		}

		_, err := model.Parse(src.String())
		if want == "" {
			require.NoError(t, err)
		} else {
			require.ErrorContains(t, err, want)
		}
	}
}

// The semantic errors match validateDSL from @openfga/syntax-transformer 0.2.3,
// except for cycles and some more precise columns. Syntax errors come from the Go
// parser, which words some of them differently.
func TestParseErrors(t *testing.T) {
	t.Parallel()

	doc := header + "type doc\n  relations\n"

	for _, tt := range []struct {
		name, src string
		want      []string
	}{
		{"syntax", header + "typo doc\n", []string{
			`4:1: no viable alternative at input '\ntypo'`,
		}},
		{"relation defined twice", doc + "    define a: [user]\n    define a: [user]\n", []string{
			"7:12: 'a' is already defined in 'doc'",
		}},
		{"module", "module core\ntype user\n", []string{"1:1: schema version required"}},
		{"schema version", "model\n  schema 1.5\ntype user\n", []string{"2:10: invalid schema 1.5"}},
		{"reserved names", header + "type self\n  relations\n    define this: [user]\n", []string{
			"4:6: a type cannot be named 'self' or 'this'.",
			"6:12: a relation cannot be named 'self' or 'this'.",
		}},
		{"long relation name", doc + "    define " + strings.Repeat("a", 51) + ": [user]\n", []string{
			"6:12: relation '" + strings.Repeat("a", 51) +
				`' of type 'doc' does not match naming rule: '^[^:#@\*\s]{1,50}$'.`,
		}},
		{"duplicate type", header + "type user\n", []string{"3:6: the type `user` is a duplicate."}},
		{"unknown names, in source order", doc +
			"    define a: [usr, doc#nope, user with nope]\n    define b: a or nope or nope from a or x from nope\n",
			[]string{
				"6:16: `usr` is not a valid type.",
				"6:21: `nope` is not a valid relation for `doc`.",
				"6:41: `nope` is not a defined condition in the model.",
				"7:20: the relation `nope` does not exist.",
				"7:38: `a` relation used inside from allows only direct relation.",
				"7:43: `nope` is not a valid relation for `doc`.",
			}},
		{"tupleset target", doc + "    define parent: [user]\n    define a: b from parent\n", []string{
			"7:15: the `b` relation definition on type `doc` is not valid: " +
				"`b` does not exist on `parent`, which is of type `user`.",
		}},
		{"duplicate restriction and operand", doc +
			"    define a: [user, user:*, user:*]\n    define b: a or a\n", []string{
			"6:22: the type restriction `user:*` is a duplicate in the relation `a`.",
			"7:15: the partial relation definition `a` is a duplicate in the relation `b`.",
		}},
		{"no entry point", doc + "    define a: b\n    define b: a\n    define c: [doc#c]\n", []string{
			"6:12: `a` is an impossible relation for `doc` (potential loop).",
			"7:12: `b` is an impossible relation for `doc` (potential loop).",
			"8:12: `c` is an impossible relation for `doc` (no entrypoint).",
		}},
		{"defined in terms of itself", doc + "    define a: [user] or a\n    define b: [user] and c\n" +
			"    define c: [user] or b\n    define d: c\n", []string{
			"6:12: the relation `a` can't be defined in terms of itself.",
			"7:12: the relation `b` can't be defined in terms of itself.",
			"8:12: the relation `c` can't be defined in terms of itself.",
		}},
		{"unused condition", header + "condition c(x: int) {\n  x > 1\n}\n", []string{
			"4:11: `c` condition is not used in the model.",
		}},
		// validateDSL reports 7:16, which is inside `team-member`.
		{"name inside another name", header + "type team-member\ntype doc\n  relations\n" +
			"    define a: [team-member, team]\n", []string{"7:29: `team` is not a valid type."}},
		// validateDSL reports the line of the define.
		{"definition over several lines", doc + "    define a: [user,\n      usr]\n", []string{
			"7:7: `usr` is not a valid type.",
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			_, err := model.Parse(tt.src)

			var errs model.Errors
			require.ErrorAs(t, err, &errs)
			assert.Equal(t, strings.Join(tt.want, "\n"), errs.Error())
		})
	}
}
