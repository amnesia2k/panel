package recipes

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Repo is a parsed Git repository URL.
type Repo struct {
	// SSH is true for git@host:path and ssh:// URLs, which use a deploy
	// key; https URLs use a token, or nothing for a public repository.
	SSH  bool
	User string // the SSH user, usually "git"
	Host string
	Port int // 0 for the default
	Path string
	URL  string // as given
}

var (
	// scpLikePattern is git@github.com:owner/repo.git.
	scpLikePattern = regexp.MustCompile(`^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+):([A-Za-z0-9._~][A-Za-z0-9._~/-]*)$`)
	// repoPathPattern is a repository path on a host: owner/repo(.git),
	// group/subgroup/repo, ~user/repo.
	repoPathPattern = regexp.MustCompile(`^/[A-Za-z0-9._~][A-Za-z0-9._~/-]*$`)
	sshUserPattern  = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
)

// maxRepoURL is longer than any real repository URL.
const maxRepoURL = 300

// ParseRepo accepts git@host:path, ssh://[user@]host[:port]/path and
// https://host[:port]/path. A token inside an https URL is refused: it
// would end up in .git/config, the job log and the journal, so it goes in
// the token field instead.
func ParseRepo(s string) (Repo, error) {
	if len(s) > maxRepoURL || strings.ContainsAny(s, " \t\r\n") {
		return Repo{}, errors.New("must be a repository URL without spaces")
	}
	if m := scpLikePattern.FindStringSubmatch(s); m != nil {
		if !hostnamePattern.MatchString(m[2]) || strings.Contains(m[3], "..") {
			return Repo{}, errors.New("isn't a repository address Git can use")
		}
		return Repo{SSH: true, User: m[1], Host: strings.ToLower(m[2]), Path: m[3], URL: s}, nil
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "ssh" && u.Scheme != "https") {
		return Repo{}, errors.New("must start with git@, ssh:// or https://, like git@github.com:you/app.git")
	}
	host := u.Hostname()
	if !hostnamePattern.MatchString(host) || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" ||
		!repoPathPattern.MatchString(u.Path) || strings.Contains(u.Path, "..") {
		return Repo{}, errors.New("isn't a repository address Git can use")
	}
	r := Repo{SSH: u.Scheme == "ssh", Host: strings.ToLower(host), Path: strings.TrimPrefix(u.Path, "/"), URL: s}
	if p := u.Port(); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || n > 65535 {
			return Repo{}, errors.New("has a bad port")
		}
		r.Port = n
	}
	if u.User != nil {
		if !r.SSH {
			return Repo{}, errors.New("has a user name or token in it: remove it and put the token in the token field")
		}
		if _, hasPassword := u.User.Password(); hasPassword || !sshUserPattern.MatchString(u.User.Username()) {
			return Repo{}, errors.New("has a password in it: SSH repositories use a deploy key")
		}
		r.User = u.User.Username()
	}
	return r, nil
}

// KnownHostsName is how known_hosts names the host: [host]:port when the
// port isn't SSH's own.
func (r Repo) KnownHostsName() string {
	if r.Port == 0 || r.Port == 22 {
		return r.Host
	}
	return "[" + r.Host + "]:" + strconv.Itoa(r.Port)
}

// Provider is "github", "gitlab", "bitbucket" or "" for any other host, to
// show the right steps for adding a deploy key or making a token.
func (r Repo) Provider() string {
	switch r.Host {
	case "github.com":
		return "github"
	case "gitlab.com":
		return "gitlab"
	case "bitbucket.org":
		return "bitbucket"
	}
	return ""
}

// DeployKeysURL is the page where the deploy key goes, when the host is
// one the panel knows ("" otherwise).
func (r Repo) DeployKeysURL() string {
	repo := strings.TrimSuffix(r.Path, ".git")
	switch r.Provider() {
	case "github":
		return "https://github.com/" + repo + "/settings/keys/new"
	case "gitlab":
		return "https://gitlab.com/" + repo + "/-/settings/repository#js-deploy-keys-settings"
	case "bitbucket":
		return "https://bitbucket.org/" + repo + "/admin/access-keys/"
	}
	return ""
}

// pinnedHostKeys are the big hosts' published ed25519 host keys, built into
// the helper so the first connection can't be intercepted (trust on first
// use is exactly when a man in the middle wins). Their fingerprints are
// tested against the ones each host publishes:
//   - https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints
//   - https://docs.gitlab.com/ee/user/gitlab_com/#ssh-host-keys-fingerprints
//   - https://support.atlassian.com/bitbucket-cloud/docs/configure-ssh-and-two-step-verification/
var pinnedHostKeys = map[string]string{
	"github.com":    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl",
	"gitlab.com":    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAfuCHKVTjquxvt6CM6tdG4SLp1Btn/nOeHHE5UOzRdf",
	"bitbucket.org": "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIazEu89wgQZ4bqs3d63QSMzYVa0MuJ2e2gKTKqu+UUO",
}

// PinnedHostKey is the built-in known_hosts line for the repo's host, ""
// for hosts the panel doesn't know (the person confirms those).
func (r Repo) PinnedHostKey() string {
	key, ok := pinnedHostKeys[r.Host]
	if !ok || r.KnownHostsName() != r.Host {
		return ""
	}
	return r.Host + " " + key
}

// KeyFingerprint is OpenSSH's SHA256 fingerprint of "type base64" (what
// ssh-keygen -lf prints and Git hosts publish).
func KeyFingerprint(key string) (string, error) {
	fields := strings.Fields(key)
	if len(fields) < 2 {
		return "", errors.New("not a public key")
	}
	blob, err := base64.StdEncoding.DecodeString(fields[1])
	if err != nil {
		return "", errors.New("not a public key")
	}
	sum := sha256.Sum256(blob)
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:]), nil
}

// The files one app's Git access uses, all in the app account's home and
// owned by it: the account runs git, so it must read them, and root never
// runs git in a folder a user controls (a repository's config can run
// commands).
func gitKeyPath(home, app string) string     { return home + "/.ssh/panel_" + app }
func gitKnownHosts(home string) string       { return home + "/.ssh/panel_known_hosts" }
func gitCredentials(home, app string) string { return home + "/.config/panel/git-" + app }

// gitSSHConnectTimeout gives up on a host that doesn't answer.
const gitSSHConnectTimeout = 15

// GitEnv is the environment git runs with for one app: its own key and
// known hosts only, never a prompt (nobody can answer one), and for https
// its own stored token. Passed as variables, not arguments, so nothing
// here is parsed by a shell.
func GitEnv(home, app string, r Repo) []string {
	env := []string{"GIT_TERMINAL_PROMPT=0", "GIT_ASKPASS=/bin/false", "SSH_ASKPASS=/bin/false"}
	if r.SSH {
		env = append(env, "GIT_SSH_COMMAND=ssh -i "+gitKeyPath(home, app)+" -o IdentitiesOnly=yes -o BatchMode=yes"+
			" -o StrictHostKeyChecking=yes -o UserKnownHostsFile="+gitKnownHosts(home)+
			" -o ConnectTimeout="+strconv.Itoa(gitSSHConnectTimeout))
		return env
	}
	// An empty helper first clears any the account set up for itself.
	return append(env, "GIT_CONFIG_COUNT=2",
		"GIT_CONFIG_KEY_0=credential.helper", "GIT_CONFIG_VALUE_0=",
		"GIT_CONFIG_KEY_1=credential.helper", "GIT_CONFIG_VALUE_1=store --file="+gitCredentials(home, app))
}

// tokenHelper is a credential helper that answers with the token from the
// environment. Git asks helpers over their stdin, so the token can't come
// from there; it comes from a variable only this process tree can read.
const tokenHelper = `!f() { test "$1" = get && echo username=x-access-token && echo "password=${PANEL_GIT_TOKEN}"; }; f` // #nosec G101 -- reads the token from the environment at run time; no credential is in the code

// GitWithToken builds a git run for a token that isn't stored yet (the
// access test, a plan before the token is saved): bash reads the token from
// stdin into the variable tokenHelper reads, so it is never in an argument
// list (which every user can see in ps). With no token it is a plain run.
func GitWithToken(home, app string, r Repo, token string, args ...string) (env, argv []string, stdin []byte) {
	env = GitEnv(home, app, r)
	argv = append([]string{gitBin}, args...)
	if token == "" || r.SSH {
		return env, argv, nil
	}
	env = append(slices.Clone(env[:3]), "GIT_CONFIG_COUNT=2",
		"GIT_CONFIG_KEY_0=credential.helper", "GIT_CONFIG_VALUE_0=",
		"GIT_CONFIG_KEY_1=credential.helper", "GIT_CONFIG_VALUE_1="+tokenHelper)
	argv = append([]string{bashBin, "-c", `IFS= read -r PANEL_GIT_TOKEN && export PANEL_GIT_TOKEN && exec "$0" "$@"`}, argv...)
	return env, argv, []byte(token + "\n")
}

// CredentialLine is the line git's store helper reads for a token. GitHub,
// GitLab and Bitbucket all take any user name with a token as password.
func CredentialLine(r Repo, token string) string {
	host := r.Host
	if r.Port != 0 {
		host += ":" + strconv.Itoa(r.Port)
	}
	return fmt.Sprintf("https://%s:%s@%s\n", url.PathEscape("x-access-token"), url.PathEscape(token), host)
}

// GitAccessHint turns what git printed into what to do about it.
func GitAccessHint(r Repo, output string) string {
	o := strings.ToLower(output)
	switch {
	case strings.Contains(o, "host key verification failed"), strings.Contains(o, "no ed25519 host key is known"),
		strings.Contains(o, "remote host identification has changed"):
		return "The server's identity for " + r.Host + " isn't confirmed yet. Confirm its host key first."
	case strings.Contains(o, "permission denied (publickey)"), strings.Contains(o, "access denied"),
		strings.Contains(o, "repository not found") && r.SSH, strings.Contains(o, "could not read from remote repository"):
		return "The repository refused the deploy key. Check it was added to this repository (not to another one), then try again."
	case strings.Contains(o, "authentication failed"), strings.Contains(o, "could not read username"),
		strings.Contains(o, "terminal prompts disabled"):
		return "The repository needs a token: it is private, or the token given is wrong or expired."
	case strings.Contains(o, "repository not found"), strings.Contains(o, "not found"):
		return "There is no repository at that address, or it is private and needs a token."
	case strings.Contains(o, "could not resolve hostname"), strings.Contains(o, "could not resolve host"):
		return "This server can't find " + r.Host + ". Check the address, and the server's DNS."
	case strings.Contains(o, "timed out"), strings.Contains(o, "connection refused"):
		return "This server can't reach " + r.Host + ". A firewall may be blocking outgoing connections."
	}
	return ""
}
