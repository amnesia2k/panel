//go:build linux

package rpc

import (
	"errors"
	"fmt"
	"net"
	"syscall"
)

// RequirePeerUID returns a PeerCheck that only accepts Unix socket peers
// whose effective uid (from SO_PEERCRED, set by the kernel) is in allowed.
func RequirePeerUID(allowed ...uint32) func(net.Conn) error {
	return func(c net.Conn) error {
		uc, ok := c.(*net.UnixConn)
		if !ok {
			return errors.New("not a unix socket connection")
		}
		raw, err := uc.SyscallConn()
		if err != nil {
			return err
		}
		var cred *syscall.Ucred
		var credErr error
		if err := raw.Control(func(fd uintptr) {
			cred, credErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
		}); err != nil {
			return err
		}
		if credErr != nil {
			return credErr
		}
		for _, uid := range allowed {
			if cred.Uid == uid {
				return nil
			}
		}
		return fmt.Errorf("peer uid %d (pid %d) is not allowed", cred.Uid, cred.Pid)
	}
}
