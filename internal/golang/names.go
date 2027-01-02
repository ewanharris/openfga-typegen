package golang

import (
	"fmt"
	"slices"

	"github.com/ewanharris/openfga-typegen/internal/ir"
	"github.com/ewanharris/openfga-typegen/internal/names"
)

type relationKey struct{ typeName, relation string }

// goNames holds the Go name of everything in the generated package.
type goNames struct {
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
func assignNames(m *ir.Model) (*goNames, error) {
	n := &goNames{
		types:      map[string]string{},
		wildcards:  map[string]string{},
		parse:      map[string]string{},
		conditions: map[string]string{},
		relations:  map[relationKey]relationNames{},
	}
	pkg := names.NewScope("Go", "Subject")

	var err error

	for _, t := range m.Types {
		if n.types[t.Name], err = pkg.Model(names.Pascal(t.Name), fmt.Sprintf("type %q", t.Name)); err != nil {
			return nil, err
		}
	}

	for _, c := range m.Conditions {
		if n.conditions[c.Name], err = pkg.Model(names.Pascal(c.Name), fmt.Sprintf("condition %q", c.Name)); err != nil {
			return nil, err
		}
	}

	refs := names.AllowedUsers(m)
	// Before the relations, so that a new relation can't take one of these names.
	for _, t := range m.Types {
		n.parse[t.Name] = pkg.Generated("Parse" + n.types[t.Name])

		if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Wildcard && ref.Type == t.Name }) {
			n.wildcards[t.Name] = pkg.Generated(n.types[t.Name] + "Wildcard")
		}
	}

	ambiguous := names.Ambiguous(m, joined)

	for _, t := range m.Types {
		methods := names.NewScope("Go", "String")
		for _, r := range t.Relations {
			method, err := methods.Model(names.Pascal(r.Name), fmt.Sprintf("relation %q of type %q", r.Name, t.Name))
			if err != nil {
				return nil, err
			}

			name := n.types[t.Name] + method
			if ambiguous[joined(t.Name, r.Name)] {
				name = n.types[t.Name] + "_" + method
			}

			typ := pkg.Generated(name)
			n.relations[relationKey{t.Name, r.Name}] = relationNames{typ: typ, method: method, list: pkg.Generated("List" + typ)}
		}
	}

	if slices.ContainsFunc(refs, func(ref ir.UserTypeRef) bool { return ref.Condition == names.InlineExpression }) {
		n.conditions[names.InlineExpression] = pkg.Generated("InlineExpression")
	}

	n.batchCheckItem = pkg.Generated("BatchCheckItem")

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

// joined is the name of a type for a relation.
func joined(typeName, relation string) string {
	return names.Pascal(typeName) + names.Pascal(relation)
}

// userGroups splits the users of a relation by condition, and adds the group of
// all of them.
func (n *goNames) userGroups(pkg *names.Scope, relation string, refs []ir.UserTypeRef) []userGroup {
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

		group.name = pkg.Generated(name)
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
func (n *goNames) user(ref ir.UserTypeRef) string {
	switch {
	case ref.Wildcard:
		return n.wildcards[ref.Type]
	case ref.Relation != "":
		return n.relations[relationKey{ref.Type, ref.Relation}].typ
	default:
		return n.types[ref.Type]
	}
}
