package databases

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
)

// RESP is Redis's wire protocol. The helper speaks it itself when neither
// redis-cli nor valkey-cli is on the server: a Redis run in a Docker
// container publishes its port on 127.0.0.1 but keeps its client inside
// the image, and the panel's account must still be made through that port.
// Only what the access scripts need: one command per line, replies printed
// the way redis-cli prints them when its output isn't a terminal.

// respMaxBulk bounds one reply (CONFIG GET, ACL answers are tiny).
const respMaxBulk = 1 << 20

// respRun sends each line of script to the server on 127.0.0.1:port and
// returns the replies, one per line.
func respRun(ctx context.Context, port int, script string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, adminCLITimeout)
	defer cancel()
	var d net.Dialer
	conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return "", fmt.Errorf("could not connect to 127.0.0.1:%d: %w", port, err)
	}
	defer func() { _ = conn.Close() }()
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	r := bufio.NewReader(conn)
	var out strings.Builder
	for _, line := range strings.Split(script, "\n") {
		args, err := splitRedisArgs(line)
		if err != nil {
			return "", err
		}
		if len(args) == 0 {
			continue
		}
		if _, err := conn.Write(encodeRESP(args)); err != nil {
			return "", err
		}
		if err := readRESP(r, &out); err != nil {
			return "", err
		}
	}
	return out.String(), nil
}

// splitRedisArgs splits a line the way redis-cli does for the scripts the
// panel writes: spaces separate arguments, double quotes keep one whole,
// with \" and \\ inside them (redisQuote).
func splitRedisArgs(line string) ([]string, error) {
	var args []string
	var cur strings.Builder
	inArg, quoted := false, false
	for i := 0; i < len(line); i++ {
		c := line[i]
		switch {
		case quoted && c == '\\' && i+1 < len(line):
			i++
			cur.WriteByte(line[i])
		case quoted && c == '"':
			quoted = false
		case !quoted && c == '"':
			quoted, inArg = true, true
		case !quoted && (c == ' ' || c == '\t' || c == '\r'):
			if inArg {
				args = append(args, cur.String())
				cur.Reset()
				inArg = false
			}
		default:
			cur.WriteByte(c)
			inArg = true
		}
	}
	if quoted {
		return nil, errors.New("unbalanced quotes in a Redis command")
	}
	if inArg {
		args = append(args, cur.String())
	}
	return args, nil
}

func encodeRESP(args []string) []byte {
	var b strings.Builder
	fmt.Fprintf(&b, "*%d\r\n", len(args))
	for _, a := range args {
		fmt.Fprintf(&b, "$%d\r\n%s\r\n", len(a), a)
	}
	return []byte(b.String())
}

// readRESP reads one reply and prints it as redis-cli does without a
// terminal: errors as their text, nil as an empty line, arrays one
// element per line.
func readRESP(r *bufio.Reader, out *strings.Builder) error {
	line, err := r.ReadString('\n')
	if err != nil {
		return err
	}
	line = strings.TrimRight(line, "\r\n")
	if line == "" {
		return errors.New("empty reply from the server")
	}
	body := line[1:]
	switch line[0] {
	case '+', '-', ':':
		out.WriteString(body + "\n")
	case '$':
		n, err := strconv.Atoi(body)
		if err != nil {
			return fmt.Errorf("bad reply length %q", body)
		}
		if n < 0 {
			out.WriteString("\n")
			return nil
		}
		if n > respMaxBulk {
			return errors.New("reply too large")
		}
		buf := make([]byte, n+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return err
		}
		out.WriteString(string(buf[:n]) + "\n")
	case '*':
		n, err := strconv.Atoi(body)
		if err != nil {
			return fmt.Errorf("bad reply length %q", body)
		}
		for i := 0; i < n; i++ {
			if err := readRESP(r, out); err != nil {
				return err
			}
		}
	default:
		return fmt.Errorf("unexpected reply %q", line)
	}
	return nil
}
