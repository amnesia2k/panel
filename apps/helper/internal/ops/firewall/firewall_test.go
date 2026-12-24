package firewall

import (
	"context"
	"errors"
	"strings"
	"testing"

	"panel/helper/internal/audit"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const numbered = `Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22/tcp                     ALLOW IN    Anywhere
[ 2] 80,443/tcp                 ALLOW IN    Anywhere                   # web
[ 3] 5432/tcp                   ALLOW IN    10.0.0.0/8
[ 4] 22/tcp (v6)                ALLOW IN    Anywhere (v6)
[ 5] 6000:6010/udp              DENY IN     Anywhere
`

func TestParseNumbered(t *testing.T) {
	rules := ParseNumbered([]byte(numbered), []int{22})
	if len(rules) != 5 {
		t.Fatalf("rules = %+v", rules)
	}
	if rules[1].To != "80,443/tcp" || rules[1].From != "Anywhere" || rules[1].Ssh != nil {
		t.Errorf("web = %+v", rules[1])
	}
	if rules[0].Ssh == nil || !rules[3].V6 || rules[3].Ssh == nil || rules[2].From != "10.0.0.0/8" {
		t.Errorf("rules = %+v", rules)
	}
	if rules[4].Action != "DENY IN" {
		t.Errorf("deny = %+v", rules[4])
	}
}

func TestLetsSSHIn(t *testing.T) {
	yes := []protocol.FirewallRule{
		{To: "22", Action: "ALLOW IN"},
		{To: "OpenSSH", Action: "ALLOW IN"},
		{To: "2200:2300/tcp", Action: "LIMIT IN"},
		{To: "22,80/tcp", Action: "ALLOW IN"},
	}
	for _, r := range yes {
		if !LetsSSHIn(r, []int{22, 2222}) {
			t.Errorf("%+v should let SSH in", r)
		}
	}
	no := []protocol.FirewallRule{
		{To: "22/udp", Action: "ALLOW IN"},
		{To: "22/tcp", Action: "DENY IN"},
		{To: "22/tcp", Action: "ALLOW OUT"},
		{To: "80/tcp", Action: "ALLOW IN"},
	}
	for _, r := range no {
		if LetsSSHIn(r, []int{22}) {
			t.Errorf("%+v shouldn't count", r)
		}
	}
}

func TestAddArgs(t *testing.T) {
	from := "203.0.113.0/24"
	bad := "anywhere; rm"
	cases := []struct {
		p    protocol.FirewallRuleAddParams
		want string
	}{
		{protocol.FirewallRuleAddParams{Action: "allow", Port: 8080, Proto: "tcp"}, "allow 8080/tcp"},
		{protocol.FirewallRuleAddParams{Action: "limit", Port: 22, Proto: "any"}, "limit 22"},
		{protocol.FirewallRuleAddParams{Action: "allow", Port: 5432, Proto: "tcp", From: &from}, "allow from 203.0.113.0/24 to any port 5432 proto tcp"},
	}
	for _, tc := range cases {
		args, err := AddArgs(tc.p)
		if err != nil || strings.Join(args, " ") != tc.want {
			t.Errorf("AddArgs(%+v) = %v, %v", tc.p, args, err)
		}
	}
	if _, err := AddArgs(protocol.FirewallRuleAddParams{Action: "allow", Port: 1, Proto: "tcp", From: &bad}); err == nil {
		t.Error("a bad source should be refused")
	}
}

type fakeUFW struct{ calls []string }

func (f *fakeUFW) run(_ context.Context, args ...string) ([]byte, error) {
	f.calls = append(f.calls, strings.Join(args, " "))
	return []byte(numbered), nil
}

func newService(f *fakeUFW) *Service {
	return &Service{
		Run:       f.run,
		Installed: func() bool { return true },
		SSHPorts:  func(context.Context) ([]int, error) { return []int{22}, nil },
		Audit:     func(audit.Event) {},
	}
}

func code(err error) protocol.RpcErrorCode {
	var e *rpc.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func TestGuards(t *testing.T) {
	f := &fakeUFW{}
	s := newService(f)
	ctx := context.Background()
	if _, err := s.Delete(ctx, rpc.Caller{}, protocol.FirewallRuleDeleteParams{Number: 1}); code(err) != protocol.RpcErrorCodeConflict {
		t.Fatalf("deleting the last IPv4 SSH rule: %v", err)
	}
	if _, err := s.Add(ctx, rpc.Caller{}, protocol.FirewallRuleAddParams{Action: "deny", Port: 22, Proto: "tcp"}); code(err) != protocol.RpcErrorCodeConflict {
		t.Fatalf("denying SSH: %v", err)
	}
	for _, c := range f.calls {
		if strings.Contains(c, "delete") || strings.HasPrefix(c, "deny") {
			t.Fatalf("ran %q", c)
		}
	}
	if _, err := s.Delete(ctx, rpc.Caller{}, protocol.FirewallRuleDeleteParams{Number: 3}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(f.calls, "|"), "--force delete 3") {
		t.Fatalf("calls = %v", f.calls)
	}
	if _, err := s.Delete(ctx, rpc.Caller{}, protocol.FirewallRuleDeleteParams{Number: 99}); code(err) != protocol.RpcErrorCodeNotFound {
		t.Fatalf("missing rule: %v", err)
	}
}
