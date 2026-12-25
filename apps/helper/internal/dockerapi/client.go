// Package dockerapi is a minimal Docker Engine API client over the Unix
// socket. It only knows a fixed set of read calls and container start,
// stop, restart and remove, plus image remove: nothing that creates a
// container, changes the daemon's config, installs plugins or runs
// anything privileged, so a bug in the panel can't turn into one.
package dockerapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// Socket is where dockerd listens on Debian and Ubuntu.
const Socket = "/run/docker.sock"

const (
	// requestTimeout bounds reads; stopping waits longer (stopTimeout).
	requestTimeout = 20 * time.Second
	// stopGraceSeconds is how long a container gets to exit before it is
	// killed, Docker's own default.
	stopGraceSeconds = 10
	stopTimeout      = (stopGraceSeconds + 20) * time.Second
	// maxBody caps any one answer (a log tail, a long image list).
	maxBody = 16 << 20
)

// ErrUnavailable means nothing answers on the socket: Docker isn't
// installed or isn't running.
var ErrUnavailable = errors.New("docker isn't running")

// APIError is an answer Docker refused, with its message ("conflict:
// unable to remove repository reference ... container is using it").
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string { return e.Message }

// Client calls the Engine API. Unversioned paths use the daemon's own API
// version, so the client works with every Docker the distributions ship.
type Client struct {
	http *http.Client
}

// New makes a client for the socket at path.
func New(path string) *Client {
	dialer := &net.Dialer{Timeout: 3 * time.Second}
	return &Client{http: &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, "unix", path)
		},
		MaxIdleConns:    4,
		IdleConnTimeout: 30 * time.Second,
	}}}
}

// Version is the daemon's version, like "27.4.1".
func (c *Client) Version(ctx context.Context) (string, error) {
	var v struct{ Version string }
	return v.Version, c.getJSON(ctx, "/version", nil, &v)
}

// Containers lists every container, stopped ones too.
func (c *Client) Containers(ctx context.Context) ([]Container, error) {
	var out []Container
	return out, c.getJSON(ctx, "/containers/json", url.Values{"all": {"1"}}, &out)
}

// Images lists the images that have a name or are used (no build layers).
func (c *Client) Images(ctx context.Context) ([]Image, error) {
	var out []Image
	return out, c.getJSON(ctx, "/images/json", nil, &out)
}

// Volumes lists named and anonymous volumes.
func (c *Client) Volumes(ctx context.Context) ([]Volume, error) {
	var out struct{ Volumes []Volume }
	return out.Volumes, c.getJSON(ctx, "/volumes", nil, &out)
}

// Networks lists the networks.
func (c *Client) Networks(ctx context.Context) ([]Network, error) {
	var out []Network
	return out, c.getJSON(ctx, "/networks", nil, &out)
}

// Stats reads one sample for a running container. one-shot skips the
// second sample Docker would wait a second for; the caller works out CPU
// use from two of its own samples.
func (c *Client) Stats(ctx context.Context, id string) (Stats, error) {
	var out Stats
	return out, c.getJSON(ctx, "/containers/"+url.PathEscape(id)+"/stats", url.Values{"stream": {"0"}, "one-shot": {"1"}}, &out)
}

// Inspect reads the parts of a container the panel needs (whether it has a
// TTY, which changes how its logs are framed).
func (c *Client) Inspect(ctx context.Context, id string) (Inspect, error) {
	var out Inspect
	return out, c.getJSON(ctx, "/containers/"+url.PathEscape(id)+"/json", nil, &out)
}

// Logs returns the newest lines of a container's output, stdout and stderr
// interleaved, with timestamps.
func (c *Client) Logs(ctx context.Context, id string, lines int) (string, error) {
	info, err := c.Inspect(ctx, id)
	if err != nil {
		return "", err
	}
	q := url.Values{"stdout": {"1"}, "stderr": {"1"}, "timestamps": {"1"}, "tail": {strconv.Itoa(lines)}}
	body, err := c.do(ctx, http.MethodGet, "/containers/"+url.PathEscape(id)+"/logs", q, requestTimeout)
	if err != nil {
		return "", err
	}
	if info.Config.Tty {
		return string(body), nil
	}
	return Demux(body), nil
}

// Start, Stop, Restart and Remove act on one container. Remove refuses a
// running container (no force) and keeps its volumes.
func (c *Client) Start(ctx context.Context, id string) error {
	return c.action(ctx, http.MethodPost, "/containers/"+url.PathEscape(id)+"/start", nil, requestTimeout)
}

func (c *Client) Stop(ctx context.Context, id string) error {
	q := url.Values{"t": {strconv.Itoa(stopGraceSeconds)}}
	return c.action(ctx, http.MethodPost, "/containers/"+url.PathEscape(id)+"/stop", q, stopTimeout)
}

func (c *Client) Restart(ctx context.Context, id string) error {
	q := url.Values{"t": {strconv.Itoa(stopGraceSeconds)}}
	return c.action(ctx, http.MethodPost, "/containers/"+url.PathEscape(id)+"/restart", q, stopTimeout)
}

func (c *Client) Remove(ctx context.Context, id string) error {
	return c.action(ctx, http.MethodDelete, "/containers/"+url.PathEscape(id), nil, requestTimeout)
}

// RemoveImage removes an image no container uses (no force, so Docker
// refuses an image in use) and its untagged parents.
func (c *Client) RemoveImage(ctx context.Context, id string) error {
	return c.action(ctx, http.MethodDelete, "/images/"+url.PathEscape(id), nil, requestTimeout)
}

func (c *Client) getJSON(ctx context.Context, path string, q url.Values, into any) error {
	body, err := c.do(ctx, http.MethodGet, path, q, requestTimeout)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(body, into); err != nil {
		return fmt.Errorf("docker answered %s with something unreadable: %w", path, err)
	}
	return nil
}

func (c *Client) action(ctx context.Context, method, path string, q url.Values, timeout time.Duration) error {
	_, err := c.do(ctx, method, path, q, timeout)
	return err
}

func (c *Client) do(ctx context.Context, method, path string, q url.Values, timeout time.Duration) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	u := url.URL{Scheme: "http", Host: "docker", Path: path, RawQuery: q.Encode()}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), nil)
	if err != nil {
		return nil, err
	}
	res, err := c.http.Do(req)
	if err != nil {
		var opErr *net.OpError
		if errors.As(err, &opErr) && opErr.Op == "dial" {
			return nil, ErrUnavailable
		}
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(res.Body, maxBody))
	if err != nil {
		return nil, err
	}
	// 304: already started or already stopped, which is what was asked.
	if res.StatusCode >= 300 && res.StatusCode != http.StatusNotModified {
		var msg struct{ Message string }
		if json.Unmarshal(body, &msg) != nil || msg.Message == "" {
			msg.Message = fmt.Sprintf("docker answered %d", res.StatusCode)
		}
		return nil, &APIError{Status: res.StatusCode, Message: msg.Message}
	}
	return body, nil
}

// Demux turns Docker's multiplexed log stream (an 8-byte header before each
// chunk: stream type, three zero bytes, big-endian length) into plain text.
// A stream that doesn't parse is returned as it came.
func Demux(raw []byte) string {
	var out []byte
	rest := raw
	for len(rest) >= 8 {
		kind := rest[0]
		if kind > 2 || rest[1] != 0 || rest[2] != 0 || rest[3] != 0 {
			return string(raw)
		}
		size := int(rest[4])<<24 | int(rest[5])<<16 | int(rest[6])<<8 | int(rest[7])
		rest = rest[8:]
		if size > len(rest) {
			size = len(rest)
		}
		out = append(out, rest[:size]...)
		rest = rest[size:]
	}
	return string(out)
}
