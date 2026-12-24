//go:build !linux

package recipes

import "os"

// openNoFollow refuses links only on Linux, where the helper runs; this
// lets the package build for tests elsewhere.
func openNoFollow(name string) (*os.File, error) {
	return os.Open(name) // #nosec G304 -- read-only, checked by the caller.
}
