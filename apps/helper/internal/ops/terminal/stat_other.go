//go:build !linux

package terminal

import "os"

// SystemStat stats a folder; off Linux there are no owners to read.
func SystemStat(p string) (DirStat, error) {
	info, err := os.Stat(p)
	if err != nil {
		return DirStat{}, err
	}
	return DirStat{IsDir: info.IsDir(), Mode: info.Mode()}, nil
}
