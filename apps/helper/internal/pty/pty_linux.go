//go:build linux

package pty

import (
	"fmt"
	"os"
	"strconv"
	"syscall"
	"unsafe"
)

// Ioctl numbers from <asm-generic/ioctls.h>; amd64 and arm64 share them.
const (
	tiocgptn   = 0x80045430 // TIOCGPTN: the slave's number
	tiocsptlck = 0x40045431 // TIOCSPTLCK: (un)lock the slave
	tiocswinsz = 0x5414     // TIOCSWINSZ: set the window size
	tiocgpgrp  = 0x540f     // TIOCGPGRP: the foreground process group
)

// ioctl has no wrapper in syscall for these requests; each takes a pointer
// to a small value that lives for the call.
func ioctl(fd uintptr, req uintptr, arg unsafe.Pointer) error {
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, fd, req, uintptr(arg)); errno != 0 {
		return errno
	}
	return nil
}

// Open allocates a pseudo-terminal. Neither end becomes the helper's
// controlling terminal (O_NOCTTY): the helper only passes bytes.
func Open() (*Pair, error) {
	master, err := os.OpenFile("/dev/ptmx", os.O_RDWR|syscall.O_NOCTTY|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	fail := func(err error) (*Pair, error) {
		_ = master.Close()
		return nil, err
	}
	raw, err := master.SyscallConn()
	if err != nil {
		return fail(err)
	}
	var n uint32
	var ioErr error
	if err := raw.Control(func(fd uintptr) {
		unlock := int32(0)
		arg := unsafe.Pointer(&unlock) // #nosec G103 -- see ioctl
		if ioErr = ioctl(fd, tiocsptlck, arg); ioErr != nil {
			return
		}
		ioErr = ioctl(fd, tiocgptn, unsafe.Pointer(&n)) // #nosec G103 -- see ioctl
	}); err != nil {
		return fail(err)
	}
	if ioErr != nil {
		return fail(fmt.Errorf("set up the pseudo-terminal: %w", ioErr))
	}
	name := "/dev/pts/" + strconv.FormatUint(uint64(n), 10)
	slave, err := os.OpenFile(name, os.O_RDWR|syscall.O_NOCTTY|syscall.O_CLOEXEC, 0) // #nosec G304 -- /dev/pts/<the number the kernel gave>
	if err != nil {
		return fail(err)
	}
	return &Pair{Master: master, Slave: slave, Name: name}, nil
}

type winsize struct {
	rows, cols, xpixel, ypixel uint16
}

// Resize sets the window size; the kernel sends SIGWINCH to the
// terminal's foreground process group, which is how vim and nvim redraw.
func Resize(master *os.File, cols, rows int) error {
	raw, err := master.SyscallConn()
	if err != nil {
		return err
	}
	ws := winsize{rows: uint16(rows), cols: uint16(cols)} // #nosec G115 -- bounded by the schema (1000x500)
	var ioErr error
	arg := unsafe.Pointer(&ws) // #nosec G103 -- see ioctl
	if err := raw.Control(func(fd uintptr) { ioErr = ioctl(fd, tiocswinsz, arg) }); err != nil {
		return err
	}
	return ioErr
}

// ForegroundGroup is the process group in the foreground of the slave
// (what the person is running now), read through the master.
func ForegroundGroup(master *os.File) (int, error) {
	raw, err := master.SyscallConn()
	if err != nil {
		return 0, err
	}
	var pgrp int32
	var ioErr error
	arg := unsafe.Pointer(&pgrp) // #nosec G103 -- see ioctl
	if err := raw.Control(func(fd uintptr) { ioErr = ioctl(fd, tiocgpgrp, arg) }); err != nil {
		return 0, err
	}
	return int(pgrp), ioErr
}
