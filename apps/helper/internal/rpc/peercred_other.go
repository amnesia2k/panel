//go:build !linux

package rpc

import (
	"errors"
	"net"
)

// RequirePeerUID is only supported on Linux. Elsewhere it rejects every peer,
// so a misbuilt helper fails closed.
func RequirePeerUID(...uint32) func(net.Conn) error {
	return func(net.Conn) error { return errors.New("peer credential checks need Linux") }
}
