package lsp

import (
	"context"
	"errors"
	"os/user"
	"strconv"

	"panel/helper/internal/beneath"
	"panel/helper/internal/protocol"
	"panel/helper/internal/recipes"
	"panel/helper/internal/rpc"
)

// probeBytes: only whether the file is there (and a regular file) matters.
const probeBytes = 1

// FolderInspector checks a folder the way the file browser does (an app
// folder the panel shows, read beneath it so a symlink can't lead
// elsewhere) and finds its owner and what the project installed.
func FolderInspector(probe recipes.Prober) Inspector {
	return func(ctx context.Context, dir string) (Folder, error) {
		ok, err := recipes.BrowsableDir(ctx, probe, dir)
		if err != nil {
			return Folder{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't check the folder: %v", err)
		}
		if !ok {
			return Folder{}, rpc.Errorf(protocol.RpcErrorCodeForbidden, "%s isn't an app folder the panel shows, so it can't run a language server there.", dir)
		}
		root, err := beneath.Open(dir)
		if err != nil {
			return Folder{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "Couldn't open the folder: %v", err)
		}
		defer root.Close()
		cred, err := root.Owner()
		if err != nil {
			return Folder{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't tell who owns the folder: %v", err)
		}
		f := Folder{UID: cred.UID, GID: cred.GID}
		if cred.UID != 0 {
			u, err := user.LookupId(strconv.FormatUint(uint64(cred.UID), 10))
			if err != nil {
				return Folder{}, rpc.Errorf(protocol.RpcErrorCodeConflict, "The folder's owner (uid %d) has no account on this server.", cred.UID)
			}
			f.Owner, f.Home = u.Username, u.HomeDir
		}
		if _, _, err := root.List("node_modules", 1); err == nil {
			f.NodeModules = true
		} else if !errors.Is(err, beneath.ErrNotFound) && !errors.Is(err, beneath.ErrNotFolder) {
			return Folder{}, rpc.Errorf(protocol.RpcErrorCodeInternal, "Couldn't look in node_modules: %v", err)
		}
		f.TypeScript = hasFile(root, "node_modules/typescript/lib/tsserver.js")
		f.ESLint = hasFile(root, "node_modules/eslint/package.json")
		return f, nil
	}
}

func hasFile(root *beneath.Root, rel string) bool {
	_, _, err := root.Read(rel, probeBytes)
	return err == nil
}
