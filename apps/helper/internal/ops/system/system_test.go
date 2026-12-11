package system

import "testing"

func TestParseOSRelease(t *testing.T) {
	in := []byte("# comment\nNAME=\"Ubuntu\"\nVERSION_ID=\"24.04\"\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\nID=ubuntu\n\nBAD LINE\n")
	got := ParseOSRelease(in)
	if got["PRETTY_NAME"] != "Ubuntu 24.04.1 LTS" || got["ID"] != "ubuntu" || got["VERSION_ID"] != "24.04" {
		t.Fatalf("unexpected: %v", got)
	}
}
