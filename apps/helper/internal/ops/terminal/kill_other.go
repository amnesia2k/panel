//go:build !linux

package terminal

// killSession does nothing off Linux, where there are no shells to end.
func killSession(procID, int) {}
