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
