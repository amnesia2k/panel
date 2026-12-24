package docker

import (
	"slices"
	"strings"

	"panel/helper/internal/dockerapi"
	"panel/helper/internal/protocol"
)

// ToContainer turns Docker's entry into the panel's. Docker lists a
// published port once for IPv4 and once for IPv6; it is shown once.
func ToContainer(c dockerapi.Container) protocol.DockerContainer {
	name := c.ID
	if len(c.Names) > 0 {
		name = strings.TrimPrefix(c.Names[0], "/")
	}
	out := protocol.DockerContainer{
		ID: c.ID, Name: name, Image: c.Image, State: c.State, Status: c.Status, Created: int(c.Created),
		Ports:   []protocol.DockerPort{},
		Project: label(c.Labels, labelProject), Service: label(c.Labels, labelService), WorkingDir: label(c.Labels, labelDir),
	}
	type key struct {
		private, public int
		kind            string
	}
	seen := map[key]bool{}
	for _, p := range c.Ports {
		k := key{p.PrivatePort, p.PublicPort, p.Type}
		if seen[k] {
			continue
		}
		seen[k] = true
		port := protocol.DockerPort{Private: p.PrivatePort, Type: p.Type}
		if p.PublicPort > 0 {
			public := p.PublicPort
			port.Public = &public
		}
		if p.IP != "" {
			ip := p.IP
			port.Ip = &ip
		}
		out.Ports = append(out.Ports, port)
	}
	slices.SortFunc(out.Ports, func(a, b protocol.DockerPort) int { return a.Private - b.Private })
	return out
}

// ToImage drops the "<none>:<none>" tag Docker gives an untagged image.
func ToImage(img dockerapi.Image) protocol.DockerImage {
	tags := []string{}
	for _, t := range img.RepoTags {
		if t != "<none>:<none>" {
			tags = append(tags, t)
		}
	}
	return protocol.DockerImage{ID: img.ID, Tags: tags, Size: int(img.Size), Created: int(img.Created), Containers: img.Containers}
}

// ToStat keeps the counters the page needs for CPU and memory.
func ToStat(id string, st dockerapi.Stats) protocol.DockerStat {
	return protocol.DockerStat{
		ID: id, CpuTotal: float64(st.CPU.Usage.Total), SystemTotal: float64(st.CPU.System), OnlineCpus: st.CPU.Online,
		MemoryUsed: float64(st.MemoryUsed()), MemoryLimit: float64(st.Memory.Limit),
	}
}

// label returns a label's value, or nil when it isn't set.
func label(labels map[string]string, key string) *string {
	if v, ok := labels[key]; ok && v != "" {
		return &v
	}
	return nil
}
