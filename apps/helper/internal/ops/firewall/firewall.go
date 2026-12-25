// Package firewall implements the firewall.* methods: UFW's numbered rules,
// and adding or deleting one. A rule that lets SSH in can't be deleted
// while it is the last one, and SSH's port can't be denied: either would
// lock the admin out of the server.
package firewall

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"panel/helper/internal/audit"
	"panel/helper/internal/execx"
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

const (
	ufwBin      = "/usr/sbin/ufw"
	ufwTimeout  = 30 * time.Second
	defaultSSH  = 22
	openSSHName = "OpenSSH"
)

// Runner runs ufw; tests replace it.
type Runner func(ctx context.Context, args ...string) ([]byte, error)

// Service reads and changes UFW's rules.
type Service struct {
	Run Runner
	// Installed reports whether ufw exists.
	Installed func() bool
	// SSHPorts are the ports sshd listens on.
	SSHPorts func(ctx context.Context) ([]int, error)
	Audit    func(audit.Event)
	Now      func() time.Time
}

// New creates the service.
func New(sshPorts func(ctx context.Context) ([]int, error), record func(audit.Event)) *Service {
	return &Service{
		Run: run,
		Installed: func() bool {
			_, err := os.Stat(ufwBin)
			return err == nil
		},
		SSHPorts: sshPorts,
		Audit:    record,
	}
}

// Register adds the methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodFirewallRules, s.Rules)
	rpc.Register(srv, protocol.MethodFirewallRuleAdd, s.Add)
	rpc.Register(srv, protocol.MethodFirewallRuleDelete, s.Delete)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// Rules lists UFW's rules in its own numbering.
func (s *Service) Rules(ctx context.Context, _ rpc.Caller, _ rpc.NoParams) (protocol.FirewallRulesResult, error) {
	out := protocol.FirewallRulesResult{Rules: []protocol.FirewallRule{}, SshPorts: s.sshPorts(ctx)}
	if s.Installed == nil || !s.Installed() {
		return out, nil
	}
	out.Installed = true
	raw, err := s.Run(ctx, "status", "numbered")
	if err != nil {
		return out, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't read the firewall: %v", err)
	}
	out.Active = bytes.Contains(raw, []byte("Status: active"))
	out.Rules = ParseNumbered(raw, out.SshPorts)
	return out, nil
}

// Add adds one rule (methods.json marks it destructive: password first).
func (s *Service) Add(ctx context.Context, c rpc.Caller, p protocol.FirewallRuleAddParams) (protocol.FirewallRulesChangeResult, error) {
	if !s.installed() {
		return protocol.FirewallRulesChangeResult{}, notInstalled()
	}
	ports := s.sshPorts(ctx)
	if p.Action == protocol.FirewallRuleAddParamsActionDeny && slices.Contains(ports, p.Port) && p.Proto != protocol.FirewallRuleAddParamsProtoUdp {
		return protocol.FirewallRulesChangeResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict,
			"Port %d is SSH: denying it would lock you out of the server.", p.Port)
	}
	args, err := AddArgs(p)
	if err != nil {
		return protocol.FirewallRulesChangeResult{}, err
	}
	return s.change(ctx, c, "firewall.ruleAdd", strings.Join(args, " "), args)
}

// Delete removes one rule by its number, unless it is the last way in over SSH.
func (s *Service) Delete(ctx context.Context, c rpc.Caller, p protocol.FirewallRuleDeleteParams) (protocol.FirewallRulesChangeResult, error) {
	if !s.installed() {
		return protocol.FirewallRulesChangeResult{}, notInstalled()
	}
	current, err := s.Rules(ctx, c, rpc.NoParams{})
	if err != nil {
		return protocol.FirewallRulesChangeResult{}, err
	}
	idx := slices.IndexFunc(current.Rules, func(r protocol.FirewallRule) bool { return r.Number == p.Number })
	if idx < 0 {
		return protocol.FirewallRulesChangeResult{}, rpc.Errorf(protocol.RpcErrorCodeNotFound, "There is no rule %d (the list may have changed: reload it).", p.Number)
	}
	if LastSSHRule(current.Rules, current.Rules[idx]) {
		return protocol.FirewallRulesChangeResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict,
			"Rule %d is the last one that lets SSH in: deleting it would lock you out once the firewall is on. Add another SSH rule first.", p.Number)
	}
	args := []string{"--force", "delete", strconv.Itoa(p.Number)}
	return s.change(ctx, c, "firewall.ruleDelete", fmt.Sprintf("delete %d (%s %s %s)", p.Number, current.Rules[idx].To, current.Rules[idx].Action, current.Rules[idx].From), args)
}

func (s *Service) change(ctx context.Context, c rpc.Caller, action, detail string, args []string) (protocol.FirewallRulesChangeResult, error) {
	_, err := s.Run(ctx, args...)
	if s.Audit != nil {
		d := detail
		if err != nil {
			d += ": " + err.Error()
		}
		s.Audit(audit.Event{Time: s.now(), Action: action, User: c.User, OK: err == nil, Detail: d})
	}
	if err != nil {
		return protocol.FirewallRulesChangeResult{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "ufw refused: %v", err)
	}
	rules, err := s.Rules(ctx, c, rpc.NoParams{})
	if err != nil {
		return protocol.FirewallRulesChangeResult{}, err
	}
	return protocol.FirewallRulesChangeResult{Rules: rules.Rules}, nil
}

func (s *Service) installed() bool { return s.Installed != nil && s.Installed() }

func notInstalled() error {
	return rpc.Errorf(protocol.RpcErrorCodeConflict, "UFW isn't installed: set up the firewall in Server setup first.")
}

func (s *Service) sshPorts(ctx context.Context) []int {
	if s.SSHPorts != nil {
		if ports, err := s.SSHPorts(ctx); err == nil && len(ports) > 0 {
			return ports
		}
	}
	return []int{defaultSSH}
}

// AddArgs builds `ufw allow 8080/tcp` or `ufw allow from 10.0.0.0/8 to any
// port 5432 proto tcp`. from must be an address or CIDR.
func AddArgs(p protocol.FirewallRuleAddParams) ([]string, error) {
	action := string(p.Action)
	port := strconv.Itoa(p.Port)
	if p.From == nil || *p.From == "" {
		if p.Proto == protocol.FirewallRuleAddParamsProtoAny {
			return []string{action, port}, nil
		}
		return []string{action, port + "/" + string(p.Proto)}, nil
	}
	from := strings.TrimSpace(*p.From)
	if net.ParseIP(from) == nil {
		if _, _, err := net.ParseCIDR(from); err != nil {
			return nil, rpc.Errorf(protocol.RpcErrorCodeBadRequest, "%q isn't an address or a range like 203.0.113.0/24.", from)
		}
	}
	args := []string{action, "from", from, "to", "any", "port", port}
	if p.Proto != protocol.FirewallRuleAddParamsProtoAny {
		args = append(args, "proto", string(p.Proto))
	}
	return args, nil
}

// numberedLine is "[ 1] 22/tcp     ALLOW IN    Anywhere   # comment".
var numberedLine = regexp.MustCompile(`^\[\s*(\d+)\]\s+(.+?)\s{2,}((?:ALLOW|DENY|LIMIT|REJECT)(?: (?:IN|OUT|FWD))?)\s+(.+?)\s*$`)

// ParseNumbered reads `ufw status numbered`.
func ParseNumbered(raw []byte, sshPorts []int) []protocol.FirewallRule {
	rules := []protocol.FirewallRule{}
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		m := numberedLine.FindStringSubmatch(strings.TrimSpace(sc.Text()))
		if m == nil {
			continue
		}
		n, _ := strconv.Atoi(m[1])
		from, _, _ := strings.Cut(m[4], " # ")
		to := strings.TrimSpace(m[2])
		r := protocol.FirewallRule{Number: n, To: to, Action: m[3], From: strings.TrimSpace(from), V6: strings.Contains(to, "(v6)")}
		if LetsSSHIn(r, sshPorts) {
			yes := true
			r.Ssh = &yes
		}
		rules = append(rules, r)
	}
	return rules
}

// LetsSSHIn is an incoming allow (or limit) rule covering an SSH port.
func LetsSSHIn(r protocol.FirewallRule, sshPorts []int) bool {
	if !(strings.HasPrefix(r.Action, "ALLOW") || strings.HasPrefix(r.Action, "LIMIT")) || strings.HasSuffix(r.Action, "OUT") {
		return false
	}
	target := strings.TrimSpace(strings.Replace(r.To, "(v6)", "", 1))
	if strings.HasPrefix(target, openSSHName) {
		return slices.Contains(sshPorts, defaultSSH)
	}
	spec, _, _ := strings.Cut(target, " ") // "22/tcp on eth0"
	ports, proto, _ := strings.Cut(spec, "/")
	if proto == "udp" {
		return false
	}
	for _, part := range strings.Split(ports, ",") {
		lo, hi, isRange := strings.Cut(part, ":")
		a, errA := strconv.Atoi(lo)
		if errA != nil {
			continue
		}
		b := a
		if isRange {
			if v, err := strconv.Atoi(hi); err == nil {
				b = v
			}
		}
		for _, p := range sshPorts {
			if p >= a && p <= b {
				return true
			}
		}
	}
	return false
}

// LastSSHRule: deleting r would leave no rule letting SSH in (for its IP
// version).
func LastSSHRule(rules []protocol.FirewallRule, r protocol.FirewallRule) bool {
	if r.Ssh == nil || !*r.Ssh {
		return false
	}
	for _, other := range rules {
		if other.Number != r.Number && other.V6 == r.V6 && other.Ssh != nil && *other.Ssh {
			return false
		}
	}
	return true
}

func run(ctx context.Context, args ...string) ([]byte, error) {
	res, err := execx.Run(ctx, execx.Cmd{Path: ufwBin, Args: args, Timeout: ufwTimeout})
	if err != nil {
		return nil, err
	}
	if res.ExitCode != 0 {
		msg := strings.TrimSpace(string(res.Stderr) + " " + string(res.Stdout))
		return nil, errors.New(msg)
	}
	return res.Stdout, nil
}
