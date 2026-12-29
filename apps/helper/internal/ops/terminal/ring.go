package terminal

// ring keeps the last len(buf) bytes of a terminal's output, so a tab that
// reloads or reconnects sees the screen it had (PLAN.md 5.12.3: 1 MiB).
type ring struct {
	buf []byte
	// total counts every byte ever written; total % len(buf) is where the
	// next one goes.
	total uint64
}

func newRing(size int) *ring { return &ring{buf: make([]byte, size)} }

func (r *ring) Write(p []byte) {
	size := len(r.buf)
	if len(p) > size {
		// Only the last size bytes can be kept; the rest still count.
		r.total += uint64(len(p) - size) // #nosec G115 -- a positive length
		p = p[len(p)-size:]
	}
	at := int(r.total % uint64(size)) // #nosec G115 -- less than size, an int
	n := copy(r.buf[at:], p)
	copy(r.buf, p[n:])
	r.total += uint64(len(p)) // #nosec G115 -- a length is never negative
}

// Total is how many bytes were ever written.
func (r *ring) Total() uint64 { return r.total }

// Bytes is a copy of what is kept, oldest first.
func (r *ring) Bytes() []byte { return r.since(0) }

// since is a copy of the kept bytes written after the first mark bytes,
// or everything kept when some of those were already dropped.
func (r *ring) since(mark uint64) []byte {
	size := uint64(len(r.buf)) // #nosec G115 -- a length is never negative
	kept := r.total
	if kept > size {
		kept = size
	}
	first := r.total - kept
	if mark < first {
		mark = first
	}
	if mark >= r.total {
		return []byte{}
	}
	n := r.total - mark
	out := make([]byte, 0, n)
	start := mark % size
	end := start + n
	if end <= size {
		return append(out, r.buf[start:end]...)
	}
	out = append(out, r.buf[start:]...)
	return append(out, r.buf[:end-size]...)
}
