//go:build !linux

package recipes

import "errors"

// freeBytes only works on Linux, where the helper runs.
func freeBytes(string) (int64, error) {
	return 0, errors.New("free space is only read on Linux")
}
