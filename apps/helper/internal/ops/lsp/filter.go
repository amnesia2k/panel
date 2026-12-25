package lsp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/url"
	"path"
	"strings"
)

// clientMethods are the requests and notifications the editor may send.
// Everything else is refused: workspace/executeCommand, for one, would let
// a browser run a server-side command (tsserver's refactors write files),
// and the editor never needs it. Responses (to the server's own requests,
// such as workspace/configuration) carry no method and pass.
var clientMethods = map[string]bool{
	"initialize":                       true,
	"initialized":                      true,
	"shutdown":                         true,
	"exit":                             true,
	"$/cancelRequest":                  true,
	"$/setTrace":                       true,
	"workspace/didChangeConfiguration": true,
	"textDocument/didOpen":             true,
	"textDocument/didChange":           true,
	"textDocument/didClose":            true,
	"textDocument/didSave":             true,
	"textDocument/completion":          true,
	"completionItem/resolve":           true,
	"textDocument/hover":               true,
	"textDocument/definition":          true,
	"textDocument/typeDefinition":      true,
	"textDocument/signatureHelp":       true,
	"textDocument/documentHighlight":   true,
}

// uriKeys name the fields that point at a file. Every one the editor sends
// must be inside the folder: the server runs as the folder's owner and can
// read what the owner can, but the panel only opens it on this folder.
var uriKeys = map[string]bool{"uri": true, "rootUri": true, "targetUri": true}

// tsserverMemoryMB is what typescript-language-server tells tsserver it may
// use; the unit's MemoryMax (above it) is the hard stop.
const tsserverMemoryMB = 1024

// clientMessage checks one message from the editor and returns what to send
// to the server: the same message, or for TypeScript's initialize, one that
// points at the folder's own tsserver.
func clientMessage(raw string, dir string, server string) ([]byte, error) {
	var msg map[string]json.RawMessage
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&msg); err != nil || dec.More() {
		return nil, fmt.Errorf("not one JSON object")
	}
	if v, ok := msg["jsonrpc"]; !ok || !bytes.Equal(v, []byte(`"2.0"`)) {
		return nil, fmt.Errorf(`not JSON-RPC 2.0 ("jsonrpc": "2.0" missing)`)
	}
	method := ""
	if m, ok := msg["method"]; ok {
		if err := json.Unmarshal(m, &method); err != nil {
			return nil, fmt.Errorf("method isn't a string")
		}
		if !clientMethods[method] {
			return nil, fmt.Errorf("the editor may not send %q", method)
		}
	}
	var tree any
	dec = json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&tree); err != nil {
		return nil, fmt.Errorf("not one JSON object")
	}
	if err := checkURIs(tree, dir, ""); err != nil {
		return nil, err
	}
	if method == "initialize" && server == "typescript" {
		return pointAtProjectTypeScript(tree, dir)
	}
	return []byte(raw), nil
}

// checkURIs walks the message and refuses any file reference outside dir.
func checkURIs(v any, dir, key string) error {
	switch t := v.(type) {
	case map[string]any:
		for k, child := range t {
			if err := checkURIs(child, dir, k); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range t {
			if err := checkURIs(child, dir, key); err != nil {
				return err
			}
		}
	case string:
		if uriKeys[key] && !insideFolder(t, dir) {
			return fmt.Errorf("%s is outside the folder", t)
		}
		if key == "rootPath" && !insidePath(t, dir) {
			return fmt.Errorf("%s is outside the folder", t)
		}
	}
	return nil
}

// insideFolder accepts file:// URIs for dir itself or anything under it.
// Other schemes are refused: the server would treat them as files anyway.
func insideFolder(raw, dir string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "file" || (u.Host != "" && u.Host != "localhost") {
		return false
	}
	return insidePath(u.Path, dir)
}

func insidePath(p, dir string) bool {
	if p == "" || !strings.HasPrefix(p, "/") {
		return false
	}
	clean := path.Clean(p)
	if clean != strings.TrimSuffix(p, "/") && clean != p {
		// ".." or "//" in the path: refuse rather than reason about it.
		return false
	}
	return clean == dir || strings.HasPrefix(clean, dir+"/")
}

// pointAtProjectTypeScript sets initializationOptions so the server uses the
// folder's own TypeScript (whatever version the project pins), never a path
// the browser chose, and caps tsserver's memory below the unit's limit.
func pointAtProjectTypeScript(tree any, dir string) ([]byte, error) {
	msg, ok := tree.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("not one JSON object")
	}
	params, _ := msg["params"].(map[string]any)
	if params == nil {
		params = map[string]any{}
		msg["params"] = params
	}
	opts, _ := params["initializationOptions"].(map[string]any)
	if opts == nil {
		opts = map[string]any{}
	}
	opts["tsserver"] = map[string]any{"path": dir + "/node_modules/typescript/lib/tsserver.js"}
	opts["maxTsServerMemory"] = tsserverMemoryMB
	params["initializationOptions"] = opts
	return json.Marshal(msg)
}
