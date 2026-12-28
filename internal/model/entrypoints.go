package model

import (
	openfgav1 "github.com/openfga/api/proto/openfga/v1"
)

// The JS validator follows every path through the model to find relations
// without an entry point, which takes exponential time on models that refer to
// the same relations over and over. This does the same check on the relations
// as a graph instead, so it looks at each reference a limited number of times.

type typeRelation struct{ typeName, relation string }

// entryPoints holds the relations that a directly assigned user can reach.
type entryPoints struct {
	types     map[string]*openfgav1.TypeDefinition
	reachable map[typeRelation]bool
	loops     map[typeRelation]bool
}

// checkEntryPoints finds relations that no user can ever have.
func (v *validator) checkEntryPoints() {
	e := findEntryPoints(v.types)

	for _, td := range v.model.GetTypeDefinitions() {
		for relation := range td.GetRelations() {
			node := typeRelation{td.GetType(), relation}
			if e.reachable[node] {
				continue
			}

			reason := "no entrypoint"
			if e.loop(node) {
				reason = "potential loop"
			}

			v.add(v.source.relationName(td.GetType(), relation),
				"`%s` is an impossible relation for `%s` (%s).", relation, td.GetType(), reason)
		}
	}
}

// findEntryPoints starts from the relations that users are assigned to, and
// keeps adding the relations these lead to until there are no more.
func findEntryPoints(types map[string]*openfgav1.TypeDefinition) *entryPoints {
	e := &entryPoints{types: types, reachable: map[typeRelation]bool{}, loops: map[typeRelation]bool{}}

	for changed := true; changed; {
		changed = false

		for typeName, td := range types {
			for relation, rewrite := range td.GetRelations() {
				node := typeRelation{typeName, relation}
				if !e.reachable[node] && e.hasEntry(node, rewrite) {
					e.reachable[node] = true
					changed = true
				}
			}
		}
	}

	return e
}

// hasEntry reports whether part of a relation has an entry point, given the
// relations found so far.
func (e *entryPoints) hasEntry(node typeRelation, rewrite *openfgav1.Userset) bool {
	td := e.types[node.typeName]

	switch r := rewrite.GetUserset().(type) {
	case *openfgav1.Userset_This:
		for _, ref := range userTypes(td, node.relation) {
			if ref.GetRelation() == "" || e.reachable[typeRelation{ref.GetType(), ref.GetRelation()}] {
				return true
			}
		}

	case *openfgav1.Userset_ComputedUserset:
		return e.reachable[typeRelation{node.typeName, r.ComputedUserset.GetRelation()}]

	case *openfgav1.Userset_TupleToUserset:
		for _, ref := range userTypes(td, r.TupleToUserset.GetTupleset().GetRelation()) {
			if e.reachable[typeRelation{ref.GetType(), r.TupleToUserset.GetComputedUserset().GetRelation()}] {
				return true
			}
		}

	case *openfgav1.Userset_Union:
		for _, child := range children(rewrite) {
			if e.hasEntry(node, child) {
				return true
			}
		}

	case *openfgav1.Userset_Intersection, *openfgav1.Userset_Difference:
		for _, child := range children(rewrite) {
			if !e.hasEntry(node, child) {
				return false
			}
		}

		return true
	}

	return false
}

// loop reports whether a relation without an entry point leads to one that is
// defined in terms of itself.
func (e *entryPoints) loop(node typeRelation) bool {
	if loop, seen := e.loops[node]; seen {
		return loop
	}

	// Coming back here before this call is done means there is a loop.
	e.loops[node] = true

	loop := false
	for _, target := range e.blockers(node, e.types[node.typeName].GetRelations()[node.relation]) {
		loop = e.loop(target) || loop
	}

	e.loops[node] = loop

	return loop
}

// blockers returns the relations on the same type that keep part of a relation
// from having an entry point.
func (e *entryPoints) blockers(node typeRelation, rewrite *openfgav1.Userset) []typeRelation {
	switch r := rewrite.GetUserset().(type) {
	case *openfgav1.Userset_ComputedUserset:
		return []typeRelation{{node.typeName, r.ComputedUserset.GetRelation()}}

	case *openfgav1.Userset_Union:
		var out []typeRelation
		for _, child := range children(rewrite) {
			out = append(out, e.blockers(node, child)...)
		}

		return out

	case *openfgav1.Userset_Intersection, *openfgav1.Userset_Difference:
		for _, child := range children(rewrite) {
			if !e.hasEntry(node, child) {
				return e.blockers(node, child)
			}
		}
	}

	return nil
}
