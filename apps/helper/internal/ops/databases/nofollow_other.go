//go:build !linux

package databases

import (
	"io/fs"
	"os"
)

// The helper only runs on Linux; these let the package build and its
// pure tests run on a developer's machine.

func openNoFollow(p string) (*os.File, error) { return os.Open(p) } // #nosec G304 -- test-only platforms

// testUID stands in for file ownership where there is none (Windows).
var testUID uint32 = 1000

func fileUID(fs.FileInfo) uint32 { return testUID }

func fileGID(fs.FileInfo) uint32 { return testUID }
