package recipes

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"slices"
	"strings"
	"syscall"
)

// undoContainerDown stops a database container the job started and removes
// its files, keeping the data volume.
const undoContainerDown = "database.container-down"

// checkContainerChange re-checks what a journaled change names before
// anything runs as root with it.
func checkContainerChange(cc *ContainerChange, needImage bool) (containerImage, error) {
	if cc == nil || !slugPattern.MatchString(cc.Name) {
		return containerImage{}, errors.New("bad database container name")
	}
	if !needImage {
		return containerImage{}, nil
	}
	img, ok := containerImages[cc.Image]
	if !ok || cc.Port < 1 || cc.Port > 65535 || cc.MemoryMiB < 1 {
		return containerImage{}, fmt.Errorf("bad database container %q", cc.Image)
	}
	return img, nil
}

// composeCommand runs docker compose on the folder's compose.yaml. Compose
// reads .env from the same folder, for the ${...} in the file.
func composeCommand(cc ContainerChange, args ...string) []string {
	return append([]string{dockerBin, "compose", "--project-name", cc.project(), "--file", cc.dir() + "/" + containerComposeFile}, args...)
}

func (a *Applier) applyDatabaseContainer(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	img, err := checkContainerChange(c.Container, true)
	if err != nil {
		return Undo{}, err
	}
	cc := *c.Container
	if img.NoPassword != (c.Secret == "") || (c.Secret != "" && !containerPasswordPattern.MatchString(c.Secret)) {
		return Undo{}, errors.New("the password has characters .env can't hold")
	}
	undo := Undo{Kind: undoContainerDown, Path: cc.dir(), Target: cc.project(),
		Summary: "Stop and remove the container and delete " + cc.dir() + "; the data volume " + cc.project() + "_data is kept"}
	// /srv comes with Debian and Ubuntu; made here only if a minimal image
	// left it out. The folders are root's alone: .env holds the password.
	for _, d := range []struct {
		path string
		mode fs.FileMode
	}{{"/srv", 0o755}, {containerRoot, 0o700}, {cc.dir(), 0o700}} {
		if err := a.Exec.MakeDir(d.path, d.mode, ""); err != nil {
			return undo, err
		}
	}
	if err := a.Exec.WriteFile(cc.dir()+"/"+containerEnvFile, []byte(containerEnv(img, c.Secret)), 0o600); err != nil {
		return undo, err
	}
	if err := a.Exec.WriteFile(cc.dir()+"/"+containerComposeFile, []byte(renderCompose(cc, img)), 0o600); err != nil {
		return undo, err
	}
	// --wait returns once the container runs, and fails the job (so undo
	// cleans up) when it exits instead: a bad setting shows here, not
	// later as a database that never answers.
	return undo, a.Exec.Run(ctx, composeCommand(cc, "up", "--detach", "--wait"), out)
}

func (a *Applier) revertDatabaseContainer(ctx context.Context, u Undo, out io.Writer) error {
	cc := ContainerChange{Name: strings.TrimPrefix(u.Target, containerProjectPrefix)}
	if _, err := checkContainerChange(&cc, false); err != nil || u.Path != cc.dir() {
		return fmt.Errorf("refusing to remove %q", u.Path)
	}
	return a.removeContainer(ctx, cc, out)
}

func (a *Applier) applyDatabaseContainerRemove(ctx context.Context, c Change, out io.Writer) (Undo, error) {
	undo := Undo{Kind: undoNone, Summary: "A removed container isn't started again: apply Database in a container with the same name, and it uses the kept volume (with its old password)"}
	if _, err := checkContainerChange(c.Container, false); err != nil {
		return Undo{}, err
	}
	if c.Container.DeleteData {
		undo.Summary = "Deleted data can't be brought back"
	}
	return undo, a.removeContainer(ctx, *c.Container, out)
}

// removeContainer takes the container down (its volume too when asked),
// then deletes the folder's two files and the folder if nothing else is in
// it.
func (a *Applier) removeContainer(ctx context.Context, cc ContainerChange, out io.Writer) error {
	compose := cc.dir() + "/" + containerComposeFile
	if _, _, exists, err := a.Probe.ReadFile(ctx, compose); err != nil {
		return err
	} else if exists {
		args := []string{"down", "--remove-orphans"}
		if cc.DeleteData {
			args = append(args, "--volumes")
		}
		if err := a.Exec.Run(ctx, composeCommand(cc, args...), out); err != nil {
			return err
		}
	}
	for _, f := range []string{containerEnvFile, containerComposeFile} {
		if err := a.Exec.RemoveFile(cc.dir() + "/" + f); err != nil {
			return err
		}
	}
	err := a.Exec.RemoveFile(cc.dir())
	if errors.Is(err, syscall.ENOTEMPTY) || errors.Is(err, syscall.EEXIST) {
		_, _ = fmt.Fprintf(out, "Left %s in place: it has other files in it\n", cc.dir())
		return nil
	}
	return err
}

// containerEnv is the root-only .env: the password, for the image's own
// variable and for ${PANEL_DB_PASSWORD} in compose.yaml.
func containerEnv(img containerImage, password string) string {
	var b strings.Builder
	b.WriteString(managedMarker("#", containerRecipeID))
	if img.NoPassword {
		b.WriteString("# " + img.Title + "'s image has no password setting: it takes connections from this server without a login.\n")
		return b.String()
	}
	b.WriteString("# The database's admin password. Keep this file root-only.\n")
	fmt.Fprintf(&b, "%s=%s\n", containerSecretEnv, password)
	if img.SecretEnv != containerSecretEnv {
		fmt.Fprintf(&b, "%s=%s%s\n", img.SecretEnv, img.SecretPrefix, password)
	}
	return b.String()
}

// renderCompose writes the container's compose.yaml. Every value is from
// the catalog or checked (name, port, memory), and quoted with %q, whose
// escapes are YAML's for plain ASCII.
func renderCompose(cc ContainerChange, img containerImage) string {
	var b strings.Builder
	b.WriteString(managedMarker("#", containerRecipeID))
	fmt.Fprintf(&b, "# %s, started by the panel. The password is in .env, next to this file.\n", img.Title)
	b.WriteString("# Remove it with the panel (Delete a database container), not by hand: the panel keeps a record.\n")
	b.WriteString("services:\n  db:\n")
	fmt.Fprintf(&b, "    image: %q\n", img.Ref)
	b.WriteString("    restart: unless-stopped\n")
	b.WriteString("    env_file: [" + containerEnvFile + "]\n")
	env := img.Env
	if img.MemoryEnv != nil {
		env = append(slices.Clone(env), img.MemoryEnv(cc.MemoryMiB)...)
	}
	if len(env) > 0 {
		b.WriteString("    environment:\n")
		for _, kv := range env {
			fmt.Fprintf(&b, "      %s: %q\n", kv[0], kv[1])
		}
	}
	if img.Command != nil {
		b.WriteString("    command:\n")
		for _, arg := range img.Command(cc.MemoryMiB) {
			fmt.Fprintf(&b, "      - %q\n", arg)
		}
	}
	b.WriteString("    ports:\n")
	// 127.0.0.1 only: apps on this server reach it, the internet doesn't,
	// and Docker's own firewall rules can't open it past UFW.
	fmt.Fprintf(&b, "      - \"127.0.0.1:%d:%d\"\n", cc.Port, img.Port)
	b.WriteString("    volumes:\n")
	fmt.Fprintf(&b, "      - \"data:%s\"\n", img.Data)
	fmt.Fprintf(&b, "    mem_limit: \"%dm\"\n", cc.MemoryMiB)
	b.WriteString("    labels:\n")
	fmt.Fprintf(&b, "      %s: %s\n", containerLabel, containerLabelValue)
	fmt.Fprintf(&b, "      panel.database.engine: %q\n", img.Engine)
	fmt.Fprintf(&b, "      panel.database.image: %q\n", cc.Image)
	b.WriteString("volumes:\n  data: {}\n")
	return b.String()
}
