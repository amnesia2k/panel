// Package config reads the helper's settings from the shared panel config
// file. The [auth] table belongs to the helper; it also reads the panel's
// port from [server], so the firewall recipe never shuts the panel out.
package config

import (
	"errors"
	"fmt"
	"io/fs"
	"regexp"

	"github.com/BurntSushi/toml"
)

// DefaultAdminGroups are the groups whose members get the admin role:
// Debian/Ubuntu use sudo (and older admin), RHEL-likes use wheel.
var DefaultAdminGroups = []string{"sudo", "admin", "wheel"}

var groupName = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)

// basePath matches the API's rule for server.base_path. It lands in an
// Nginx location, so nothing but this shape may get there.
var basePath = regexp.MustCompile(`^/[a-z0-9-]{1,64}$`)

// Auth is the [auth] table.
type Auth struct {
	// AllowRoot lets root log in after the panel is claimed. On by default
	// (Phase 8.2): a server that only has root, or someone who works as
	// root, can use the panel without extra steps, behind the claim token,
	// login rate limits and optional two-step login. Settings › Access turns
	// it off. Installs from before kept the false their installer wrote.
	AllowRoot   bool     `toml:"allow_root"`
	AdminGroups []string `toml:"admin_groups"`
}

// DefaultAllowRoot is auth.allow_root when the file doesn't set it.
const DefaultAllowRoot = true

// DefaultPort is the installer's default panel port.
const DefaultPort = 8443

// Server is the part of the API's [server] table the helper needs.
type Server struct {
	Port int `toml:"port"`
	// BasePath is the panel's random path (/p-7f3a9c), so a domain for the
	// panel (Settings › Panel address) forwards that path and nothing else.
	BasePath string `toml:"base_path"`
}

// Files is the [files] table: the file explorer's upload limits.
type Files struct {
	// UploadMaxMB is the biggest file one upload may be.
	UploadMaxMB int `toml:"upload_max_mb"`
	// UploadKeepFreeMB is the free space an upload must leave on the disk,
	// so a big upload never fills the disk a production app writes to.
	UploadKeepFreeMB int `toml:"upload_keep_free_mb"`
}

// Upload limit defaults and bounds (megabytes). 100 GB is far past what a
// browser upload should carry; scp or rsync is the tool for that.
const (
	DefaultUploadMaxMB      = 1024
	DefaultUploadKeepFreeMB = 1024
	maxUploadMB             = 100 * 1024
)

// Config is what the helper reads.
type Config struct {
	Auth   Auth   `toml:"auth"`
	Server Server `toml:"server"`
	Files  Files  `toml:"files"`
}

// Load reads path. A missing file gives the defaults, so the helper still
// starts in development without a config.
func Load(path string) (Config, error) {
	cfg := Config{
		Auth:   Auth{AllowRoot: DefaultAllowRoot, AdminGroups: DefaultAdminGroups},
		Server: Server{Port: DefaultPort},
		Files:  Files{UploadMaxMB: DefaultUploadMaxMB, UploadKeepFreeMB: DefaultUploadKeepFreeMB},
	}
	if _, err := toml.DecodeFile(path, &cfg); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return cfg, nil
		}
		return Config{}, fmt.Errorf("read %s: %w", path, err)
	}
	if cfg.Server.Port < 1 || cfg.Server.Port > 65535 {
		return Config{}, fmt.Errorf("server.port: %d is not a port", cfg.Server.Port)
	}
	if cfg.Server.BasePath != "" && !basePath.MatchString(cfg.Server.BasePath) {
		return Config{}, fmt.Errorf("server.base_path: %q must look like /p-7f3a9c", cfg.Server.BasePath)
	}
	if cfg.Files.UploadMaxMB < 1 || cfg.Files.UploadMaxMB > maxUploadMB {
		return Config{}, fmt.Errorf("files.upload_max_mb: %d must be 1 to %d", cfg.Files.UploadMaxMB, maxUploadMB)
	}
	if cfg.Files.UploadKeepFreeMB < 0 || cfg.Files.UploadKeepFreeMB > maxUploadMB {
		return Config{}, fmt.Errorf("files.upload_keep_free_mb: %d must be 0 to %d", cfg.Files.UploadKeepFreeMB, maxUploadMB)
	}
	if len(cfg.Auth.AdminGroups) == 0 {
		return Config{}, errors.New("auth.admin_groups must list at least one group")
	}
	for _, g := range cfg.Auth.AdminGroups {
		if !groupName.MatchString(g) {
			return Config{}, fmt.Errorf("auth.admin_groups: %q is not a valid group name", g)
		}
	}
	return cfg, nil
}
