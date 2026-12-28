package recipes

import "strings"

// Settings › Panel address: the panel itself on a domain with a free HTTPS
// certificate, through the Sites engine. Nginx forwards only the panel's
// base path to the panel's own listener on 127.0.0.1; the panel keeps
// answering on its own port as before, so a broken domain or certificate
// never locks anyone out. Deleting the site (Sites › Delete, or undoing the
// job) leaves the panel as it was.

// StepPanelDomain plans the panel's site from the panel-domain form.
const StepPanelDomain StepKind = "panel.domain"

// panelUploadMB covers the code editor's largest save (3 MB) with room for
// the JSON around it.
const panelUploadMB = 16

// panelDomainInputTypes are panel-domain's inputs.
var panelDomainInputTypes = map[string]InputType{
	"domain": InputHostname, "staging": InputBool,
	// The same short file name and last-step editor as any site.
	"file_name": InputFileName, "custom_config": InputNginxConfig,
}

func init() { allowedFields[StepPanelDomain] = []string{} }

// panelBaseReader is the prober's view of the panel's base path, from the
// config file. Probers that don't know it (tests of other steps) can't plan
// a panel domain.
type panelBaseReader interface{ PanelBasePath() string }

// PanelBasePath is from the config file.
func (p SystemProber) PanelBasePath() string { return p.PanelBase }

func (pl *planner) panelDomain(Step) error {
	reader, ok := pl.probe.(panelBaseReader)
	base := ""
	if ok {
		base = reader.PanelBasePath()
	}
	if base == "" {
		return &BlockedError{Reason: "The panel's base path isn't in /etc/panel/config.toml (server.base_path), so there is nothing to forward to."}
	}
	domain, _ := pl.values["domain"].(string)
	if !strings.Contains(domain, ".") || strings.ToLower(domain) != domain {
		return InputErrors{{Field: "domain", Message: "must be a lower-case domain like panel.example.com"}}
	}
	_, files, err := ListSites(pl.ctx, pl.probe)
	if err != nil {
		return err
	}
	for _, f := range files {
		if f.Settings != nil && f.Settings.Upstream == UpstreamPanel && f.Settings.Domain != domain {
			return &BlockedError{Reason: "The panel is already on " + f.Settings.Domain + ". Delete that site first (Sites › Delete): the panel answers on one domain at a time."}
		}
	}
	staging, _ := pl.values["staging"].(bool)
	file, _ := pl.values["file_name"].(string)
	if file == "" {
		file = defaultSiteFile(domain)
	}
	custom, _ := pl.values["custom_config"].(string)
	return pl.planSite(SiteSettings{
		Domain: domain, Upstream: UpstreamPanel, Port: pl.probe.PanelPort(), BasePath: base,
		HTTPS: true, WebSocket: true, MaxUploadMB: panelUploadMB, Enabled: true, Staging: staging,
		File: file,
	}, custom)
}
