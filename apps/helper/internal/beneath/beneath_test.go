package beneath

import (
	"strings"
	"testing"
)

func TestValidRelPath(t *testing.T) {
	for _, ok := range []string{"", "src", "src/app.ts", ".env", ".git/config", "a b/c"} {
		if !ValidRelPath(ok) {
			t.Errorf("refused %q", ok)
		}
	}
	for _, bad := range []string{"/etc/passwd", "..", "../x", "src/../..", "./src", "src/", "src//a", ".", "a\x00b", strings.Repeat("a", 5000)} {
		if ValidRelPath(bad) {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestSortEntries(t *testing.T) {
	e := []Entry{{Name: "b.ts", Kind: KindFile}, {Name: "Src", Kind: KindDir}, {Name: "a.ts", Kind: KindFile}, {Name: ".git", Kind: KindDir}}
	SortEntries(e)
	got := []string{e[0].Name, e[1].Name, e[2].Name, e[3].Name}
	want := []string{".git", "Src", "a.ts", "b.ts"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("%v", got)
		}
	}
}
