package jobs

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"

	"panel/helper/internal/recipes"
)

// sshdMachine answers sshd -T from the panel's file, as sshd's Match
// blocks would, unless broken says sshd ignores the file. rejects makes
// sshd -t refuse the file while it lists deploy.
type sshdMachine struct {
	*machine
	broken  bool
	rejects bool
}

func (m *sshdMachine) Run(ctx context.Context, argv []string, out io.Writer) error {
	content, _, _, _ := m.ReadFile(ctx, recipes.PanelUsersFile)
	if m.rejects && strings.Join(argv, " ") == "/usr/sbin/sshd -t" && strings.Contains(string(content), "deploy") {
		m.mu.Lock()
		m.ran = append(m.ran, "/usr/sbin/sshd -t (refused)")
		m.mu.Unlock()
		return errors.New("exited with code 255")
	}
	return m.machine.Run(ctx, argv, out)
}

func (m *sshdMachine) User(_ context.Context, name string) (recipes.UserInfo, error) {
	if name == "deploy" {
		return recipes.UserInfo{Exists: true, Home: "/home/deploy"}, nil
	}
	return recipes.UserInfo{}, nil
}
func (m *sshdMachine) PasswordUsable(context.Context, string) (bool, error) { return true, nil }
func (m *sshdMachine) UnitExists(context.Context, string) (bool, error)     { return true, nil }
func (m *sshdMachine) SSHEffective(ctx context.Context, user string) (recipes.SSHSettings, error) {
	value := "no"
	content, _, _, _ := m.ReadFile(ctx, recipes.PanelUsersFile)
	if user != "" && !m.broken && recipes.ParsePanelUsers(string(content))[user] == recipes.PasswordLoginAllowed {
		value = "yes"
	}
	return recipes.SSHSettings{"port": {"22"}, "passwordauthentication": {value}}, nil
}

func runPasswordLogin(t *testing.T, m *sshdMachine) (*Runner, *recipes.Recipe, *Job) {
	t.Helper()
	runner, _, _ := setup(t, m.machine)
	runner.Probe = m
	runner.NewExecutor = func(string) recipes.Executor { return m }
	c, err := recipes.LoadCatalog()
	if err != nil {
		t.Fatal(err)
	}
	r, _ := c.Get("ssh-password-login")
	inputs := map[string]any{"username": "deploy", "mode": "allowed"}
	p, err := recipes.MakePlan(context.Background(), r, inputs, m)
	if err != nil {
		t.Fatal(err)
	}
	job, err := runner.Start(context.Background(), r, inputs, p.Hash(), "alice")
	if err != nil {
		t.Fatal(err)
	}
	runner.Wait()
	got, _, _, _ := runner.Get(job.ID, 0)
	return runner, r, got
}

func TestPasswordLoginJobChecksAndUndoes(t *testing.T) {
	m := &sshdMachine{machine: newMachine()}
	runner, r, job := runPasswordLogin(t, m)
	if job.State != StateSucceeded {
		t.Fatalf("state %s: %s", job.State, job.Error)
	}
	if !strings.Contains(m.files[recipes.PanelUsersFile], "Match User deploy\n    PasswordAuthentication yes\nMatch all\n") {
		t.Fatalf("file:\n%s", m.files[recipes.PanelUsersFile])
	}
	ran := strings.Join(m.ran, "\n")
	if !strings.Contains(ran, "sshd -t") || !strings.Contains(ran, "try-reload-or-restart ssh.service") || strings.Contains(ran, "systemctl restart") {
		t.Fatalf("ran %v", m.ran)
	}
	undo, err := runner.StartUndo(context.Background(), r, job.ID, "alice")
	if err != nil {
		t.Fatal(err)
	}
	runner.Wait()
	if got, _, _, _ := runner.Get(undo.ID, 0); got.State != StateSucceeded {
		t.Fatalf("undo %s: %s", got.State, got.Error)
	}
	if _, ok := m.files[recipes.PanelUsersFile]; ok {
		t.Fatal("undo left the file")
	}
}

func TestRejectedSettingsArePutBack(t *testing.T) {
	m := &sshdMachine{machine: newMachine()}
	m.rejects = true
	_, _, job := runPasswordLogin(t, m)
	if job.State != StateRolledBack {
		t.Fatalf("state %s", job.State)
	}
	if _, ok := m.files[recipes.PanelUsersFile]; ok {
		t.Fatal("file left after sshd -t refused it")
	}
	if strings.Contains(strings.Join(m.ran, "\n"), "try-reload-or-restart ssh.service") && !strings.HasSuffix(m.ran[len(m.ran)-1], "ssh.service") {
		t.Fatalf("ran %v", m.ran)
	}
}

func TestWrongSSHDAnswerIsPutBack(t *testing.T) {
	m := &sshdMachine{machine: newMachine(), broken: true}
	_, _, job := runPasswordLogin(t, m)
	if job.State != StateRolledBack || !strings.Contains(job.Error, "deploy") {
		t.Fatalf("state %s: %s", job.State, job.Error)
	}
	if _, ok := m.files[recipes.PanelUsersFile]; ok {
		t.Fatal("file left after the check failed")
	}
	// The reload after the restore brings sshd back to the old settings.
	if last := m.ran[len(m.ran)-1]; !strings.Contains(last, "try-reload-or-restart ssh.service") {
		t.Fatalf("last command %q", last)
	}
}
