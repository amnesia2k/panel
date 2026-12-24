package dockerapi

// Container is one entry of GET /containers/json.
type Container struct {
	ID      string            `json:"Id"`
	Names   []string          `json:"Names"`
	Image   string            `json:"Image"`
	State   string            `json:"State"`
	Status  string            `json:"Status"`
	Created int64             `json:"Created"`
	Ports   []Port            `json:"Ports"`
	Labels  map[string]string `json:"Labels"`
}

// Port is one exposed or published port.
type Port struct {
	IP          string `json:"IP"`
	PrivatePort int    `json:"PrivatePort"`
	PublicPort  int    `json:"PublicPort"`
	Type        string `json:"Type"`
}

// Image is one entry of GET /images/json. Containers is -1 when Docker
// didn't count.
type Image struct {
	ID         string   `json:"Id"`
	RepoTags   []string `json:"RepoTags"`
	Size       int64    `json:"Size"`
	Created    int64    `json:"Created"`
	Containers int      `json:"Containers"`
}

// Volume is one entry of GET /volumes.
type Volume struct {
	Name       string            `json:"Name"`
	Driver     string            `json:"Driver"`
	Mountpoint string            `json:"Mountpoint"`
	Labels     map[string]string `json:"Labels"`
}

// Network is one entry of GET /networks.
type Network struct {
	ID     string            `json:"Id"`
	Name   string            `json:"Name"`
	Driver string            `json:"Driver"`
	Scope  string            `json:"Scope"`
	Labels map[string]string `json:"Labels"`
}

// Stats is the part of one stats sample the panel uses.
type Stats struct {
	CPU struct {
		Usage struct {
			Total uint64 `json:"total_usage"`
		} `json:"cpu_usage"`
		System uint64 `json:"system_cpu_usage"`
		Online int    `json:"online_cpus"`
	} `json:"cpu_stats"`
	Memory struct {
		Usage uint64            `json:"usage"`
		Limit uint64            `json:"limit"`
		Stats map[string]uint64 `json:"stats"`
	} `json:"memory_stats"`
}

// Inspect is the part of GET /containers/{id}/json the panel uses.
type Inspect struct {
	Config struct {
		Tty bool `json:"Tty"`
	} `json:"Config"`
}

// MemoryUsed is what `docker stats` shows: usage minus the page cache
// (inactive_file on cgroup v2, total_inactive_file on v1).
func (s Stats) MemoryUsed() uint64 {
	cache := s.Memory.Stats["inactive_file"]
	if v, ok := s.Memory.Stats["total_inactive_file"]; ok {
		cache = v
	}
	if cache > s.Memory.Usage {
		return s.Memory.Usage
	}
	return s.Memory.Usage - cache
}
