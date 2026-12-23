package recipes

import (
	"slices"
	"strings"
	"testing"
)

func TestDetectNodeApp(t *testing.T) {
	d := Detect(map[string]string{
		"package.json": `{"scripts":{"build":"next build","start":"next start -p 4000"},"dependencies":{"next":"15","@prisma/client":"6"},"engines":{"node":">=22"}}`,
		".nvmrc":       "lts/jod",
	}, []string{"package.json", "package-lock.json", ".nvmrc", ".env.example"})
	if d.Runtime != RuntimePM2 || d.Install != "npm ci" || d.Build != "npm run build" || d.Start != "npm start" || d.Port != 4000 {
		t.Fatalf("%+v", d)
	}
	if d.NodeVersion != "22" || d.Migrate != "npx prisma migrate deploy" || !d.EnvExample {
		t.Fatalf("%+v", d)
	}
	d = Detect(map[string]string{"package.json": `{"main":"server.js","engines":{"node":"18.x"}}`}, []string{"package.json", "yarn.lock"})
	if d.Start != "node server.js" || !strings.Contains(d.Install, "yarn") || d.NodeVersion != "default" || len(d.Warnings) == 0 {
		t.Fatalf("%+v", d)
	}
}

func TestDetectComposeWarnsAboutOpenPorts(t *testing.T) {
	d := Detect(map[string]string{"compose.yaml": `
services:
  web:
    build: .
    ports: ["8080:80"]
  db:
    image: postgres
    ports:
      - "127.0.0.1:5432:5432"
`}, []string{"compose.yaml", "Dockerfile"})
	if d.Runtime != RuntimeCompose || d.Port != 8080 || len(d.Warnings) != 1 || !strings.Contains(d.Warnings[0], "127.0.0.1:8080") {
		t.Fatalf("%+v", d)
	}
	d = Detect(map[string]string{"docker-compose.yml": "services:\n  w:\n    ports:\n      - published: 3000\n        target: 3000\n        host_ip: 127.0.0.1\n"}, nil)
	if d.Port != 3000 || len(d.Warnings) != 0 {
		t.Fatalf("%+v", d)
	}
}

func TestDetectOthers(t *testing.T) {
	if d := Detect(map[string]string{"requirements.txt": "flask\ngunicorn\n"}, nil); !strings.Contains(d.Start, "gunicorn") || !strings.Contains(d.Install, ".venv") {
		t.Fatalf("%+v", d)
	}
	if d := Detect(map[string]string{"go.mod": "module x"}, nil); d.Start != "./app" {
		t.Fatalf("%+v", d)
	}
	if d := Detect(nil, []string{"Dockerfile"}); len(d.Warnings) == 0 {
		t.Fatal("a Dockerfile alone needs a warning")
	}
}

func TestParseInspect(t *testing.T) {
	files, tree := ParseInspect("noise\n==> FILE package.json\n{\"a\":1}\n\n==> FILE .nvmrc\n22\n\n==> TREE\npackage.json\nsrc/index.js\n")
	if files["package.json"] != "{\"a\":1}\n" || files[".nvmrc"] != "22\n" || !slices.Equal(tree, []string{"package.json", "src/index.js"}) {
		t.Fatalf("%q %v", files, tree)
	}
}

func TestParseSS(t *testing.T) {
	ports := ParseSS([]byte(`LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=1,fd=6))
LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=2,fd=14))
LISTEN 0 511 [::]:80 [::]:* users:(("nginx",pid=1,fd=7))
LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=3,fd=20))
`))
	if len(ports) != 4 || ports[0].Port != 53 || ports[0].Address != "127.0.0.53" || ports[3].Program != "node" {
		t.Fatalf("%+v", ports)
	}
}
