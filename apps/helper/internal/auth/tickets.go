package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"sync"
	"time"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	// TicketIdleTTL and TicketAbsoluteTTL match the API's session limits
	// (PLAN.md §6), so a ticket never outlives the session holding it.
	TicketIdleTTL     = 30 * time.Minute
	TicketAbsoluteTTL = 12 * time.Hour
	// maxTickets bounds memory if something keeps logging in; the oldest
	// ticket is dropped first.
	maxTickets = 1024
	// ticketBytes is 256 bits of randomness.
	ticketBytes = 32
)

// Ticket is one logged-in session as the helper sees it.
type Ticket struct {
	User       string
	Role       protocol.AuthRole
	IssuedAt   time.Time
	LastAuthAt time.Time
	LastSeenAt time.Time
	// SetupOnly marks root's setup-mode session (see Claim.SetupMode).
	SetupOnly bool
	// SecondStepAt is when this session last gave its two-step code: at
	// login, or for the browser terminal, which asks again after 5 minutes.
	SecondStepAt time.Time
}

// ExpiresAt is the absolute expiry.
func (t Ticket) ExpiresAt() time.Time { return t.IssuedAt.Add(TicketAbsoluteTTL) }

func (t Ticket) expired(now time.Time) bool {
	return now.After(t.ExpiresAt()) || now.Sub(t.LastSeenAt) > TicketIdleTTL
}

// Tickets is the in-memory ticket store. Tickets are kept by SHA-256 hash, so
// a memory dump of the map alone doesn't hand out live tickets. A helper
// restart logs everyone out, which is the safe default.
type Tickets struct {
	mu   sync.Mutex
	byID map[[sha256.Size]byte]*Ticket
	now  func() time.Time
	// OnRevoke, if set, is called (outside the lock) after any session is
	// ended on purpose: logout, Settings › Sessions, a password change. The
	// browser terminal uses it to end that session's shells straight away.
	// Set it before the server starts.
	OnRevoke func()
}

func (s *Tickets) revoked() {
	if s.OnRevoke != nil {
		s.OnRevoke()
	}
}

// NewTickets creates an empty store.
func NewTickets(now func() time.Time) *Tickets {
	return &Tickets{byID: map[[sha256.Size]byte]*Ticket{}, now: now}
}

// Issue creates a ticket for a user who just passed a password check.
func (s *Tickets) Issue(user string, role protocol.AuthRole, setupOnly bool) (string, Ticket, error) {
	raw := make([]byte, ticketBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", Ticket{}, err
	}
	ticket := base64.RawURLEncoding.EncodeToString(raw)
	now := s.now()
	t := &Ticket{User: user, Role: role, IssuedAt: now, LastAuthAt: now, LastSeenAt: now, SetupOnly: setupOnly}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked(now)
	if len(s.byID) >= maxTickets {
		s.evictOldestLocked()
	}
	s.byID[sha256.Sum256([]byte(ticket))] = t
	return ticket, *t, nil
}

// Authorize implements rpc.Authorizer and refreshes the idle timer.
func (s *Tickets) Authorize(_ context.Context, ticket string) (rpc.Caller, error) {
	t, ok := s.touch(ticket)
	if !ok {
		return rpc.Caller{}, rpc.Errorf(protocol.RpcErrorCodeUnauthenticated, "not logged in")
	}
	return rpc.Caller{User: t.User, Role: protocol.Role(t.Role), Ticket: ticket, LastAuthAt: t.LastAuthAt, SetupOnly: t.SetupOnly}, nil
}

// Get returns a live ticket without refreshing it.
func (s *Tickets) Get(ticket string) (Ticket, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.byID[sha256.Sum256([]byte(ticket))]
	if !ok || t.expired(s.now()) {
		return Ticket{}, false
	}
	return *t, true
}

// Reauthenticated records a fresh password check for destructive actions.
func (s *Tickets) Reauthenticated(ticket string) (time.Time, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.byID[sha256.Sum256([]byte(ticket))]
	now := s.now()
	if !ok || t.expired(now) {
		return time.Time{}, false
	}
	t.LastAuthAt, t.LastSeenAt = now, now
	return now, true
}

// Revoke ends one session.
func (s *Tickets) Revoke(ticket string) {
	s.mu.Lock()
	delete(s.byID, sha256.Sum256([]byte(ticket)))
	s.mu.Unlock()
	s.revoked()
}

// Touch refreshes a live ticket's idle timer, as any call would. It
// reports whether the ticket is still live. Typing in the browser
// terminal counts as using the panel.
func (s *Tickets) Touch(ticket string) bool {
	_, ok := s.touch(ticket)
	return ok
}

// SecondStepPassed records a two-step code given by this session now.
func (s *Tickets) SecondStepPassed(ticket string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if t, ok := s.byID[sha256.Sum256([]byte(ticket))]; ok {
		t.SecondStepAt = s.now()
	}
}

// RevokeUser ends every session of user except the ticket keep (empty
// keeps none), after a password change. It returns how many it ended.
func (s *Tickets) RevokeUser(user, keep string) int {
	defer s.revoked()
	s.mu.Lock()
	defer s.mu.Unlock()
	keepID := sha256.Sum256([]byte(keep))
	n := 0
	for id, t := range s.byID {
		if t.User == user && (keep == "" || id != keepID) {
			delete(s.byID, id)
			n++
		}
	}
	return n
}

// RevokeSetupOnly ends every setup-mode session, when setup mode ends. It
// returns how many there were.
func (s *Tickets) RevokeSetupOnly() int {
	defer s.revoked()
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for id, t := range s.byID {
		if t.SetupOnly {
			delete(s.byID, id)
			n++
		}
	}
	return n
}

func (s *Tickets) touch(ticket string) (Ticket, bool) {
	if ticket == "" {
		return Ticket{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	id := sha256.Sum256([]byte(ticket))
	t, ok := s.byID[id]
	now := s.now()
	if !ok {
		return Ticket{}, false
	}
	if t.expired(now) {
		delete(s.byID, id)
		return Ticket{}, false
	}
	t.LastSeenAt = now
	return *t, true
}

func (s *Tickets) sweepLocked(now time.Time) {
	for id, t := range s.byID {
		if t.expired(now) {
			delete(s.byID, id)
		}
	}
}

func (s *Tickets) evictOldestLocked() {
	var oldestID [sha256.Size]byte
	var oldest *Ticket
	for id, t := range s.byID {
		if oldest == nil || t.IssuedAt.Before(oldest.IssuedAt) {
			oldestID, oldest = id, t
		}
	}
	delete(s.byID, oldestID)
}
