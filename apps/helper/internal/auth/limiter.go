package auth

import (
	"sync"
	"time"
)

const (
	// limiterWindow and limiterMaxFailures are a backstop behind the API's
	// own rate limiter: even a compromised API can only try 10 passwords per
	// user every 15 minutes through the helper.
	limiterWindow      = 15 * time.Minute
	limiterMaxFailures = 10
	// limiterMaxKeys bounds memory against attempts on many usernames.
	limiterMaxKeys = 4096
)

// Limiter counts recent failures per key (a username, or "claim").
type Limiter struct {
	mu       sync.Mutex
	failures map[string][]time.Time
	now      func() time.Time
}

// NewLimiter creates an empty limiter.
func NewLimiter(now func() time.Time) *Limiter {
	return &Limiter{failures: map[string][]time.Time{}, now: now}
}

// Blocked reports whether key has used up its failures for the window.
func (l *Limiter) Blocked(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.recentLocked(key)) >= limiterMaxFailures
}

// Fail records a failure.
func (l *Limiter) Fail(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, ok := l.failures[key]; !ok && len(l.failures) >= limiterMaxKeys {
		l.pruneLocked()
	}
	l.failures[key] = append(l.recentLocked(key), l.now())
}

// Reset clears a key after a success.
func (l *Limiter) Reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.failures, key)
}

func (l *Limiter) recentLocked(key string) []time.Time {
	cutoff := l.now().Add(-limiterWindow)
	kept := l.failures[key][:0]
	for _, t := range l.failures[key] {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	if len(kept) == 0 {
		delete(l.failures, key)
		return nil
	}
	l.failures[key] = kept
	return kept
}

func (l *Limiter) pruneLocked() {
	for key := range l.failures {
		l.recentLocked(key)
	}
	// Still full: drop everything rather than grow without bound. Attackers
	// lose their counts too, but the API limiter and PAM still apply.
	if len(l.failures) >= limiterMaxKeys {
		l.failures = map[string][]time.Time{}
	}
}
