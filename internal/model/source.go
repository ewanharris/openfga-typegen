package model

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// position is a zero-based line and column.
type position struct{ line, column int }

// source finds names in the lines of a model, because the parsed model has no
// positions. A name that can't be found gets the closest position that can.
type source []string

func (s source) schema(version string) position {
	return s.find(position{}, `^\s*schema\s+(`+regexp.QuoteMeta(version)+`)$`)
}

func (s source) typeName(name string) position {
	return s.find(position{}, `^\s*type\s+(`+regexp.QuoteMeta(name)+`)$`)
}

func (s source) relationName(typeName, relation string) position {
	return s.find(s.typeName(typeName), `^\s*define\s+(`+regexp.QuoteMeta(relation)+`)\s*:`)
}

func (s source) condition(name string) position {
	return s.find(position{}, `^\s*condition\s+(`+regexp.QuoteMeta(name)+`)\s*\(`)
}

// reference finds text, such as `user`, `group#member` or `viewer from parent`,
// in the definition of a relation.
func (s source) reference(typeName, relation, text string) position {
	return s.inDefinition(typeName, relation, `(`+words(text)+`)`)
}

// tupleset finds the relation after `from` in the definition of a relation.
func (s source) tupleset(typeName, relation, tupleset string) position {
	return s.inDefinition(typeName, relation, `from\s+(`+words(tupleset)+`)`)
}

// conditionReference finds the condition after `with` in the definition of a
// relation.
func (s source) conditionReference(typeName, relation, condition string) position {
	return s.inDefinition(typeName, relation, `with\s+(`+words(condition)+`)`)
}

var declaration = regexp.MustCompile(`^\s*(define|type|condition)\s`)

func (s source) inDefinition(typeName, relation, pattern string) position {
	name := s.relationName(typeName, relation)
	// Names can contain any of these, so \b isn't enough.
	re := regexp.MustCompile(`(?:^|[^\w./-])` + pattern + `(?:$|[^\w./-])`)

	for i := name.line; i < len(s); i++ {
		start := 0
		if i == name.line {
			start = strings.Index(s[i], ":") + 1
		} else if declaration.MatchString(s[i]) {
			break
		}

		if m := re.FindStringSubmatchIndex(s[i][start:]); m != nil {
			return position{i, utf8.RuneCountInString(s[i][:start+m[2]])}
		}
	}

	return name
}

// find returns the first match of the pattern's group from a line onwards.
func (s source) find(from position, pattern string) position {
	re := regexp.MustCompile(pattern)

	for i := from.line; i < len(s); i++ {
		if m := re.FindStringSubmatchIndex(s[i]); m != nil {
			return position{i, utf8.RuneCountInString(s[i][:m[2]])}
		}
	}

	return from
}

// words matches text with any amount of space between its words.
func words(text string) string {
	fields := strings.Fields(text)
	for i, field := range fields {
		fields[i] = regexp.QuoteMeta(field)
	}

	return strings.Join(fields, `\s+`)
}
