package explorer

import (
	"os"
	"time"
)

// upload is one upload in progress, staged in <StateDir>/uploads/<id>.
type upload struct {
	id, user string
	dest     string
	w        actor
	replace  bool
	size     int64
	received int64
	next     int
	file     *os.File
	touched  time.Time
	finished bool
}

// download is one file or folder archive being read back.
type download struct {
	id, user string
	name     string
	file     *os.File
	size     int64
	job      *fileJob // set for a folder archive being written
	staging  string
	touched  time.Time
}
