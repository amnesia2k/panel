package recipes

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

// Templates have exactly one feature: {{ name }} is replaced by the value of
// the declared input called name. No conditionals, loops, filters or
// expressions (PLAN.md 5.1): a template engine with logic is a second
// programming language inside root-owned config files.
var placeholderPattern = regexp.MustCompile(`\{\{\s*([a-z][a-z0-9_]*)\s*\}\}`)

// unsafeChars can't appear in a rendered value. Input types already rule
// most of them out; this is the second wall, so a future input type with a
// loose validator still can't inject quoting, command substitution, comment
// or line breaks into a file.
const unsafeChars = ";{}\"'`$\\#"

// ErrUnsafeValue means a value would have carried syntax into the output.
var ErrUnsafeValue = errors.New("value contains a character that isn't allowed in a config file")

// Render replaces every placeholder in tmpl with its value. It fails on a
// placeholder without a value, a list value (lists only feed apt.install),
// and an unsafe value.
func Render(tmpl string, values Values) (string, error) {
	var renderErr error
	out := placeholderPattern.ReplaceAllStringFunc(tmpl, func(match string) string {
		if renderErr != nil {
			return ""
		}
		name := placeholderPattern.FindStringSubmatch(match)[1]
		v, ok := values[name]
		if !ok {
			renderErr = fmt.Errorf("{{ %s }} has no value", name)
			return ""
		}
		s, err := scalarString(v)
		if err != nil {
			renderErr = fmt.Errorf("{{ %s }}: %w", name, err)
			return ""
		}
		if !SafeValue(s) {
			renderErr = fmt.Errorf("{{ %s }}: %w", name, ErrUnsafeValue)
			return ""
		}
		return s
	})
	if renderErr != nil {
		return "", renderErr
	}
	return out, nil
}

// SafeValue reports whether s can be inserted into a config file as is.
func SafeValue(s string) bool {
	for _, r := range s {
		if unicode.IsControl(r) || strings.ContainsRune(unsafeChars, r) || r == unicode.ReplacementChar {
			return false
		}
	}
	return true
}

func scalarString(v any) (string, error) {
	switch x := v.(type) {
	case string:
		return x, nil
	case int:
		return strconv.Itoa(x), nil
	case bool:
		return strconv.FormatBool(x), nil
	}
	return "", errors.New("a list can't be inserted into text")
}

// checkPlaceholders is the load-time half of rendering: every {{ }} must be
// a well-formed placeholder naming a declared, non-list input, so a typo is
// caught by the tests instead of at apply time.
func checkPlaceholders(tmpl string, inputs map[string]*Input) error {
	for _, m := range placeholderPattern.FindAllStringSubmatch(tmpl, -1) {
		in, ok := inputs[m[1]]
		if !ok {
			return fmt.Errorf("{{ %s }} isn't a declared input", m[1])
		}
		if in.Type == InputChoices {
			return fmt.Errorf("{{ %s }} is a list and can only be used in packages", m[1])
		}
		// A password or key written into a file would end up in the plan,
		// the diff and the journal.
		if in.Type.EmptyMeansNotGiven() {
			return fmt.Errorf("{{ %s }} is a %s and can't be written into text", m[1], in.Type)
		}
	}
	rest := placeholderPattern.ReplaceAllString(tmpl, "")
	if strings.Contains(rest, "{{") || strings.Contains(rest, "}}") {
		return errors.New("malformed placeholder: write {{ name }}")
	}
	return nil
}

// placeholderOnly reports whether s is exactly one placeholder, and its name.
func placeholderOnly(s string) (string, bool) {
	m := placeholderPattern.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil || m[0] != strings.TrimSpace(s) {
		return "", false
	}
	return m[1], true
}
