//go:build !linux

package access

import "io/fs"

// copyOwner does nothing off Linux, where the helper only runs in tests.
func copyOwner(string, fs.FileInfo) error { return nil }
