package recipes

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strings"
	"time"

	"panel/helper/internal/execx"
)

// SSH access (PLAN.md 5.10): removing one key from an account, and password
// login per account in PanelUsersFile. Both read the account's
// authorized_keys and the journal's key logins first, so neither can leave
// someone locked out by accident.

const (
	// StepSSHKeyRemove removes one key, by fingerprint, from an account's
	// authorized_keys. Every other line stays byte for byte; the file is
	// backed up first.
	StepSSHKeyRemove StepKind = "ssh.keyRemove"
	// StepSSHUserPasswordAuth sets password login for one account in
	// PanelUsersFile, then checks sshd -t, reloads ssh and checks the result
	// with sshd -T -C (ssh.accessCheck).
	StepSSHUserPasswordAuth StepKind = "ssh.userPasswordAuth"
	// StepSSHAccessCheck asks sshd -T -C for each account it lists and fails
	// the job (so the file is restored and ssh reloads) on any answer that
	// isn't the one planned. Planned by ssh.userPasswordAuth only.
	StepSSHAccessCheck StepKind = "ssh.accessCheck"
)

// The input types of these steps.
const (
	// InputFingerprint is a key's SHA256 fingerprint, as ssh-keygen -lf
	// prints it.
	InputFingerprint InputType = "fingerprint"
	// InputConfirm is a typed confirmation: the account's name, typed out
	// before something that could cut it off. Empty means not given.
	InputConfirm InputType = "confirm"
)

// sshAccessFields are what each step takes; settings name its inputs.
var sshAccessFields = map[StepKind][]string{
	StepSSHKeyRemove:        {"user", "settings"},
	StepSSHUserPasswordAuth: {"user", "settings"},
}

// sshAccessSettings: each step's settings and the input type each takes.
var sshAccessSettings = map[StepKind]map[string]InputType{
	StepSSHKeyRemove:        {"fingerprint": InputFingerprint, "confirm": InputConfirm, "allow_passwords": InputBool},
	StepSSHUserPasswordAuth: {"choice": InputChoice, "confirm": InputConfirm},
}

func init() {
	maps.Copy(allowedFields, sshAccessFields)
	optionalWhenEmpty = append(optionalWhenEmpty, InputConfirm)
}

func isSSHAccessStep(k StepKind) bool { _, ok := sshAccessFields[k]; return ok }

func validateSSHAccess(s Step, inputs map[string]*Input) error {
	if err := requireRef("user", s.User, inputs, InputUsername); err != nil {
		return err
	}
	want := sshAccessSettings[s.Kind]
	for key := range s.Settings {
		if _, ok := want[key]; !ok {
			return fmt.Errorf("settings: %s doesn't take %q", s.Kind, key)
		}
	}
	for _, key := range slices.Sorted(maps.Keys(want)) {
		if err := requireRef("settings."+key, s.Settings[key], inputs, want[key]); err != nil {
			return err
		}
	}
	if s.Kind == StepSSHUserPasswordAuth {
		for _, o := range inputs[refName(s.Settings["choice"])].Options {
			if !slices.Contains(passwordLoginChoices, o) {
				return fmt.Errorf("settings: choice: %q isn't one of %s", o, strings.Join(passwordLoginChoices, ", "))
			}
		}
	}
	return nil
}

// coerceSSHAccess validates the inputs of these steps; ok is false for
// other types.
func (in *Input) coerceSSHAccess(raw any) (any, bool, error) {
	switch in.Type {
	case InputFingerprint:
		s, err := asString(raw)
		if err != nil {
			return nil, true, err
		}
		if !fingerprintPattern.MatchString(s) {
			return nil, true, errors.New("must be a key fingerprint like SHA256: and 43 letters, digits, + or /")
		}
		return s, true, nil
	case InputConfirm:
		if raw == nil {
			return "", true, nil
		}
		s, err := asString(raw)
		if err != nil || s == "" {
			return s, true, err
		}
		if !usernamePattern.MatchString(s) {
			return nil, true, errors.New("type the account's name exactly")
		}
		return s, true, nil
	}
	return nil, false, nil
}

func (pl *planner) stepSSHAccess(s Step) (bool, error) {
	switch s.Kind {
	case StepSSHKeyRemove:
		return true, pl.sshKeyRemove(s)
	case StepSSHUserPasswordAuth:
		return true, pl.sshUserPasswordAuth(s)
	}
	return false, nil
}

// accountKeys is one account's authorized_keys as the planner read it.
type accountKeys struct {
	Path    string
	Content string
	Mode    string
	Exists  bool
	Keys    []AuthorizedKey
}

// readAccountKeys finds a person's account and reads its authorized_keys.
// field names the input to blame for a wrong account.
func (pl *planner) readAccountKeys(user, field string) (accountKeys, error) {
	info, err := pl.probe.User(pl.ctx, user)
	if err != nil {
		return accountKeys{}, err
	}
	if info.System {
		return accountKeys{}, systemAccount(field, user)
	}
	if !info.Exists {
		return accountKeys{}, InputErrors{{Field: refName(field), Message: "There is no user named " + user}}
	}
	if info.Home == "" || info.Home == "/" || !strings.HasPrefix(info.Home, "/") {
		return accountKeys{}, &BlockedError{Reason: user + " has no home folder to keep SSH keys in."}
	}
	out := accountKeys{Path: strings.TrimRight(info.Home, "/") + "/.ssh/authorized_keys"}
	content, mode, exists, err := pl.probe.ReadFile(pl.ctx, out.Path)
	if err != nil {
		return out, err
	}
	out.Content, out.Exists, out.Mode = string(content), exists, modeString(mode)
	out.Keys = ParseAuthorizedKeys(out.Content)
	return out, nil
}

func (pl *planner) sshKeyRemove(s Step) error {
	user := pl.values[refName(s.User)].(string)
	fingerprint := pl.settingString(s, "fingerprint")
	confirm := pl.settingString(s, "confirm")
	allowPasswords, _ := pl.setting(s, "allow_passwords").(bool)

	ak, err := pl.readAccountKeys(user, s.User)
	if err != nil {
		return err
	}
	var removing []AuthorizedKey
	for _, k := range ak.Keys {
		if k.Fingerprint == fingerprint {
			removing = append(removing, k)
		}
	}
	if len(removing) == 0 {
		pl.unchanged("No key with the fingerprint " + fingerprint + " can log in as " + user)
		return nil
	}
	if allowPasswords {
		if err := pl.planPasswordLogin(user, PasswordLoginAllowed, "", s.User, s.Settings["confirm"]); err != nil {
			return err
		}
	}

	added, err := pl.probe.PanelAddedKeys(pl.ctx, user)
	if err != nil {
		return err
	}
	byPanel := slices.ContainsFunc(removing, func(k AuthorizedKey) bool { return slices.Contains(added, k.ID) })
	if !byPanel && confirm != user {
		return InputErrors{{Field: refName(s.Settings["confirm"]), Message: "Panel didn't add this key, so someone put it there on purpose. Type " + user + " to remove it anyway."}}
	}

	// Never nil: lastAdminGuard reads nil as "the keys don't change".
	kept := slices.DeleteFunc(slices.Clone(ak.Keys), func(k AuthorizedKey) bool { return k.Fingerprint == fingerprint })
	if kept == nil {
		kept = []AuthorizedKey{}
	}
	passwordAfter := pl.passwordAllowedHere(user)
	if !passwordAfter {
		if passwordAfter, err = pl.passwordLoginInForce(user); err != nil {
			return err
		}
	}
	if len(kept) == 0 && !passwordAfter {
		return &BlockedError{Reason: "This is the last key that can log in as " + user + ", and password login is off for " + user +
			". Removing it would leave nobody able to SSH in as " + user + ". Add another key first, or turn password login on for " + user + " in the same change."}
	}
	if err := pl.lastAdminGuard(user, passwordAfter, kept); err != nil {
		return err
	}

	if err := pl.warnRecentUse(user, fingerprint); err != nil {
		return err
	}
	content, _ := WithoutKeyLines(ak.Content, fingerprint)
	prev := ak.Content
	label := removing[0].Comment
	if label == "" {
		label = "no label"
	}
	pl.change(Change{Kind: StepSSHKeyRemove, User: user, Path: ak.Path, Content: content, Previous: &prev, Mode: ak.Mode,
		Summary: fmt.Sprintf("Remove the key %s (%s, %s) from %s, after a backup. Every other line stays as it is.",
			fingerprint, removing[0].Type, label, ak.Path)})
	return nil
}

// warnRecentUse warns before removing a key someone logged in with today.
func (pl *planner) warnRecentUse(user, fingerprint string) error {
	logins, err := pl.probe.KeyLoginsOf(pl.ctx, user, time.Now().Add(-sshKeyRecentUse))
	if errors.Is(err, execx.ErrTimedOut) {
		return nil
	}
	if err != nil {
		return err
	}
	for i := len(logins) - 1; i >= 0; i-- {
		if l := logins[i]; l.Fingerprint == fingerprint {
			when := "in the last 24 hours"
			if !l.At.IsZero() {
				when = "at " + l.At.Local().Format("15:04")
			}
			from := ""
			if l.From != "" {
				from = " from " + l.From
			}
			pl.warn("Someone logged in as " + user + " with this key " + when + from + ". Once it is removed, that computer can't log in with it.")
			return nil
		}
	}
	return nil
}

// passwordAllowedHere reports an earlier change of this plan that turns
// password login on for user.
func (pl *planner) passwordAllowedHere(user string) bool {
	return slices.ContainsFunc(pl.plan.Changes, func(c Change) bool {
		return c.Kind == StepSSHAccessCheck && c.Settings[user] == "yes"
	})
}

// passwordLoginInForce is sshd's own answer for user.
func (pl *planner) passwordLoginInForce(user string) (bool, error) {
	eff, err := pl.probe.SSHEffective(pl.ctx, user)
	if errors.Is(err, ErrNoSSHD) {
		return false, &BlockedError{Reason: "The OpenSSH server isn't installed."}
	}
	if err != nil {
		return false, err
	}
	return eff.Get("passwordauthentication") == "yes", nil
}

func (pl *planner) sshUserPasswordAuth(s Step) error {
	user := pl.values[refName(s.User)].(string)
	return pl.planPasswordLogin(user, pl.settingString(s, "choice"), pl.settingString(s, "confirm"), s.User, s.Settings["confirm"])
}

// sshUnlistedCheck is the account name sshd -T -C is asked about to prove
// the file changed nothing for accounts it doesn't list. No account needs
// to exist for sshd -T -C to answer.
const sshUnlistedCheck = "panel-unlisted"

// planPasswordLogin plans one account's choice. ssh.keyRemove plans it
// first when it turns password login on in the same change.
func (pl *planner) planPasswordLogin(user, choice, confirm, userField, confirmField string) error {
	ak, err := pl.readAccountKeys(user, userField)
	if err != nil {
		return err
	}
	global, err := pl.probe.SSHEffective(pl.ctx, "")
	if errors.Is(err, ErrNoSSHD) {
		return &BlockedError{Reason: "The OpenSSH server isn't installed."}
	}
	if err != nil {
		return err
	}
	serverDefault := global.Get("passwordauthentication") == "yes"

	current, mode, exists, err := pl.probe.ReadFile(pl.ctx, PanelUsersFile)
	if err != nil {
		return err
	}
	if exists && !strings.Contains(firstLine(string(current)), "Managed by Panel (recipe ") {
		return &BlockedError{Reason: PanelUsersFile + " wasn't written by the panel, so it is left alone. Move it away to set password login per account here."}
	}
	choices := ParsePanelUsers(string(current))
	before := choices[user]
	if before == "" {
		before = PasswordLoginDefault
	}
	if before == choice {
		pl.unchanged("Password login for " + user + " is already " + choiceWords(choice, serverDefault))
		return nil
	}

	blocks, err := ReadMatchBlocks(pl.ctx, pl.probe)
	if err != nil {
		return err
	}
	if rule := WinningRule(blocks, user); rule != "" {
		return &BlockedError{Reason: "Another SSH setting decides password login for " + user + ": " + rule +
			". sshd uses the first matching rule, so a choice here wouldn't change anything. Change it in that file, or remove that rule, then plan again."}
	}
	if DependsOnPlace(blocks) {
		pl.warn("Some SSH settings depend on where you connect from (Match Address or Match Host), so password login for " + user + " can differ by address.")
	}

	after := maps.Clone(choices)
	if choice == PasswordLoginDefault {
		delete(after, user)
	} else {
		after[user] = choice
	}
	allowedAfter := choice == PasswordLoginAllowed || (choice == PasswordLoginDefault && serverDefault)
	allowedBefore, err := pl.passwordLoginInForce(user)
	if err != nil {
		return err
	}

	if !allowedAfter && allowedBefore {
		if err := pl.canTurnPasswordsOff(user, ak, confirm, confirmField); err != nil {
			return err
		}
	}
	if allowedAfter && !allowedBefore {
		if err := pl.canTurnPasswordsOn(user); err != nil {
			return err
		}
	}
	if !allowedAfter {
		if err := pl.lastAdminGuard(user, allowedAfter, nil); err != nil {
			return err
		}
	}

	if len(after) == 0 {
		prev := string(current)
		pl.change(Change{Kind: StepFileRemove, Path: PanelUsersFile, Previous: &prev, Mode: modeString(mode),
			Summary: "Delete " + PanelUsersFile + ": no account has its own choice any more"})
	} else if err := planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: PanelUsersFile, Mode: defaultFileMode},
		FileContent(sshUsersRecipe, Step{}, RenderPanelUsers(after)), pl.probe); err != nil {
		return err
	}
	pl.change(Change{Kind: StepServiceReload, Unit: sshUnit,
		Summary: "Check the settings with sshd -t, then reload ssh (open sessions stay connected)"})

	expect, err := pl.accessExpectations(user, allowedAfter, after)
	if err != nil {
		return err
	}
	pl.change(Change{Kind: StepSSHAccessCheck, Settings: expect,
		Summary: "Ask sshd -T for each account in the file and one that isn't, and put the previous file back if any answer is wrong"})
	if choice == PasswordLoginAllowed && !serverDefault {
		pl.unchanged("The server's own setting stays off: only " + user + " may log in with a password")
	}
	return nil
}

// accessExpectations is what sshd -T -C must answer after the change:
// the account changed as planned, every other account in the file and one
// that isn't in it as they are now.
func (pl *planner) accessExpectations(user string, allowedAfter bool, after map[string]string) (map[string]string, error) {
	yesNo := func(b bool) string {
		if b {
			return "yes"
		}
		return "no"
	}
	expect := map[string]string{user: yesNo(allowedAfter)}
	for _, u := range slices.Sorted(maps.Keys(after)) {
		if u == user {
			continue
		}
		now, err := pl.passwordLoginInForce(u)
		if err != nil {
			return nil, err
		}
		expect[u] = yesNo(now)
	}
	now, err := pl.passwordLoginInForce(sshUnlistedCheck)
	if err != nil {
		return nil, err
	}
	expect[sshUnlistedCheck] = yesNo(now)
	return expect, nil
}

func choiceWords(choice string, serverDefault bool) string {
	switch choice {
	case PasswordLoginAllowed:
		return "allowed"
	case PasswordLoginNotAllowed:
		return "not allowed"
	}
	if serverDefault {
		return "the server default (allowed)"
	}
	return "the server default (not allowed)"
}

// canTurnPasswordsOff: an account needs a key to log in without its
// password. An admin's key must also be proven: a key login with one of its
// keys in the last 7 days. A non-admin with no key at all (a deploy account
// nobody logs in to) may be closed off on purpose, with typed confirmation.
func (pl *planner) canTurnPasswordsOff(user string, ak accountKeys, confirm, confirmField string) error {
	admins, err := pl.probe.AdminUsers(pl.ctx)
	if err != nil {
		return err
	}
	admin := slices.Contains(admins, user)
	if len(ak.Keys) == 0 {
		if admin {
			return &BlockedError{Reason: user + " is an admin with no SSH key, so turning password login off would lock " + user +
				" out of SSH. Add a key first (SSH access), log in with it once, then come back."}
		}
		if confirm != user {
			return InputErrors{{Field: refName(confirmField), Message: user + " has no SSH key, so nobody can SSH in as " + user +
				" until a key is added. Type " + user + " to confirm."}}
		}
		pl.warn("Nobody can SSH in as " + user + " until a key is added.")
		return nil
	}
	if !admin {
		pl.unchanged(fmt.Sprintf("%s has %d SSH key(s) to log in with", user, len(ak.Keys)))
		return nil
	}
	ok, err := pl.keyLoginProven(user, ak.Keys)
	if err != nil {
		return err
	}
	if !ok {
		return &BlockedError{Reason: "Nobody has logged in as " + user + " with one of its keys in the last 7 days. " +
			"Log in once with your key (ssh " + user + "@<this server>), then plan again: turning passwords off before a key works would lock you out."}
	}
	pl.unchanged(user + " has logged in with one of its keys in the last 7 days, so keys work")
	return nil
}

// keyLoginProven reports a key login by user, in the last 7 days, with one
// of keys. The journal is read newest first and has a time limit: running
// out means no such login was found, the safe answer.
func (pl *planner) keyLoginProven(user string, keys []AuthorizedKey) (bool, error) {
	logins, err := pl.probe.KeyLoginsOf(pl.ctx, user, time.Now().Add(-sshLoginRecent))
	if errors.Is(err, execx.ErrTimedOut) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for _, l := range logins {
		if slices.ContainsFunc(keys, func(k AuthorizedKey) bool { return k.Fingerprint == l.Fingerprint }) {
			return true, nil
		}
	}
	return false, nil
}

// canTurnPasswordsOn: allowing password login is only useful with a
// password PAM accepts. The protections are listed, and missing ones named.
func (pl *planner) canTurnPasswordsOn(user string) error {
	usable, err := pl.probe.PasswordUsable(pl.ctx, user)
	if err != nil {
		return err
	}
	if !usable {
		return &BlockedError{Reason: user + " has no password it can log in with (it is locked or empty), so allowing password login wouldn't let anyone in. " +
			"Set a password for " + user + " first (Settings › Other accounts), then come back."}
	}
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if installed["fail2ban"] {
		pl.unchanged("fail2ban bans addresses that keep guessing SSH passwords")
	} else {
		pl.warn("fail2ban isn't installed. Bots guess SSH passwords all day: set up \"Block repeated login failures\" (fail2ban) as well.")
	}
	fw, err := pl.probe.Firewall(pl.ctx)
	if err != nil {
		return err
	}
	ports, err := pl.portRules([]string{"ssh"})
	if err != nil {
		return err
	}
	limited := len(ports) > 0 && fw.Active && !slices.ContainsFunc(ports, func(p string) bool { return ruleFor(fw.Rules, p) != "limit" })
	if limited {
		pl.unchanged("The firewall rate-limits new SSH connections (ufw limit)")
	} else {
		pl.warn("The firewall doesn't rate-limit SSH (ufw limit). Set up the Firewall recipe with SSH rate-limited to slow down password guessing.")
	}
	pl.warn("Use a long password for " + user + ": anyone on the internet can try to guess it.")
	return nil
}

// lastAdminGuard refuses a change after which no admin could log in over
// SSH (with a password that is allowed and usable, or with a key that has
// logged in in the last 7 days) when one could before. target is the
// account changing; passwordAfter its password login after the change;
// keysAfter its keys after, nil for unchanged.
func (pl *planner) lastAdminGuard(target string, passwordAfter bool, keysAfter []AuthorizedKey) error {
	admins, err := pl.probe.AdminUsers(pl.ctx)
	if err != nil || !slices.Contains(admins, target) {
		return err
	}
	canNow := map[string]bool{}
	for _, a := range admins {
		ak, err := pl.readAccountKeys(a, "")
		if err != nil {
			var input InputErrors
			var blocked *BlockedError
			if errors.As(err, &input) || errors.As(err, &blocked) {
				continue
			}
			return err
		}
		password, err := pl.passwordLoginInForce(a)
		if err != nil {
			return err
		}
		can, err := pl.canSSH(a, password, ak.Keys)
		if err != nil {
			return err
		}
		canNow[a] = can
		if a != target && can {
			return nil
		}
	}
	if !canNow[target] {
		return nil
	}
	keys := keysAfter
	if keys == nil {
		ak, err := pl.readAccountKeys(target, "")
		if err != nil {
			return err
		}
		keys = ak.Keys
	}
	can, err := pl.canSSH(target, passwordAfter, keys)
	if err != nil || can {
		return err
	}
	return &BlockedError{Reason: "After this, no admin could log in over SSH: " + target +
		" is the only admin who can now, and this change takes that away. Give another admin a working key or password login first."}
}

func (pl *planner) canSSH(user string, password bool, keys []AuthorizedKey) (bool, error) {
	if password {
		usable, err := pl.probe.PasswordUsable(pl.ctx, user)
		if err != nil || usable {
			return usable, err
		}
	}
	if len(keys) == 0 {
		return false, nil
	}
	return pl.keyLoginProven(user, keys)
}

// passwordsOffWarning names the accounts that keep password login when
// ssh-hardening turns it off for the server: their Match block wins.
func (pl *planner) passwordsOffWarning() error {
	content, _, exists, err := pl.probe.ReadFile(pl.ctx, PanelUsersFile)
	if err != nil || !exists {
		return err
	}
	var allowed []string
	for u, c := range ParsePanelUsers(string(content)) {
		if c == PasswordLoginAllowed {
			allowed = append(allowed, u)
		}
	}
	if len(allowed) > 0 {
		slices.Sort(allowed)
		pl.warn("Password login stays allowed for " + strings.Join(allowed, ", ") +
			": SSH access sets it per account, and that wins over this switch. Change it there if you mean to close it too.")
	}
	return nil
}

// sshPasswordsFile is ssh-hardening's server-wide switch.
const sshPasswordsFile = "/etc/ssh/sshd_config.d/10-panel-passwords.conf" // #nosec G101 -- a file path, not a credential

// applySSHAccess applies the kinds stepSSHAccess plans.
func (a *Applier) applySSHAccess(ctx context.Context, c Change, out io.Writer) (Undo, bool, error) {
	switch c.Kind {
	case StepSSHKeyRemove:
		undo, err := a.writeFile(ctx, c, c.User, out)
		return undo, true, err
	case StepSSHAccessCheck:
		return Undo{Kind: undoNone, Summary: "A check changes nothing"}, true, a.checkSSHAccess(ctx, c, out)
	}
	return Undo{}, false, nil
}

// checkSSHAccess asks sshd what it now does for each account.
func (a *Applier) checkSSHAccess(ctx context.Context, c Change, out io.Writer) error {
	for _, user := range slices.Sorted(maps.Keys(c.Settings)) {
		eff, err := a.Probe.SSHEffective(ctx, user)
		if err != nil {
			return fmt.Errorf("sshd -T for %s: %w", user, err)
		}
		got := eff.Get("passwordauthentication")
		_, _ = fmt.Fprintf(out, "sshd -T -C user=%s: passwordauthentication %s\n", user, got)
		if got != c.Settings[user] {
			return fmt.Errorf("sshd says password login for %s is %q, but %q was planned; the previous settings are put back", user, got, c.Settings[user])
		}
	}
	return nil
}
