// Package names turns the names in a model into names for generated code.
package names

import (
	"fmt"
	"slices"
	"strings"
	"unicode"

	"github.com/ewanharris/openfga-typegen/internal/ir"
)

// InlineExpression is the reserved condition name for tuples that bring their
// own condition. Models don't declare it.
const InlineExpression = "$expression"

// Ambiguous finds relations of different types that would get the same name from
// join, such as team#member_admin and team_member#admin. All of them need a
// different name. If only one got it, adding a relation to a model could change
// what existing code asks for, and that code would still compile.
func Ambiguous(m *ir.Model, join func(typeName, relation string) string) map[string]bool {
	ambiguous := map[string]bool{}

	for _, t := range m.Types {
		for _, r := range t.Relations {
			name := join(t.Name, r.Name)
			_, seen := ambiguous[name]
			ambiguous[name] = seen
		}
	}

	return ambiguous
}

// AllowedUsers returns the type restrictions of every relation.
func AllowedUsers(m *ir.Model) []ir.UserTypeRef {
	var refs []ir.UserTypeRef

	for _, t := range m.Types {
		for _, r := range t.Relations {
			refs = append(refs, r.AllowedUsers...)
		}
	}

	return refs
}

// Scope is a set of names that have to differ from each other.
type Scope struct {
	language string
	reserved []string
	used     map[string]string // name to what it stands for in the model
}

// NewScope returns a scope for a language, which error messages name.
func NewScope(language string, reserved ...string) *Scope {
	return &Scope{language: language, reserved: reserved, used: map[string]string{}}
}

// Model adds a name from the model. The only names it avoids are the reserved
// ones, so that it doesn't depend on the rest of the model.
func (s *Scope) Model(name, what string) (string, error) {
	for slices.Contains(s.reserved, name) {
		name += "_"
	}

	if other, ok := s.used[name]; ok {
		return "", fmt.Errorf("%s and %s would both be named %s in %s", other, what, name, s.language)
	}

	s.used[name] = what

	return name, nil
}

// Generated adds a name that isn't in the model, and changes it if it's taken.
func (s *Scope) Generated(name string) string {
	for s.used[name] != "" || slices.Contains(s.reserved, name) {
		name += "_"
	}

	s.used[name] = "generated code"

	return name
}

// Pascal turns a name such as can_view into CanView.
func Pascal(name string) string {
	var out strings.Builder

	upper := true

	for _, r := range name {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			upper = true
			continue
		}

		if upper {
			r = unicode.ToUpper(r)
			upper = false
		}

		out.WriteRune(r)
	}

	result := out.String()
	if first := []rune(result + "_")[0]; !unicode.IsUpper(first) {
		return "X" + result
	}

	return result
}
