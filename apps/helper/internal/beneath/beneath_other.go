//go:build !linux

package beneath

// Root is unavailable off Linux (the helper only runs on Linux; this lets
// the package build for tests elsewhere).
type Root struct{}

// Open always fails off Linux.
func Open(string) (*Root, error) { return nil, ErrUnsupported }

// Close does nothing.
func (*Root) Close() error { return nil }

// List always fails off Linux.
func (*Root) List(string, int) ([]Entry, bool, error) { return nil, false, ErrUnsupported }

// Read always fails off Linux.
func (*Root) Read(string, int64) ([]byte, int64, error) { return nil, 0, ErrUnsupported }

// ReadTail always fails off Linux.
func (*Root) ReadTail(string, int64) ([]byte, int64, error) { return nil, 0, ErrUnsupported }

// Cred is the account a change is made as.
type Cred struct {
	UID, GID uint32
	Groups   []uint32
}

// Owner always fails off Linux.
func (*Root) Owner() (Cred, error) { return Cred{}, ErrUnsupported }

// WriteFile always fails off Linux.
func (*Root) WriteFile(string, []byte, Cred) error { return ErrUnsupported }

// CreateFile always fails off Linux.
func (*Root) CreateFile(string, Cred) error { return ErrUnsupported }

// Mkdir always fails off Linux.
func (*Root) Mkdir(string, Cred) error { return ErrUnsupported }

// Rename always fails off Linux.
func (*Root) Rename(string, string, Cred) error { return ErrUnsupported }

// Remove always fails off Linux.
func (*Root) Remove(string, Cred) error { return ErrUnsupported }
