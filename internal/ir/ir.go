package ir

type Model struct {
	Types      []Type
	Conditions []Condition
}

type Type struct {
	Name      string
	Relations []Relation
}

type Relation struct {
	Name         string
	AllowedUsers []UserTypeRef
}

type UserTypeRef struct {
	Type      string
	Relation  string
	Wildcard  bool
	Condition string // non-empty if [X with some_condition]
}

type Condition struct {
	Name       string
	Parameters []ConditionParam
}

type ConditionParam struct {
	Name string
	Type string // "string" | "int" | ... | "list<T>" | "map<K,V>"
}
