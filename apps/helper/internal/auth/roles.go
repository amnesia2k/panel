package auth

import (
	"os/user"
	"slices"

	"panel/helper/internal/protocol"
)

// GroupLookup returns the group names a user belongs to. Swappable in tests.
type GroupLookup func(username string) ([]string, error)

// SystemGroups reads a user's groups from the system (NSS when built with
// cgo, so LDAP/SSSD groups count too).
func SystemGroups(username string) ([]string, error) {
	u, err := user.Lookup(username)
	if err != nil {
		return nil, err
	}
	ids, err := u.GroupIds()
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(ids))
	for _, id := range ids {
		if g, err := user.LookupGroupId(id); err == nil {
			names = append(names, g.Name)
		}
	}
	return names, nil
}

// resolveRole makes root and members of any admin group admins; everyone
// else who can log in is a viewer.
func resolveRole(username string, groups, adminGroups []string) protocol.AuthRole {
	if username == "root" {
		return protocol.AuthRoleAdmin
	}
	for _, g := range groups {
		if slices.Contains(adminGroups, g) {
			return protocol.AuthRoleAdmin
		}
	}
	return protocol.AuthRoleViewer
}
