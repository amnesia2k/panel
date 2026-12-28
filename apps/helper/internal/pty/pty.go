// Package pty opens pseudo-terminals for the browser terminal: a small
// openpty of our own over /dev/ptmx, so the helper keeps its short
// dependency list (no creack/pty, no golang.org/x/sys).
package pty

import (
	"errors"
	"os"
)

// ErrUnsupported is returned off Linux.
var ErrUnsupported = errors.New("pseudo-terminals are only supported on Linux")

// Pair is an open pseudo-terminal: the master the helper reads and writes,
// and the slave the shell gets as its terminal.
type Pair struct {
	Master *os.File
	Slave  *os.File
	// Name is the slave's path, /dev/pts/N.
	Name string
}
