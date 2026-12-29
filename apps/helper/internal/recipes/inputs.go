package recipes

import (
	"errors"
	"fmt"
	"math"
	"net"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	// The zone list built into the helper: minimal images (Ubuntu 22.04's
	// container image, some VPS images) have no /usr/share/zoneinfo until
	// the timezone recipe installs tzdata, and the name must still validate.
	_ "time/tzdata"
	"unicode"
	"unicode/utf8"
)

// knownZone reports whether the server's tz database has the zone, so a
// typo is caught in the form instead of failing the job. "Local" is Go's
// name for the current zone, not a tz name, so it is refused.
func knownZone(name string) bool {
	if name == "Local" {
		return false
	}
	_, err := time.LoadLocation(name)
	return err == nil
}

// InputType is the kind of value an input holds. Each type has one strict
// validator, so nothing typed into a form field can carry syntax into a
// config file or a command. The exceptions are spelled out where they are
// declared: app commands and shell profile lines, run only as the app's or
// the person's own account, and a site's hand-edited Nginx configuration
// (site_custom.go), which an admin writes on purpose and nginx -t checks.
type InputType string

// The input types.
const (
	InputHostname InputType = "hostname"
	InputUsername InputType = "username"
	InputTimezone InputType = "timezone"
	InputChoice   InputType = "choice"
	InputChoices  InputType = "choices"
	InputPort     InputType = "port"
	InputInteger  InputType = "integer"
	InputBool     InputType = "bool"
	// InputPassword is a new account's password. It is never journaled,
	// never returned, and only used by user.create. Empty means "not
	// given": user.create asks for it only when it creates the account.
	InputPassword InputType = "password"
	// InputSSHKey is one OpenSSH public key line. Empty means "no key".
	InputSSHKey InputType = "sshkey"
	// InputIdentifier is a database or database account name.
	InputIdentifier InputType = "identifier"
	// InputAddress is another machine's host:port (an IPv6 host in
	// brackets), for a site that forwards to it. Empty means not given.
	InputAddress InputType = "address"
	// InputSlug is an app's name: it names its folder (/var/www/<name>),
	// its PM2 process and its Compose project.
	InputSlug InputType = "slug"
	// InputRepo is a Git repository URL: git@host:path, ssh://, or https://.
	InputRepo InputType = "repo"
	// InputBranch is a Git branch name.
	InputBranch InputType = "branch"
	// InputCommand is one line of shell an app's build or start runs. It is
	// free text, but it is never written into a file or run
	// as root: the app's own account runs it (RunAs, no new privileges), as
	// that account could from its own shell. Empty means "no command".
	InputCommand InputType = "command"
	// InputSecret is an access token (a Git host's personal access token).
	// Like a password it is never journaled, returned or hashed into a
	// plan. Empty means "not given": keep the one already stored.
	InputSecret InputType = "secret"
	// InputHostnames is a list of domain names, separated by spaces or
	// commas, kept as one space-separated string. Empty means none.
	InputHostnames InputType = "hostnames"
	// InputPerson is a person's name as git shows it on commits: letters
	// (any script), spaces, dots, apostrophes and dashes. Empty means not
	// given (keep the current one).
	InputPerson InputType = "person"
	// InputEmail is an email address. Empty means not given.
	InputEmail InputType = "email"
	// InputLogin is a login name for a password-protected site (Nginx
	// basic auth). Empty means no login.
	InputLogin InputType = "login"
)

// optionalWhenEmpty are the types whose empty value means "not given"
// rather than "missing": they never have defaults.
var optionalWhenEmpty = []InputType{InputPassword, InputSSHKey, InputAddress, InputCommand, InputSecret, InputHostnames, InputLogin, InputPerson, InputEmail}

// EmptyMeansNotGiven reports whether an empty value is allowed and means
// "not given" (a password or key), so a form without one is still complete.
func (t InputType) EmptyMeansNotGiven() bool { return slices.Contains(optionalWhenEmpty, t) }

// Password limits. 10 characters is the owner's choice: above NIST
// 800-63B's floor of 8 for user-chosen secrets, and short enough to type
// for sudo. Panel logins back off after failures and fail2ban covers SSH,
// so online guessing stays slow; the form's strength meter and generator
// steer people longer. 128 keeps chpasswd and PAM well inside their buffers.
const (
	minPasswordLength = 10
	maxPasswordLength = 128
)

var (
	// RFC 1123 host name: dot-separated labels of letters, digits and dashes.
	hostnamePattern = regexp.MustCompile(`^(?i)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$`)
	// The portable Linux user name shape (useradd's default NAME_REGEX).
	usernamePattern = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)
	// IANA zone names: "UTC", "Africa/Lagos", "America/Argentina/Buenos_Aires".
	timezonePattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$`)
	// Choice options are shown in forms and may land in files: keep them plain.
	optionPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9+._:-]{0,62}$`)
	// Database and account names that need no quoting in PostgreSQL or
	// MariaDB. 32 is MySQL's account-name limit, the tightest of them.
	identifierPattern = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,31}$`)
	// App names: they become a folder, a PM2 name and a Compose project
	// (which allows only lower-case letters, digits, - and _).
	slugPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}[a-z0-9]$`)
	// Branch names Git accepts, minus anything a shell or Git option could
	// read as syntax (git check-ref-format, narrowed).
	branchPattern = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._/-]{0,99}$`)
	// Basic-auth login names: no ':' (the htpasswd separator), nothing a
	// browser's login box would mangle.
	loginPattern = regexp.MustCompile(`^[a-z][a-z0-9_.-]{0,31}$`)
	// personPattern: a letter first, then letters, marks, spaces and . ' -,
	// so nothing in a name can break git's config syntax or a terminal.
	personPattern = regexp.MustCompile(`^\pL[\pL\pM .'-]{0,99}$`)
	// emailPattern is deliberately plain: a local part without quotes or
	// spaces, @, and a domain with a dot.
	emailPattern = regexp.MustCompile(`^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,63}$`)
)

// maxHostnames is how many extra domains one site may have; certbot and
// Let's Encrypt allow 100 names per certificate, people need a few.
const maxHostnames = 10

// maxCommandLength keeps a command to something a person can read in the
// plan; longer belongs in a script in the repository.
const maxCommandLength = 500

// maxSecretLength fits every Git host's token format with room to spare.
const maxSecretLength = 512

// maxHostnameLength is the DNS limit on a full name.
const maxHostnameLength = 253

// FieldError is one rejected input, so the form can show it under the field.
type FieldError struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// InputErrors is every rejected input of one request.
type InputErrors []FieldError

func (e InputErrors) Error() string {
	parts := make([]string, len(e))
	for i, f := range e {
		parts[i] = f.Field + ": " + f.Message
	}
	return "invalid inputs: " + strings.Join(parts, "; ")
}

// Values are resolved inputs: string, []string, int or bool by input type.
type Values map[string]any

// ResolveInputs checks the given values against the recipe's inputs and
// fills in defaults. Unknown names and missing required values are errors;
// a value is never trimmed, lower-cased or otherwise rewritten.
func (r *Recipe) ResolveInputs(given map[string]any) (Values, error) {
	var errs InputErrors
	known := map[string]bool{}
	out := Values{}
	for i := range r.Inputs {
		in := &r.Inputs[i]
		known[in.Name] = true
		raw, ok := given[in.Name]
		if !ok || raw == nil {
			raw = in.Default
		}
		if raw == nil && slices.Contains(optionalWhenEmpty, in.Type) {
			raw = ""
		}
		if raw == nil {
			errs = append(errs, FieldError{in.Name, "is required"})
			continue
		}
		v, err := in.Coerce(raw)
		if err != nil {
			errs = append(errs, FieldError{in.Name, err.Error()})
			continue
		}
		out[in.Name] = v
	}
	for name := range given {
		if !known[name] {
			errs = append(errs, FieldError{name, "isn't an input of this recipe"})
		}
	}
	if len(errs) > 0 {
		slices.SortFunc(errs, func(a, b FieldError) int { return strings.Compare(a.Field, b.Field) })
		return nil, errs
	}
	return out, nil
}

// Coerce validates one value (decoded from JSON or YAML) and returns it as
// the input type's Go value.
func (in *Input) Coerce(raw any) (any, error) {
	switch in.Type {
	case InputHostname:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		if len(s) > maxHostnameLength || !hostnamePattern.MatchString(s) {
			return nil, errors.New("must be a host name: letters, digits, dashes and dots")
		}
		return s, nil
	case InputUsername:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		if !usernamePattern.MatchString(s) {
			return nil, errors.New("must start with a lower-case letter or _, then up to 31 lower-case letters, digits, _ or -")
		}
		return s, nil
	case InputIdentifier:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		if !identifierPattern.MatchString(s) {
			return nil, errors.New("must start with a lower-case letter or _, then up to 31 lower-case letters, digits or _")
		}
		return s, nil
	case InputTimezone:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		if !timezonePattern.MatchString(s) || strings.Contains(s, "..") {
			return nil, errors.New("must be a time zone name like Africa/Lagos")
		}
		if !knownZone(s) {
			return nil, fmt.Errorf("%q is not a time zone this server knows", s)
		}
		return s, nil
	case InputChoice:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(in.Options, s) {
			return nil, fmt.Errorf("must be one of %s", strings.Join(in.Options, ", "))
		}
		return s, nil
	case InputChoices:
		list, ok := raw.([]any)
		if !ok {
			if strs, isStrs := raw.([]string); isStrs {
				list = make([]any, len(strs))
				for i, s := range strs {
					list[i] = s
				}
			} else {
				return nil, errors.New("must be a list")
			}
		}
		out := make([]string, 0, len(list))
		for _, item := range list {
			s, isStr := item.(string)
			if !isStr || !slices.Contains(in.Options, s) {
				return nil, fmt.Errorf("each item must be one of %s", strings.Join(in.Options, ", "))
			}
			if slices.Contains(out, s) {
				return nil, fmt.Errorf("%s is listed twice", s)
			}
			out = append(out, s)
		}
		return out, nil
	case InputAddress:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		if s != "" && !ValidAddress(s) {
			return nil, errors.New("must be host:port, like 10.0.0.5:8080 or backend.internal:3000")
		}
		return s, nil
	case InputPort:
		n, err := asInt(raw)
		if err != nil {
			return nil, err
		}
		if n < 1 || n > 65535 {
			return nil, errors.New("must be a port from 1 to 65535")
		}
		return n, nil
	case InputInteger:
		n, err := asInt(raw)
		if err != nil {
			return nil, err
		}
		if in.Min != nil && n < *in.Min {
			return nil, fmt.Errorf("must be at least %d", *in.Min)
		}
		if in.Max != nil && n > *in.Max {
			return nil, fmt.Errorf("must be at most %d", *in.Max)
		}
		return n, nil
	case InputBool:
		b, ok := raw.(bool)
		if !ok {
			return nil, errors.New("must be true or false")
		}
		return b, nil
	case InputPassword:
		s, err := asString(raw)
		if err != nil || s == "" {
			return s, err
		}
		n := utf8.RuneCountInString(s)
		if n < minPasswordLength || n > maxPasswordLength {
			return nil, fmt.Errorf("must be %d to %d characters", minPasswordLength, maxPasswordLength)
		}
		if !utf8.ValidString(s) || strings.IndexFunc(s, unicode.IsControl) >= 0 {
			return nil, errors.New("can't contain line breaks or control characters")
		}
		return s, nil
	case InputSSHKey:
		s, err := asString(raw)
		if err != nil || s == "" {
			return s, err
		}
		return ParseSSHKey(s)
	case InputHostnames:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		return ParseHostnames(s)
	case InputPerson:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		s = strings.TrimSpace(s)
		if s != "" && !personPattern.MatchString(s) {
			return nil, errors.New("use letters, spaces, dots, apostrophes and dashes, up to 100 characters")
		}
		return s, nil
	case InputEmail:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		s = strings.TrimSpace(s)
		if s != "" && (len(s) > maxEmailLength || !emailPattern.MatchString(s)) {
			return nil, errors.New("must be an email address like ada@example.com")
		}
		return s, nil
	case InputLogin:
		s, err := asString(raw)
		if err != nil || s == "" {
			return s, err
		}
		if !loginPattern.MatchString(s) {
			return nil, errors.New("must be 1 to 32 lower-case letters, digits, dots, dashes or underscores, starting with a letter")
		}
		return s, nil
	case InputSlug:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		if !slugPattern.MatchString(s) || strings.Contains(s, "--") {
			return nil, errors.New("must be 2 to 32 lower-case letters, digits and single dashes, starting with a letter")
		}
		return s, nil
	case InputRepo:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		if _, err := ParseRepo(s); err != nil {
			return nil, err
		}
		return s, nil
	case InputBranch:
		s, err := asString(raw)
		if err != nil {
			return nil, err
		}
		if !ValidBranch(s) {
			return nil, errors.New("must be a branch name like main or release/1.2")
		}
		return s, nil
	case InputCommand:
		s, err := asString(raw)
		if err != nil || s == "" {
			return s, err
		}
		if len(s) > maxCommandLength || !utf8.ValidString(s) || strings.IndexFunc(s, unicode.IsControl) >= 0 {
			return nil, fmt.Errorf("must be one line of up to %d characters", maxCommandLength)
		}
		if strings.TrimSpace(s) != s {
			return nil, errors.New("can't start or end with spaces")
		}
		return s, nil
	case InputSecret:
		s, err := asString(raw)
		if err != nil || s == "" {
			return s, err
		}
		if len(s) > maxSecretLength || strings.IndexFunc(s, func(r rune) bool { return r <= ' ' || r > '~' }) >= 0 {
			return nil, errors.New("must be a token: letters, digits and symbols, no spaces")
		}
		return s, nil
	}
	if v, ok, err := in.coerceTerminal(raw); ok {
		return v, err
	}
	if v, ok, err := in.coerceSite(raw); ok {
		return v, err
	}
	if v, ok, err := in.coerceSSHAccess(raw); ok {
		return v, err
	}
	return nil, fmt.Errorf("unknown input type %q", in.Type)
}

func (in *Input) validate() error {
	if !inputNamePattern.MatchString(in.Name) {
		return errors.New("name: lower-case letters, digits and _")
	}
	if in.Label == "" {
		return errors.New("label is required")
	}
	takesOptions := in.Type == InputChoice || in.Type == InputChoices
	if takesOptions && len(in.Options) == 0 {
		return errors.New("options are required")
	}
	if !takesOptions && len(in.Options) > 0 {
		return fmt.Errorf("%s inputs don't take options", in.Type)
	}
	for _, o := range in.Options {
		if !optionPattern.MatchString(o) {
			return fmt.Errorf("option %q: use lower-case letters, digits and the characters + . _ : -", o)
		}
	}
	if slices.Contains(optionalWhenEmpty, in.Type) && in.Default != nil {
		return fmt.Errorf("%s inputs can't have a default", in.Type)
	}
	if in.Type != InputInteger && (in.Min != nil || in.Max != nil) {
		return fmt.Errorf("%s inputs don't take min or max", in.Type)
	}
	if in.Default != nil {
		if _, err := in.Coerce(in.Default); err != nil {
			return fmt.Errorf("default: %w", err)
		}
	}
	// Coerce on a probe value reports unknown types without a default too.
	if _, err := in.Coerce(nil); err != nil && strings.HasPrefix(err.Error(), "unknown input type") {
		return err
	}
	return nil
}

func asString(raw any) (string, error) {
	s, ok := raw.(string)
	if !ok {
		return "", errors.New("must be text")
	}
	return s, nil
}

// asInt accepts YAML's int and JSON's float64, but only whole numbers.
func asInt(raw any) (int, error) {
	switch n := raw.(type) {
	case int:
		return n, nil
	case int64:
		if n < math.MinInt32 || n > math.MaxInt32 {
			return 0, errors.New("is out of range")
		}
		return int(n), nil
	case float64:
		if n != math.Trunc(n) || n < math.MinInt32 || n > math.MaxInt32 {
			return 0, errors.New("must be a whole number")
		}
		return int(n), nil
	}
	return 0, errors.New("must be a number")
}

// ValidBranch reports whether s is a branch name the panel will pass to Git.
func ValidBranch(s string) bool {
	return branchPattern.MatchString(s) && !strings.Contains(s, "..") && !strings.Contains(s, "//") &&
		!strings.HasSuffix(s, "/") && !strings.HasSuffix(s, ".lock") && !strings.HasSuffix(s, ".") && !strings.Contains(s, "@{")
}

// Redact returns the inputs with every password and token replaced by "", for the
// journal and anything the API returns. "" is also what ResolveInputs
// reads as "not given", so redacted inputs still plan.
func (r *Recipe) Redact(given map[string]any) map[string]any {
	out := make(map[string]any, len(given))
	for k, v := range given {
		out[k] = v
	}
	for _, in := range r.Inputs {
		if _, ok := out[in.Name]; ok && (in.Type == InputPassword || in.Type == InputSecret) {
			out[in.Name] = ""
		}
	}
	return out
}

// ValidAddress reports whether s is host:port with a host name, an IPv4
// address or a bracketed IPv6 address, and a port from 1 to 65535.
func ValidAddress(s string) bool {
	host, port, err := net.SplitHostPort(s)
	if err != nil || host == "" {
		return false
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 || strconv.Itoa(n) != port {
		return false
	}
	if ip := net.ParseIP(host); ip != nil {
		return true
	}
	return len(host) <= maxHostnameLength && hostnamePattern.MatchString(host)
}

// ParseHostnames checks a list of domain names (spaces or commas between
// them) and returns them space-separated, in the order given.
func ParseHostnames(s string) (string, error) {
	names := strings.FieldsFunc(s, func(r rune) bool { return r == ' ' || r == ',' || r == '\t' })
	if len(names) > maxHostnames {
		return "", fmt.Errorf("can list at most %d domains", maxHostnames)
	}
	for i, n := range names {
		if len(n) > maxHostnameLength || !hostnamePattern.MatchString(n) || !strings.Contains(n, ".") || strings.ToLower(n) != n {
			return "", fmt.Errorf("%q isn't a lower-case domain like shop.example.com", n)
		}
		if slices.Contains(names[:i], n) {
			return "", fmt.Errorf("%s is listed twice", n)
		}
	}
	return strings.Join(names, " "), nil
}
