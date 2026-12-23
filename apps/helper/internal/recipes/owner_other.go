//go:build !linux

package recipes

import "io/fs"

// fileOwner is unknown off Linux (the helper only runs on Linux; this lets
// the package build for tests elsewhere).
func fileOwner(fs.FileInfo) string { return "" }
