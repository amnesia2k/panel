//go:build !linux

package pty

import "os"

// Open always fails off Linux.
func Open() (*Pair, error) { return nil, ErrUnsupported }

// Resize always fails off Linux.
func Resize(*os.File, int, int) error { return ErrUnsupported }

// ForegroundGroup always fails off Linux.
func ForegroundGroup(*os.File) (int, error) { return 0, ErrUnsupported }
