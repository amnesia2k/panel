package lsp

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// maxFrame caps one message from a language server. A completion list on a
// big project is a few hundred KB; anything near this is a broken server,
// and reading it whole would let it fill the helper's memory.
const maxFrame = 8 << 20

// errFrame is a stream that isn't LSP's Content-Length framing.
var errFrame = errors.New("not an LSP message")

// readFrame reads one message: headers ("Content-Length: N"), a blank line,
// then N bytes of JSON. Other headers (Content-Type) are allowed and ignored.
func readFrame(r *bufio.Reader) ([]byte, error) {
	length := -1
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return nil, err
		}
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			break
		}
		name, value, ok := strings.Cut(line, ":")
		if !ok {
			return nil, errFrame
		}
		if strings.EqualFold(strings.TrimSpace(name), "Content-Length") {
			n, err := strconv.Atoi(strings.TrimSpace(value))
			if err != nil || n < 0 {
				return nil, errFrame
			}
			length = n
		}
	}
	if length < 0 {
		return nil, errFrame
	}
	if length > maxFrame {
		return nil, fmt.Errorf("a %d-byte message from the language server is over the %d MB limit", length, maxFrame>>20)
	}
	body := make([]byte, length)
	if _, err := io.ReadFull(r, body); err != nil {
		return nil, err
	}
	return body, nil
}

// writeFrame writes one message with its Content-Length header.
func writeFrame(w io.Writer, body []byte) error {
	if _, err := fmt.Fprintf(w, "Content-Length: %d\r\n\r\n", len(body)); err != nil {
		return err
	}
	_, err := w.Write(body)
	return err
}
