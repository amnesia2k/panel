package recipes

import (
	"slices"
	"strings"
	"testing"
)

// The fingerprints GitHub, GitLab and Bitbucket publish for their ed25519
// host keys (see pinnedHostKeys). A typo in a pinned key fails here.
var publishedFingerprints = map[string]string{
	"github.com":    "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU",
	"gitlab.com":    "SHA256:eUXGGm1YGsMAS7vkcx6JOJdOGHPem5gQp4taiCfCLB8",
	"bitbucket.org": "SHA256:ybgmFkzwOSotHTHLJgHO0QN8L0xErw6vd0VhFA9m3SM",
}

func TestPinnedHostKeysMatchPublishedFingerprints(t *testing.T) {
	for host, key := range pinnedHostKeys {
		got, err := KeyFingerprint(key)
		if err != nil || got != publishedFingerprints[host] {
			t.Errorf("%s: fingerprint %s (%v), published %s", host, got, err, publishedFingerprints[host])
		}
	}
}

func TestParseRepo(t *testing.T) {
	good := map[string]Repo{
		"git@github.com:acme/shop.git":                {SSH: true, User: "git", Host: "github.com", Path: "acme/shop.git"},
		"ssh://git@git.example.com:2222/team/app.git": {SSH: true, User: "git", Host: "git.example.com", Port: 2222, Path: "team/app.git"},
		"https://gitlab.com/group/sub/app":            {Host: "gitlab.com", Path: "group/sub/app"},
	}
	for in, want := range good {
		got, err := ParseRepo(in)
		want.URL = in
		if err != nil || got != want {
			t.Errorf("%s: got %+v, %v", in, got, err)
		}
	}
	for _, bad := range []string{
		"http://github.com/a/b", "https://user:tok@github.com/a/b", "git@github.com:-oProxyCommand=x", "file:///etc",
		"git@github.com:a/../b", "https://github.com/a/b?x=1", "--upload-pack=x", "git@github.com:a b", "ext::sh -c x",
	} {
		if _, err := ParseRepo(bad); err == nil {
			t.Errorf("%s was accepted", bad)
		}
	}
}

func TestGitEnvUsesTheAppsOwnKeyOrToken(t *testing.T) {
	r, _ := ParseRepo("git@github.com:acme/shop.git")
	env := strings.Join(GitEnv("/home/deploy", "shop", r), "\n")
	for _, want := range []string{"-i /home/deploy/.ssh/panel_shop", "StrictHostKeyChecking=yes", "UserKnownHostsFile=/home/deploy/.ssh/panel_known_hosts", "GIT_TERMINAL_PROMPT=0"} {
		if !strings.Contains(env, want) {
			t.Errorf("missing %s in %s", want, env)
		}
	}
	h, _ := ParseRepo("https://github.com/acme/shop")
	if env := GitEnv("/home/deploy", "shop", h); !slices.Contains(env, "GIT_CONFIG_VALUE_1=store --file=/home/deploy/.config/panel/git-shop") {
		t.Errorf("https env: %v", env)
	}
	if got := CredentialLine(h, "ghp_abc"); got != "https://x-access-token:ghp_abc@github.com\n" {
		t.Errorf("credential line %q", got)
	}
	if r.PinnedHostKey() == "" || (Repo{Host: "github.com", Port: 2222}).PinnedHostKey() != "" {
		t.Error("pinning by host and port")
	}
}

func TestValidBranch(t *testing.T) {
	for _, ok := range []string{"main", "release/1.2", "feat_x-y"} {
		if !ValidBranch(ok) {
			t.Errorf("%s refused", ok)
		}
	}
	for _, bad := range []string{"-x", "a..b", "a/", "x.lock", "a b", "@{u}", "/a", ""} {
		if ValidBranch(bad) {
			t.Errorf("%s accepted", bad)
		}
	}
}
