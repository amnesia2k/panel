package services

import (
	"bufio"
	"bytes"
	"encoding/json"
	"slices"
	"strconv"
	"strings"

	"panel/helper/internal/protocol"
)

// showProperties are what `systemctl show` is asked for.
var showProperties = []string{
	"Id", "Description", "LoadState", "ActiveState", "SubState", "UnitFileState",
	"MainPID", "MemoryCurrent", "ActiveEnterTimestamp", "FragmentPath",
}

// unsetMemory is what systemd prints for MemoryCurrent when it isn't
// tracked (the largest uint64).
const unsetMemory = "18446744073709551615"

// ParseUnits reads `systemctl list-units --output=json`, or the plain
// columns (UNIT LOAD ACTIVE SUB DESCRIPTION) a systemd older than 246
// prints instead, since it ignores --output there.
func ParseUnits(raw []byte) []protocol.ServiceUnit {
	var rows []struct {
		Unit, Load, Active, Sub, Description string
	}
	if json.Unmarshal(bytes.TrimSpace(raw), &rows) == nil {
		out := make([]protocol.ServiceUnit, 0, len(rows))
		for _, r := range rows {
			out = append(out, newUnit(r.Unit, r.Description, r.Load, r.Active, r.Sub, ""))
		}
		return out
	}
	var out []protocol.ServiceUnit
	for _, fields := range lines(raw) {
		if len(fields) < 4 {
			continue
		}
		out = append(out, newUnit(fields[0], strings.Join(fields[4:], " "), fields[1], fields[2], fields[3], ""))
	}
	return out
}

// ParseUnitFiles reads `systemctl list-unit-files`, JSON or plain, into
// unit name → state (enabled, disabled, static, masked...).
func ParseUnitFiles(raw []byte) map[string]string {
	out := map[string]string{}
	var rows []struct {
		UnitFile string `json:"unit_file"`
		State    string `json:"state"`
	}
	if json.Unmarshal(bytes.TrimSpace(raw), &rows) == nil {
		for _, r := range rows {
			out[r.UnitFile] = r.State
		}
		return out
	}
	for _, fields := range lines(raw) {
		if len(fields) >= 2 {
			out[fields[0]] = fields[1]
		}
	}
	return out
}

// Merge adds each unit's enabled state, and the installed units nothing has
// loaded (a disabled service never started since boot). Template units
// (name@.service) are left out: they only run as an instance. Sorted by name.
func Merge(units []protocol.ServiceUnit, files map[string]string) []protocol.ServiceUnit {
	seen := map[string]bool{}
	out := make([]protocol.ServiceUnit, 0, len(units)+len(files))
	for _, u := range units {
		if !strings.HasSuffix(u.Name, ".service") || seen[u.Name] {
			continue
		}
		seen[u.Name] = true
		u.Enabled = files[u.Name]
		out = append(out, u)
	}
	for name, state := range files {
		if seen[name] || !strings.HasSuffix(name, ".service") || strings.HasSuffix(name, "@.service") {
			continue
		}
		out = append(out, newUnit(name, "", "not-loaded", "inactive", "dead", state))
	}
	slices.SortFunc(out, func(a, b protocol.ServiceUnit) int { return strings.Compare(a.Name, b.Name) })
	return out
}

// ParseShow reads `systemctl show` KEY=value lines.
func ParseShow(raw []byte) map[string]string {
	out := map[string]string{}
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		if key, value, ok := strings.Cut(sc.Text(), "="); ok {
			out[key] = value
		}
	}
	return out
}

// Detail turns show's properties into the unit page's data.
func Detail(name string, props map[string]string) protocol.ServicesGetResult {
	id := props["Id"]
	if id == "" {
		id = name
	}
	out := protocol.ServicesGetResult{
		Unit: newUnit(id, props["Description"], props["LoadState"], props["ActiveState"], props["SubState"], props["UnitFileState"]),
	}
	if pid, err := strconv.Atoi(props["MainPID"]); err == nil && pid > 0 {
		out.MainPid = &pid
	}
	if mem := props["MemoryCurrent"]; mem != unsetMemory {
		if n, err := strconv.Atoi(mem); err == nil {
			out.MemoryBytes = &n
		}
	}
	if since := props["ActiveEnterTimestamp"]; since != "" {
		out.Since = &since
	}
	if path := props["FragmentPath"]; path != "" {
		out.FragmentPath = &path
	}
	return out
}

// confirmUnits keep the server reachable or running at all.
var confirmUnits = []string{
	"ssh.service", "sshd.service", "dbus.service", "dbus-broker.service",
	"networking.service", "NetworkManager.service",
}

// confirmPrefixes cover systemd's own units and login sessions.
var confirmPrefixes = []string{"systemd-", "getty@", "serial-getty@", "user@", "user-runtime-dir@"}

// Guard says how carefully a unit is handled. panel-* (panel-api,
// panel-helper, update units) are locked: stopping them from the panel
// would end the very request doing it.
func Guard(name string) protocol.ServiceUnitGuard {
	if strings.HasPrefix(name, "panel-") {
		return protocol.ServiceUnitGuardLocked
	}
	if slices.Contains(confirmUnits, name) {
		return protocol.ServiceUnitGuardConfirm
	}
	for _, prefix := range confirmPrefixes {
		if strings.HasPrefix(name, prefix) {
			return protocol.ServiceUnitGuardConfirm
		}
	}
	return protocol.ServiceUnitGuardNone
}

// Risky is an action that can take a guarded unit away: starting or
// enabling one never cuts anyone off.
func Risky(action protocol.ServicesControlParamsAction) bool {
	switch action {
	case protocol.ServicesControlParamsActionStop, protocol.ServicesControlParamsActionRestart,
		protocol.ServicesControlParamsActionReload, protocol.ServicesControlParamsActionDisable:
		return true
	}
	return false
}

func newUnit(name, description, load, active, sub, enabled string) protocol.ServiceUnit {
	return protocol.ServiceUnit{
		Name: name, Description: description, Load: load, Active: active, Sub: sub,
		Enabled: enabled, Guard: Guard(name),
	}
}

// lines splits plain systemctl output into fields, skipping a leading
// "●" that marks units whose file is missing.
func lines(raw []byte) [][]string {
	var out [][]string
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) > 0 && fields[0] == "●" {
			fields = fields[1:]
		}
		if len(fields) > 0 {
			out = append(out, fields)
		}
	}
	return out
}
