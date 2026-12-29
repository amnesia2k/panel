package explorer

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// backupKey turns a path into one folder name, shortened when long so it
// stays under the 255-byte name limit.
func backupKey(p string) string {
	key := strings.ReplaceAll(strings.Trim(p, "/"), "/", "__")
	if key == "" {
		key = "root"
	}
	if len(key) > 200 {
		key = digest([]byte(p))[:16] + "-" + filepath.Base(p)
		if len(key) > 200 {
			key = key[:200]
		}
	}
	return key
}

// backup keeps content under <StateDir>/file-backups/explorer/<path>/<time>,
// root-only, and prunes all but the newest maxBackups. Restoring one is a
// copy back (the guide shows the command).
func (s *Service) backup(p string, content []byte) (string, error) {
	if s.stateDir() == "" {
		return "", errors.New("no state directory")
	}
	folder := filepath.Join(s.stateDir(), "file-backups", "explorer", backupKey(p))
	if err := os.MkdirAll(folder, 0o700); err != nil {
		return "", err
	}
	name := filepath.Join(folder, s.now().UTC().Format("20060102-150405.000"))
	if err := os.WriteFile(name, content, 0o600); err != nil {
		return "", err
	}
	entries, err := os.ReadDir(folder)
	if err != nil {
		return name, nil
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	for len(names) > maxBackups {
		if err := os.Remove(filepath.Join(folder, names[0])); err != nil {
			return name, fmt.Errorf("pruning backups: %w", err)
		}
		names = names[1:]
	}
	return name, nil
}
