package services

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const unitsJSON = `[{"unit":"nginx.service","load":"loaded","active":"active","sub":"running","description":"A high performance web server"},
{"unit":"ssh.service","load":"loaded","active":"active","sub":"running","description":"OpenBSD Secure Shell server"},
{"unit":"old.service","load":"not-found","active":"inactive","sub":"dead","description":"old.service"}]`

const filesJSON = `[{"unit_file":"nginx.service","state":"enabled","preset":"enabled"},
{"unit_file":"ssh.service","state":"enabled","preset":"enabled"},
{"unit_file":"redis-server.service","state":"disabled","preset":"enabled"},
{"unit_file":"getty@.service","state":"enabled","preset":"enabled"}]`

func TestParseUnitsJSONAndMerge(t *testing.T) {
	units := Merge(ParseUnits([]byte(unitsJSON)), ParseUnitFiles([]byte(filesJSON)))
	names := []string{}
	for _, u := range units {
		names = append(names, u.Name)
	}
	if got := strings.Join(names, ","); got != "nginx.service,old.service,redis-server.service,ssh.service" {
		t.Fatalf("names = %s", got)
	}
	if units[0].Enabled != "enabled" || units[0].Sub != "running" || units[0].Guard != protocol.ServiceUnitGuardNone {
		t.Errorf("nginx = %+v", units[0])
	}
	if units[2].Load != "not-loaded" || units[2].Enabled != "disabled" || units[2].Active != "inactive" {
		t.Errorf("redis = %+v", units[2])
	}
	if units[3].Guard != protocol.ServiceUnitGuardConfirm {
		t.Errorf("ssh guard = %s", units[3].Guard)
	}
}

func TestParsePlainFallback(t *testing.T) {
	plain := "nginx.service loaded active running A high performance web server\n● gone.service not-found inactive dead gone.service\n"
	units := ParseUnits([]byte(plain))
	if len(units) != 2 || units[0].Description != "A high performance web server" || units[1].Name != "gone.service" {
		t.Fatalf("units = %+v", units)
	}
	files := ParseUnitFiles([]byte("nginx.service enabled enabled\ncron.service enabled\n"))
	if files["nginx.service"] != "enabled" || files["cron.service"] != "enabled" {
		t.Fatalf("files = %v", files)
	}
}

func TestDetail(t *testing.T) {
	props := ParseShow([]byte("Id=nginx.service\nDescription=web\nLoadState=loaded\nActiveState=active\nSubState=running\nUnitFileState=enabled\nMainPID=812\nMemoryCurrent=10485760\nActiveEnterTimestamp=Tue 2026-12-22 10:00:00 UTC\nFragmentPath=/usr/lib/systemd/system/nginx.service\n"))
	d := Detail("nginx.service", props)
	if d.MainPid == nil || *d.MainPid != 812 || d.MemoryBytes == nil || *d.MemoryBytes != 10485760 || d.Since == nil || d.FragmentPath == nil {
		t.Fatalf("detail = %+v", d)
	}
	stopped := Detail("x.service", ParseShow([]byte("MainPID=0\nMemoryCurrent="+unsetMemory+"\n")))
	if stopped.MainPid != nil || stopped.MemoryBytes != nil || stopped.Unit.Name != "x.service" {
		t.Fatalf("stopped = %+v", stopped)
	}
}

func TestGuard(t *testing.T) {
	cases := map[string]protocol.ServiceUnitGuard{
		"panel-api.service":         protocol.ServiceUnitGuardLocked,
		"panel-helper.service":      protocol.ServiceUnitGuardLocked,
		"sshd.service":              protocol.ServiceUnitGuardConfirm,
		"systemd-journald.service":  protocol.ServiceUnitGuardConfirm,
		"getty@tty1.service":        protocol.ServiceUnitGuardConfirm,
		"nginx.service":             protocol.ServiceUnitGuardNone,
		"docker.service":            protocol.ServiceUnitGuardNone,
		"panelling-company.service": protocol.ServiceUnitGuardNone,
	}
	for name, want := range cases {
		if got := Guard(name); got != want {
			t.Errorf("Guard(%s) = %s, want %s", name, got, want)
		}
	}
}

func TestUnitName(t *testing.T) {
	for _, ok := range []string{"nginx.service", "getty@tty1.service", `dev-disk-by\x2duuid.service`} {
		if !unitName.MatchString(ok) {
			t.Errorf("%s should be accepted", ok)
		}
	}
	for _, bad := range []string{"-H.service", "nginx", "nginx.socket", "a b.service", "../x.service/"} {
		if unitName.MatchString(bad) {
			t.Errorf("%s should be refused", bad)
		}
	}
}

// fakeSystemd records commands and answers show with a running unit.
type fakeSystemd struct {
	calls   []string
	failing string
}

func (f *fakeSystemd) run(_ context.Context, _ time.Duration, path string, args ...string) ([]byte, error) {
	call := path + " " + strings.Join(args, " ")
	f.calls = append(f.calls, call)
	if f.failing != "" && strings.Contains(call, f.failing) {
		return nil, errors.New("Job for nginx.service failed")
	}
	if len(args) > 0 && args[0] == "show" {
		return []byte("Id=nginx.service\nLoadState=loaded\nActiveState=active\nSubState=running\n"), nil
	}
	return nil, nil
}

func newTestService(f *fakeSystemd, events *[]audit.Event, now time.Time) *Service {
	return &Service{
		Run:   f.run,
		Audit: func(e audit.Event) { *events = append(*events, e) },
		Now:   func() time.Time { return now },
	}
}

func rpcCode(err error) protocol.RpcErrorCode {
	var e *rpc.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func TestControlRunsAndAudits(t *testing.T) {
	f := &fakeSystemd{}
	var events []audit.Event
	now := time.Now()
	s := newTestService(f, &events, now)
	res, err := s.Control(context.Background(), rpc.Caller{User: "ola"}, protocol.ServicesControlParams{Name: "nginx.service", Action: "restart"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Unit.Active != "active" {
		t.Errorf("unit = %+v", res.Unit)
	}
	if f.calls[0] != "/usr/bin/systemctl restart --no-pager -- nginx.service" {
		t.Errorf("call = %s", f.calls[0])
	}
	if len(events) != 1 || !events[0].OK || events[0].User != "ola" || events[0].Detail != "restart nginx.service" {
		t.Errorf("events = %+v", events)
	}
}

func TestControlFailureIsConflictAndAudited(t *testing.T) {
	f := &fakeSystemd{failing: "start"}
	var events []audit.Event
	s := newTestService(f, &events, time.Now())
	_, err := s.Control(context.Background(), rpc.Caller{User: "ola"}, protocol.ServicesControlParams{Name: "nginx.service", Action: "start"})
	if rpcCode(err) != protocol.RpcErrorCodeConflict {
		t.Fatalf("err = %v", err)
	}
	if len(events) != 1 || events[0].OK {
		t.Errorf("events = %+v", events)
	}
}

func TestControlGuards(t *testing.T) {
	now := time.Now()
	fresh := rpc.Caller{User: "ola", LastAuthAt: now.Add(-time.Minute)}
	stale := rpc.Caller{User: "ola", LastAuthAt: now.Add(-time.Hour)}
	typed := "ssh"
	wrong := "sshd"
	cases := []struct {
		name   string
		caller rpc.Caller
		p      protocol.ServicesControlParams
		want   protocol.RpcErrorCode
	}{
		{"panel units are locked", fresh, protocol.ServicesControlParams{Name: "panel-api.service", Action: "restart"}, protocol.RpcErrorCodeForbidden},
		{"stopping ssh needs the password", stale, protocol.ServicesControlParams{Name: "ssh.service", Action: "stop", Confirm: &typed}, protocol.RpcErrorCodeReauthRequired},
		{"and the name typed", fresh, protocol.ServicesControlParams{Name: "ssh.service", Action: "stop"}, protocol.RpcErrorCodeBadRequest},
		{"exactly", fresh, protocol.ServicesControlParams{Name: "ssh.service", Action: "stop", Confirm: &wrong}, protocol.RpcErrorCodeBadRequest},
		{"bad names are refused", fresh, protocol.ServicesControlParams{Name: "-H.service", Action: "stop"}, protocol.RpcErrorCodeBadRequest},
	}
	for _, tc := range cases {
		f := &fakeSystemd{}
		var events []audit.Event
		_, err := newTestService(f, &events, now).Control(context.Background(), tc.caller, tc.p)
		if rpcCode(err) != tc.want {
			t.Errorf("%s: err = %v, want %s", tc.name, err, tc.want)
		}
		if len(f.calls) != 0 {
			t.Errorf("%s: ran %v", tc.name, f.calls)
		}
	}

	// Confirmed, or an action that can't cut anyone off, goes through.
	for _, p := range []protocol.ServicesControlParams{
		{Name: "ssh.service", Action: "restart", Confirm: &typed},
		{Name: "ssh.service", Action: "start"},
	} {
		f := &fakeSystemd{}
		var events []audit.Event
		caller := stale
		if p.Confirm != nil {
			caller = fresh
		}
		if _, err := newTestService(f, &events, now).Control(context.Background(), caller, p); err != nil {
			t.Errorf("%s %s: %v", p.Action, p.Name, err)
		}
	}
}

func TestGetNotFound(t *testing.T) {
	s := &Service{Run: func(_ context.Context, _ time.Duration, _ string, args ...string) ([]byte, error) {
		return []byte("Id=nope.service\nLoadState=not-found\nUnitFileState=\n"), nil
	}}
	_, err := s.Get(context.Background(), rpc.Caller{}, protocol.ServicesGetParams{Name: "nope.service"})
	if rpcCode(err) != protocol.RpcErrorCodeNotFound {
		t.Fatalf("err = %v", err)
	}
}
