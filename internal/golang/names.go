package golang

import (
	"fmt"
	"slices"
	"strings"
	"unicode"

	"github.com/ewanharris/openfga-typegen/internal/ir"
)

type relationKey struct{ typeName, relation string }

// names holds the Go name of everything in the generated package.
type names struct {
	types      map[string]string
	wildcards  map[string]string // only for types that the model uses a wildcard of
	parse      map[string]string
	conditions map[string]string
	relations  map[relationKey]relationNames

	batchCheckItem string
}

type relationNames struct {
	typ, method, list string
	groups            []userGroup
}

type groupKind int

const (
	plainUsers groupKind = iota
	conditionUsers
	allUsers
)

// userGroup is the interface for the users that a method accepts.
type userGroup struct {
	kind      groupKind
	condition string
	name      string
	users     []string // Go types
	declare   bool     // false if an earlier group has the same users
}

// assignNames gives names from the model the plain Go name, and fails if two of
// them get the same one. Names that only the generated code has make way.
func assignNames(m *ir.Model) (*names, error) {
	n := &names{
		types:      map[string]string{},
		wildcards:  map[string]string{},
		parse:      map[string]string{},
		conditions: map[string]string{},
		relations:  map[relationKey]relationNames{},
	}
	pkg := newScope("Subject")

	var err error

	for _, t := range m.Types {
		if n.types[t.Name], err = pkg.model(exported(t.Name), fmt.Sprintf("type %q", t.Name)); err != nil {
			return nil, err
		}
	}

	for _, c := range m.Conditions {
		if n.conditions[c.Name], err = pkg.model(exported(c.Name), fmt.Sprintf("condition %q", c.Name)); err != nil {
			return nil, err
		}
	}

	refs := allowedUsers(m)
	// Before the relations, so that a new relation can't take one of these names.
	for _, t := range m.Types {
		n.parse[t.Name] = pkg.generated("Parse" + n.types[t.Name])

		if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Wildcard && ref.Type == t.Name }) {
			n.wildcards[t.Name] = pkg.generated(n.types[t.Name] + "Wildcard")
		}
	}

	ambiguous := ambiguousNames(m)

	for _, t := range m.Types {
		methods := newScope("String")
		for _, r := range t.Relations {
			method, err := methods.model(exported(r.Name), fmt.Sprintf("relation %q of type %q", r.Name, t.Name))
			if err != nil {
				return nil, err
			}

			name := n.types[t.Name] + method
			if ambiguous[exported(t.Name)+exported(r.Name)] {
				name = n.types[t.Name] + "_" + method
			}

			typ := pkg.generated(name)
			n.relations[relationKey{t.Name, r.Name}] = relationNames{typ: typ, method: method, list: pkg.generated("List" + typ)}
		}
	}

	if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Condition == inlineExpression }) {
		n.conditions[inlineExpression] = pkg.generated("InlineExpression")
	}

	n.batchCheckItem = pkg.generated("BatchCheckItem")

	// These need the name of every other type.
	for _, t := range m.Types {
		for _, r := range t.Relations {
			key := relationKey{t.Name, r.Name}
			relation := n.relations[key]
			relation.groups = n.userGroups(pkg, relation.typ, r.AllowedUsers)
			n.relations[key] = relation
		}
	}

	return n, nil
}

// ambiguousNames finds relations of different types that would get the same
// name, such as team#member_admin and team_member#admin. All of them get an
// underscore. If only one did, adding a relation to a model could change what an
// existing List function asks for, and code that calls it would still compile.
func ambiguousNames(m *ir.Model) map[string]bool {
	ambiguous := map[string]bool{}

	for _, t := range m.Types {
		for _, r := range t.Relations {
			name := exported(t.Name) + exported(r.Name)
			_, seen := ambiguous[name]
			ambiguous[name] = seen
		}
	}

	return ambiguous
}

// userGroups splits the users of a relation by condition, and adds the group of
// all of them.
func (n *names) userGroups(pkg *scope, relation string, refs []ir.UserTypeRef) []userGroup {
	var conditions []string

	byCondition := map[string][]string{}

	var all []string

	for _, ref := range refs {
		user := n.user(ref)
		conditions = appendNew(conditions, ref.Condition)
		byCondition[ref.Condition] = appendNew(byCondition[ref.Condition], user)
		all = appendNew(all, user)
	}

	slices.Sort(conditions) // puts users without a condition first

	var groups []userGroup

	add := func(group userGroup, name string) {
		slices.Sort(group.users)

		for _, other := range groups {
			if slices.Equal(other.users, group.users) {
				group.name = other.name
				groups = append(groups, group)

				return
			}
		}

		group.name = pkg.generated(name)
		group.declare = true
		groups = append(groups, group)
	}

	for _, condition := range conditions {
		if condition == "" {
			add(userGroup{kind: plainUsers, users: byCondition[""]}, relation+"User")
		} else {
			add(userGroup{kind: conditionUsers, condition: condition, users: byCondition[condition]},
				relation+n.conditions[condition]+"User")
		}
	}

	if len(all) > 0 {
		add(userGroup{kind: allUsers, users: all}, relation+"AnyUser")
	}

	return groups
}

// user returns the Go type for a type restriction.
func (n *names) user(ref ir.UserTypeRef) string {
	switch {
	case ref.Wildcard:
		return n.wildcards[ref.Type]
	case ref.Relation != "":
		return n.relations[relationKey{ref.Type, ref.Relation}].typ
	default:
		return n.types[ref.Type]
	}
}

func allowedUsers(m *ir.Model) []ir.UserTypeRef {
	var refs []ir.UserTypeRef

	for _, t := range m.Types {
		for _, r := range t.Relations {
			refs = append(refs, r.AllowedUsers...)
		}
	}

	return refs
}

// scope is a set of Go names that have to differ from each other.
type scope struct {
	reserved []string
	used     map[string]string // Go name to what it stands for in the model
}

func newScope(reserved ...string) *scope {
	return &scope{reserved: reserved, used: map[string]string{}}
}

// model adds a name from the model. The only names it avoids are the reserved
// ones, so that it doesn't depend on the rest of the model.
func (s *scope) model(name, what string) (string, error) {
	if slices.Contains(s.reserved, name) {
		name += "_"
	}

	if other, ok := s.used[name]; ok {
		return "", fmt.Errorf("%s and %s would both be named %s in Go", other, what, name)
	}

	s.used[name] = what

	return name, nil
}

// generated adds a name that isn't in the model, and changes it if it's taken.
func (s *scope) generated(name string) string {
	for s.used[name] != "" || slices.Contains(s.reserved, name) {
		name += "_"
	}

	s.used[name] = "generated code"

	return name
}

// exported turns a name such as can_view into CanView. Names in a model can
// contain almost any character.
func exported(name string) string {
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
