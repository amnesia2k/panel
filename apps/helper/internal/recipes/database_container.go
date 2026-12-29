package recipes

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// The database container steps (PLAN.md 5.9.6, the container route): any
// engine and version the catalog lists, from its official image, run by
// Docker Compose in /srv/panel-databases/<name>.
const (
	// StepDatabaseContainer writes the folder's compose.yaml and .env and
	// starts the container. Its inputs are read by name
	// (containerInputTypes).
	StepDatabaseContainer StepKind = "database.container"
	// StepDatabaseContainerRemove stops and removes one, deleting its data
	// volume only when its name was typed again.
	StepDatabaseContainerRemove StepKind = "database.container-remove"
)

const (
	containerRoot          = "/srv/panel-databases"
	containerProjectPrefix = "panel-db-"
	// containerLabel marks the containers the panel started, so the
	// databases list can say so (ops/databases.FromDocker).
	containerLabel        = "panel.managed"
	containerLabelValue   = "database-container"
	containerSecretEnv    = "PANEL_DB_PASSWORD" // #nosec G101 -- a variable name, not a credential
	containerComposeFile  = "compose.yaml"
	containerEnvFile      = ".env"
	containerRecipeID     = "database-container"
	containerPortsToTry   = 100
	containerMemoryShare  = 2  // the container may use 1/containerMemoryShare of the RAM
	containerMemoryRounds = 64 // MiB: limits are rounded down to a multiple
)

// The step's inputs, by name.
var (
	containerInputTypes       = map[string]InputType{"image": InputChoice, "name": InputSlug, "port": InputInteger, "password": InputPassword}
	containerRemoveInputTypes = map[string]InputType{"name": InputSlug, "confirm_name": InputLogin}
)

// containerPasswordPattern keeps the password literal everywhere it goes:
// no $ (Compose interpolation), no quotes, # or spaces (.env syntax), no \.
var containerPasswordPattern = regexp.MustCompile(`^[A-Za-z0-9._~+=@%^*!,:?/-]+$`)

// containerPlugins are where Docker's CLI finds the Compose plugin: Docker's
// docker-compose-plugin and Ubuntu's docker-compose-v2 use the first,
// some distributions the second.
var containerPlugins = []string{"/usr/libexec/docker/cli-plugins/docker-compose", "/usr/lib/docker/cli-plugins/docker-compose"}

// ContainerChange is the database container a change starts or removes.
// The password is never part of it (Change.Secret).
type ContainerChange struct {
	Name string
	// Image is the catalog's choice ("postgres:17"), a key of
	// containerImages.
	Image     string `json:",omitempty"`
	Port      int    `json:",omitempty"`
	MemoryMiB int    `json:",omitempty"`
	// DeleteData (remove) deletes the named volume too.
	DeleteData bool `json:",omitempty"`
}

func (c ContainerChange) dir() string     { return containerRoot + "/" + c.Name }
func (c ContainerChange) project() string { return containerProjectPrefix + c.Name }

func checkContainerInputs(inputs map[string]*Input) error {
	if err := checkInputSet(inputs, containerInputTypes); err != nil {
		return err
	}
	for _, o := range inputs["image"].Options {
		if _, ok := containerImages[o]; !ok {
			return fmt.Errorf("image: %q isn't an image the helper knows", o)
		}
	}
	return nil
}

func (pl *planner) databaseContainer() error {
	key := pl.values["image"].(string)
	img := containerImages[key]
	cc := ContainerChange{Name: pl.values["name"].(string), Image: key}
	if err := pl.containerDocker(); err != nil {
		return err
	}
	if !slices.Contains(img.arches(), goArch) {
		return &BlockedError{Reason: fmt.Sprintf("%s publishes its image for %s only; this server is %s.", img.Title, strings.Join(img.arches(), " and "), goArch)}
	}
	ours, err := pl.containerFolder(cc)
	if err != nil {
		return err
	}
	if ours != "" {
		// Planning again after the job (or on a second visit): it is
		// there, whatever image the form now shows.
		pl.unchanged(fmt.Sprintf("%s is already set up in %s (%s)", cc.Name, cc.dir(), ours))
		return nil
	}
	swap, err := pl.probe.Swap(pl.ctx)
	if err != nil {
		return err
	}
	totalMiB := int(swap.MemBytes >> 20)
	if totalMiB < img.MinMemoryMiB {
		return &BlockedError{Reason: memoryReason(img.Title, img.MinMemoryMiB, totalMiB)}
	}
	cc.MemoryMiB = max(totalMiB/containerMemoryShare/containerMemoryRounds*containerMemoryRounds, containerMemoryRounds)
	if cc.Port, err = pl.containerPort(img, pl.values["port"].(int)); err != nil {
		return err
	}
	password := pl.values["password"].(string)
	login := "the password you entered"
	if img.NoPassword {
		// Two statements: gosec reads a string next to "password" in one
		// assignment as a hard-coded credential.
		password = ""
		login = "no login (the image has no password setting)"
		pl.warn(img.Title + "'s official image has no setting for a password: it accepts connections without a login, " +
			"from this server only (127.0.0.1). The password in the form isn't used.")
	} else if err := checkContainerPassword(img, password); err != nil {
		return err
	}
	account := "account " + img.Account + " and "
	if img.Account == "" {
		account = "no account name, "
	}
	if img.MaxMapCount > 0 {
		if err := pl.containerMaxMapCount(cc, img); err != nil {
			return err
		}
	}
	heap := ""
	if img.MemoryEnv != nil {
		heap = fmt.Sprintf(" (Java heap %d MB)", containerHeapMiB(cc.MemoryMiB))
	}
	pl.change(Change{Kind: StepDatabaseContainer, Container: &cc, Secret: password, Summary: fmt.Sprintf(
		"Write %s/%s and a root-only %s with the password, then start %s from its official image (pinned by digest): "+
			"port %d on 127.0.0.1 only, %s%s, data in the Docker volume %s_data, memory capped at %d MB%s",
		cc.dir(), containerComposeFile, containerEnvFile, img.Title, cc.Port, account, login, cc.project(), cc.MemoryMiB, heap)})
	return nil
}

// containerSysctlFile keeps one container's kernel setting after a
// reboot; one per container, so deleting one leaves the others' in place.
func containerSysctlFile(name string) string { return "/etc/sysctl.d/60-panel-db-" + name + ".conf" }

// maxMapCountPath is the kernel's vm.max_map_count, as /proc shows it.
const maxMapCountPath = "/proc/sys/vm/max_map_count"

// containerMaxMapCount raises the host's vm.max_map_count for a search
// engine: containers share the host's kernel, so the image can't. A
// higher value (Elastic's own package sets 1048576) is left as it is.
func (pl *planner) containerMaxMapCount(cc ContainerChange, img containerImage) error {
	current, _, exists, err := pl.probe.ReadFile(pl.ctx, maxMapCountPath)
	if err != nil {
		return err
	}
	if !exists {
		return &BlockedError{Reason: "This kernel has no vm.max_map_count setting, which " + img.Title + " needs."}
	}
	have, err := strconv.Atoi(strings.TrimSpace(string(current)))
	if err != nil {
		return fmt.Errorf("read vm.max_map_count: %w", err)
	}
	if have >= img.MaxMapCount {
		pl.unchanged(fmt.Sprintf("vm.max_map_count is %d already (%s needs %d)", have, img.Title, img.MaxMapCount))
		return nil
	}
	want := strconv.Itoa(img.MaxMapCount)
	body := fmt.Sprintf("# %s in the container %s maps its index files into memory and refuses to start\n"+
		"# below this (it was %d).\nvm.max_map_count = %s\n", img.Title, cc.Name, have, want)
	if err := planWrite(pl.ctx, pl.plan, Step{Kind: StepFileWrite, Path: containerSysctlFile(cc.Name), Mode: defaultFileMode},
		FileContent(containerRecipeID, Step{}, body), pl.probe); err != nil {
		return err
	}
	pl.change(Change{Kind: StepSysctlSet, Settings: map[string]string{"vm.max_map_count": want},
		FromSettings: map[string]string{"vm.max_map_count": strconv.Itoa(have)},
		Summary:      fmt.Sprintf("Apply now: vm.max_map_count = %s (it is %d)", want, have)})
	return nil
}

// containerDocker blocks the plan until Docker and its Compose plugin are
// installed.
func (pl *planner) containerDocker() error {
	installed, err := pl.packages()
	if err != nil {
		return err
	}
	if !installed["docker-ce"] && !installed["docker.io"] && !installed["moby-engine"] {
		return &BlockedError{Reason: "Docker isn't installed. Apply Docker in Server setup first."}
	}
	for _, p := range containerPlugins {
		if _, exists, err := pl.probe.Readlink(pl.ctx, p); err != nil {
			return err
		} else if exists {
			return nil
		}
	}
	return &BlockedError{Reason: "Docker Compose isn't installed (the docker compose command). Install docker-compose-v2 (Ubuntu), or switch to Docker's own packages in Server setup."}
}

// containerFolder returns the image the panel's compose.yaml in the folder
// names, "" when there is no folder. A folder or Compose project someone
// else made is an input error: the name is taken.
func (pl *planner) containerFolder(cc ContainerChange) (string, error) {
	taken := InputErrors{{Field: "name", Message: "Something else already uses the name " + cc.Name + " (" + cc.dir() + "). Choose another name."}}
	content, _, exists, err := pl.probe.ReadFile(pl.ctx, cc.dir()+"/"+containerComposeFile)
	if err != nil {
		return "", err
	}
	if exists {
		image := composeImage(string(content))
		if image == "" {
			return "", taken
		}
		return image, nil
	}
	info, err := pl.probe.DirInfo(pl.ctx, cc.dir())
	if err != nil {
		return "", err
	}
	if info.Exists {
		return "", taken
	}
	containers, err := pl.probe.Containers(pl.ctx)
	if err != nil {
		return "", err
	}
	for _, c := range containers {
		if c.Project == cc.project() {
			return "", InputErrors{{Field: "name", Message: "Docker already has a Compose project named " + cc.project() + ". Choose another name."}}
		}
	}
	return "", nil
}

// composeImageLine is the label the panel writes into its compose.yaml;
// a file without it isn't the panel's.
var composeImageLine = regexp.MustCompile(`(?m)^      panel\.database\.image: "([a-z0-9][a-z0-9+._:-]{0,62})"$`)

func composeImage(content string) string {
	if !strings.Contains(content, containerLabel+": "+containerLabelValue) {
		return ""
	}
	if m := composeImageLine.FindStringSubmatch(content); m != nil {
		return m[1]
	}
	return ""
}

// containerPort is the port asked for, refused when taken, or for 0 the
// engine's usual port or the first free one after it.
func (pl *planner) containerPort(img containerImage, want int) (int, error) {
	used := map[int]bool{}
	listening, err := pl.probe.Listening(pl.ctx)
	if err != nil {
		return 0, err
	}
	for _, l := range listening {
		used[l.Port] = true
	}
	containers, err := pl.probe.Containers(pl.ctx)
	if err != nil {
		return 0, err
	}
	for _, c := range containers {
		for _, p := range c.Ports {
			used[p] = true
		}
	}
	if want != 0 {
		if used[want] {
			return 0, InputErrors{{Field: "port", Message: fmt.Sprintf("Port %d is already in use on this server. Choose another, or 0 for the first free one.", want)}}
		}
		return want, nil
	}
	for p := img.Port; p < img.Port+containerPortsToTry; p++ {
		if !used[p] {
			return p, nil
		}
	}
	return 0, InputErrors{{Field: "port", Message: "No free port near " + fmt.Sprint(img.Port) + ". Enter one."}}
}

func checkContainerPassword(img containerImage, password string) error {
	if password == "" {
		return InputErrors{{Field: "password", Message: "Enter a password for the database's admin account"}}
	}
	if !containerPasswordPattern.MatchString(password) {
		return InputErrors{{Field: "password", Message: "Use letters, digits and . _ ~ + = @ % ^ * ! , : ? / - only (no spaces, quotes, $ or #)"}}
	}
	if img.Strong {
		return checkSearchPassword("password", password)
	}
	if img.Complex {
		kinds := 0
		for _, set := range []string{"abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "0123456789"} {
			if strings.ContainsAny(password, set) {
				kinds++
			}
		}
		if strings.ContainsFunc(password, func(r rune) bool {
			return !strings.ContainsRune("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", r)
		}) {
			kinds++
		}
		if kinds < 3 {
			return InputErrors{{Field: "password", Message: img.Title + " needs three of: lower-case letters, upper-case letters, digits, symbols"}}
		}
	}
	return nil
}

func (pl *planner) databaseContainerRemove() error {
	cc := ContainerChange{Name: pl.values["name"].(string)}
	content, _, exists, err := pl.probe.ReadFile(pl.ctx, cc.dir()+"/"+containerComposeFile)
	if err != nil {
		return err
	}
	image := ""
	if exists {
		image = composeImage(string(content))
	}
	if image == "" {
		return InputErrors{{Field: "name", Message: "The panel started no database container named " + cc.Name}}
	}
	confirm := pl.values["confirm_name"].(string)
	if confirm != "" && confirm != cc.Name {
		return InputErrors{{Field: "confirm_name", Message: "That isn't the name. Type " + cc.Name + " to delete the data too, or leave it empty to keep it."}}
	}
	cc.Image = image
	cc.DeleteData = confirm == cc.Name
	summary := "Stop and remove the container " + cc.Name + " (" + image + ") and delete " + cc.dir()
	if cc.DeleteData {
		summary += ", and delete its data volume " + cc.project() + "_data (this can't be undone)"
	} else {
		pl.unchanged("The data volume " + cc.project() + "_data is kept: a new container with the same name uses it again")
	}
	pl.change(Change{Kind: StepDatabaseContainerRemove, Container: &cc, Summary: summary})
	// A search engine's kernel setting goes with its container. The
	// running value stays until the next restart: lowering it now could
	// break something else that started meanwhile.
	sysctl, mode, exists, err := pl.probe.ReadFile(pl.ctx, containerSysctlFile(cc.Name))
	if err != nil {
		return err
	}
	if exists && strings.Contains(firstLine(string(sysctl)), "Managed by Panel (recipe ") {
		prev := string(sysctl)
		pl.change(Change{Kind: StepFileRemove, Path: containerSysctlFile(cc.Name), Previous: &prev, Mode: modeString(mode),
			Summary: "Delete " + containerSysctlFile(cc.Name) + ", the container's vm.max_map_count (the running value stays until the next restart)"})
	}
	return nil
}
