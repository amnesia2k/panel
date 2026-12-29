// Package explorer is the file explorer (PLAN.md 5.11): the whole server,
// browsed and changed the way cd, ls -la, cp, mv, rm and chmod see it.
//
// Every call runs as the logged-in account by default: the helper switches
// its filesystem identity (uid, gid and groups) on one locked thread
// (beneath.As), so the kernel makes each permission decision exactly as it
// would over SSH. Admins can switch on View as root (files.rootOn: the
// password again, 15 minutes, audited), and root logged in to the panel is
// root. Panel's own secrets are never read, even as root; files that
// usually hold secrets need the password again and every read of one is
// audited; system paths need their name typed before a change; and saving
// an Nginx or SSH config file runs nginx -t or sshd -t first.
//
// The app-folder browser and code editor (package files) keep their own
// methods; saving inside an app folder from here still happens as the
// folder's owner, as there.
package explorer

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os/user"
	"strconv"
	"sync"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Limits shared by the explorer's calls.
const (
	// maxNames is how many names of one folder are read: /usr/lib holds a
	// few thousand, a cache folder can hold millions.
	maxNames = 100_000
	// maxRead is how much of a file is shown, as in the app browser.
	maxRead = 1 << 20
	// maxImage is the largest image sent to be drawn.
	maxImage = 4 << 20
	// binarySniff is how much is checked for NUL bytes, as git does.
	binarySniff = 8000
	// maxBackup is the largest file deleted with a backup kept.
	maxBackup = 10 << 20
	// maxBackups are kept per file, newest first.
	maxBackups = 10
	// RootWindow is how long View as root stays on (PLAN.md 5.11.2).
	RootWindow = 15 * time.Minute
	// DefaultUploadMax is the upload limit when none is set (the config's
	// [files] upload_max_mb default): 1 GiB.
	DefaultUploadMax = 1 << 30
)

// Account is a Linux account as the explorer acts with it.
type Account struct {
	Name     string
	UID, GID uint32
	Groups   []uint32
	Home     string
}

// Service serves the files.* explorer methods.
type Service struct {
	// StateDir is the helper's state folder (/var/lib/panel): backups go
	// in file-backups, uploads are staged in uploads.
	StateDir string
	Audit    func(audit.Event)
	Now      func() time.Time
	// Lookup finds an account by name; nil uses the system's.
	Lookup func(name string) (Account, error)
	// AppFolders lists the folders the Apps page shows; a change inside
	// one is made as the folder's owner.
	AppFolders func(ctx context.Context) ([]string, error)
	// Sites lists the Nginx sites and the folders each one uses, for the
	// info panel's "site using it"; nil when there is no Nginx to ask.
	Sites func(ctx context.Context) ([]SiteUse, error)
	// Check runs a config test (nginx -t, sshd -t) as root and returns
	// its output; a non-nil error means the test failed.
	Check func(ctx context.Context, argv []string) (string, error)
	// Package names the Debian package that owns a path, or "".
	Package func(ctx context.Context, p string) string
	// UploadMax and KeepFree limit uploads (bytes).
	UploadMax, KeepFree int64

	mu        sync.Mutex
	rootUntil map[string]time.Time // ticket → when View as root ends
	jobs      jobRegistry
	uploads   map[string]*upload
	downloads map[string]*download
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) record(c rpc.Caller, action, detail string, err error) {
	if s.Audit == nil {
		return
	}
	e := audit.Event{Action: action, User: c.User, OK: err == nil, Detail: detail}
	if err != nil {
		e.Detail += ": " + err.Error()
	}
	s.Audit(e)
}

func newID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// ─── Whose eyes ───────────────────────────────────────────────────────────

// actor is who a call acts as.
type actor struct {
	cred beneath.Cred
	name string
}

func (a actor) root() bool { return a.cred.UID == 0 }

var rootActor = actor{name: "root"}

func (s *Service) lookup(name string) (Account, error) {
	if s.Lookup != nil {
		return s.Lookup(name)
	}
	return SystemAccount(name)
}

// SystemAccount reads an account and its groups from the system (NSS with
// cgo, so LDAP groups count as they do for a login).
func SystemAccount(name string) (Account, error) {
	u, err := user.Lookup(name)
	if err != nil {
		return Account{}, err
	}
	uid, err := strconv.ParseUint(u.Uid, 10, 32)
	if err != nil {
		return Account{}, err
	}
	gid, err := strconv.ParseUint(u.Gid, 10, 32)
	if err != nil {
		return Account{}, err
	}
	a := Account{Name: u.Username, UID: uint32(uid), GID: uint32(gid), Home: u.HomeDir}
	ids, err := u.GroupIds()
	if err != nil {
		return Account{}, err
	}
	for _, id := range ids {
		if g, err := strconv.ParseUint(id, 10, 32); err == nil {
			a.Groups = append(a.Groups, uint32(g))
		}
	}
	return a, nil
}

// actor works out who a call runs as: the logged-in account, or root when
// the account is root or View as root is on and mode asks for it.
func (s *Service) actor(c rpc.Caller, mode protocol.FilesMode) (actor, error) {
	acct, err := s.lookup(c.User)
	if err != nil {
		return actor{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't look up your account %s: %v", c.User, err)
	}
	if acct.UID == 0 {
		return rootActor, nil
	}
	if mode == protocol.FilesModeRoot {
		if !s.rootIsOn(c) {
			return actor{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "View as root is off (it turns itself off after 15 minutes). Switch it on again to act as root.")
		}
		return rootActor, nil
	}
	return actor{cred: beneath.Cred{UID: acct.UID, GID: acct.GID, Groups: acct.Groups}, name: acct.Name}, nil
}

func (s *Service) rootIsOn(c rpc.Caller) bool {
	if c.Role != protocol.RoleAdmin || c.Ticket == "" {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	until, ok := s.rootUntil[c.Ticket]
	return ok && s.now().Before(until)
}

func (s *Service) rootStatus(c rpc.Caller) protocol.FilesRootStatusResult {
	if acct, err := s.lookup(c.User); err == nil && acct.UID == 0 {
		return protocol.FilesRootStatusResult{On: true, Always: true}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	until, ok := s.rootUntil[c.Ticket]
	left := until.Sub(s.now())
	if !ok || left <= 0 {
		return protocol.FilesRootStatusResult{}
	}
	return protocol.FilesRootStatusResult{On: true, SecondsLeft: int(left.Seconds())}
}

// RootOn switches View as root on for this session (the rpc server has
// already checked the password was typed in the last 5 minutes).
func (s *Service) RootOn(_ context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.FilesRootStatusResult, error) {
	if c.Ticket == "" {
		return protocol.FilesRootStatusResult{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "Log in to switch on View as root.")
	}
	s.mu.Lock()
	if s.rootUntil == nil {
		s.rootUntil = map[string]time.Time{}
	}
	s.rootUntil[c.Ticket] = s.now().Add(RootWindow)
	s.mu.Unlock()
	s.record(c, "files.rootOn", "View as root switched on for 15 minutes", nil)
	return s.rootStatus(c), nil
}

// RootOff switches View as root off (the page also calls it when the tab closes).
func (s *Service) RootOff(_ context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.FilesRootStatusResult, error) {
	s.mu.Lock()
	_, was := s.rootUntil[c.Ticket]
	delete(s.rootUntil, c.Ticket)
	s.mu.Unlock()
	if was {
		s.record(c, "files.rootOff", "View as root switched off", nil)
	}
	return s.rootStatus(c), nil
}

// RootStatus says whether View as root is on, and for how long.
func (s *Service) RootStatus(_ context.Context, c rpc.Caller, _ rpc.NoParams) (protocol.FilesRootStatusResult, error) {
	return s.rootStatus(c), nil
}

// pruneRoot forgets sessions whose View as root ran out (each call checks
// the time too; this only keeps the map small).
func (s *Service) pruneRoot() {
	s.mu.Lock()
	now := s.now()
	for ticket, until := range s.rootUntil {
		if !now.Before(until) {
			delete(s.rootUntil, ticket)
		}
	}
	s.mu.Unlock()
}

// writer is who a change at p is made as: inside an app folder, its owner
// (so files keep the owner their app runs as, like the code editor);
// anywhere else, the caller's actor.
func (s *Service) writer(ctx context.Context, c rpc.Caller, mode protocol.FilesMode, p string) (actor, error) {
	a, err := s.actor(c, mode)
	if err != nil {
		return a, err
	}
	dir := s.appFolderOf(ctx, p)
	if dir == "" {
		return a, nil
	}
	uid, gid, ok := ownerOf(dir)
	if !ok || uid == 0 {
		return a, nil
	}
	return actor{cred: beneath.Cred{UID: uid, GID: gid}, name: nameOfUID(uid)}, nil
}

// needsPassword asks for the password again when it wasn't typed in the
// last 5 minutes, before a secret file is read or changed.
func (s *Service) needsPassword(c rpc.Caller, p, verb string) error {
	if s.now().Sub(c.LastAuthAt) <= rpc.ReauthWindow {
		return nil
	}
	return rpc.Errorf(protocol.RpcErrorCodeReauthRequired, "%s may hold passwords or keys. Confirm your password to %s it.", p, verb)
}

// ─── Names ────────────────────────────────────────────────────────────────

// names caches uid and gid names for one answer.
type names struct {
	users, groups map[uint32]string
}

func (n *names) user(uid uint32) string {
	if n.users == nil {
		n.users = map[uint32]string{}
	}
	if v, ok := n.users[uid]; ok {
		return v
	}
	v := nameOfUID(uid)
	n.users[uid] = v
	return v
}

func (n *names) group(gid uint32) string {
	if n.groups == nil {
		n.groups = map[uint32]string{}
	}
	if v, ok := n.groups[gid]; ok {
		return v
	}
	v := strconv.FormatUint(uint64(gid), 10)
	if g, err := user.LookupGroupId(v); err == nil {
		v = g.Name
	}
	n.groups[gid] = v
	return v
}

func nameOfUID(uid uint32) string {
	v := strconv.FormatUint(uint64(uid), 10)
	if u, err := user.LookupId(v); err == nil {
		return u.Username
	}
	return v
}

// ─── Errors ───────────────────────────────────────────────────────────────

// Errors the explorer's own checks raise.
var (
	errLocked   = errors.New("locked")
	errPanelOwn = errors.New("panel's own files")
	errTooBig   = errors.New("too big")
)

// fsError turns a file system error into one the page can show.
func fsError(err error, p string) error {
	var rpcErr *rpc.Error
	if errors.As(err, &rpcErr) {
		return err
	}
	switch {
	case errors.Is(err, errLocked):
		return rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s is one of Panel's own secrets (2FA, sessions, the database key), so it is never shown or changed here, even as root.", p)
	case errors.Is(err, errPanelOwn):
		return rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s belongs to Panel itself. Change Panel's files with panelctl over SSH (sudo panelctl doctor), never from here.", p)
	case errors.Is(err, beneath.ErrNotFound):
		return rpc.Errorf(protocol.RpcErrorCodeNotFound, "There is no %s (it may have been moved or deleted).", p)
	case errors.Is(err, beneath.ErrDenied):
		return rpc.Errorf(protocol.RpcErrorCodeForbidden, "Permission denied: %s. Check its owner and mode with ls -ld.", p)
	case errors.Is(err, beneath.ErrOutside):
		return rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s goes through a /proc link into another process's files, which the panel doesn't follow.", p)
	case errors.Is(err, beneath.ErrNotFolder):
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is a file, not a folder.", p)
	case errors.Is(err, beneath.ErrIsFolder):
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is a folder, not a file.", p)
	case errors.Is(err, beneath.ErrNotFile):
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s isn't a regular file (a device, FIFO or socket), so it is never opened.", p)
	case errors.Is(err, beneath.ErrExists):
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "Something called %s is already there.", p)
	case errors.Is(err, beneath.ErrNotEmpty):
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "%s isn't empty.", p)
	case errors.Is(err, beneath.ErrReadOnly):
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "%s is read-only for the panel: /usr and /boot belong to the system's packages (the helper can't write there), or the disk is mounted read-only.", p)
	case errors.Is(err, beneath.ErrUnsupported):
		return rpc.Errorf(protocol.RpcErrorCodeConflict, "The file explorer needs Linux 5.6 or newer.")
	case errors.Is(err, errTooBig):
		return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%s is too big for that here.", p)
	case errors.Is(err, context.DeadlineExceeded):
		return rpc.Errorf(protocol.RpcErrorCodeTimeout, "That took too long and was stopped.")
	}
	return rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't do that to %s: %v", p, err)
}

func badPath(p string) error {
	return rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%.80q isn't a clean absolute path (like /etc/nginx).", p)
}

func checkPath(p string) error {
	if !beneath.ValidAbsPath(p) {
		return badPath(p)
	}
	return nil
}
