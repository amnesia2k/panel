package recipes

import "testing"

func TestShadowPasswordUsable(t *testing.T) {
	shadow := []byte("root:$y$j9T$abc:19000:0:99999:7:::\n" +
		"alice:$6$salt$hash:19000:0:99999:7:::\n" +
		"ubuntu:!:19000:0:99999:7:::\n" +
		"locked:!$6$salt$hash:19000::::::\n" +
		"svc:*:19000::::::\n" +
		"empty::19000::::::\n")
	cases := map[string]bool{"alice": true, "root": true, "ubuntu": false, "locked": false, "svc": false, "empty": false, "nobody": false}
	for user, want := range cases {
		if got := ShadowPasswordUsable(shadow, user); got != want {
			t.Errorf("%s: got %v, want %v", user, got, want)
		}
	}
}
