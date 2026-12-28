//go:build linux

package explorer

import (
	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// Register adds the files.* explorer methods.
func (s *Service) Register(srv *rpc.Server) {
	rpc.Register(srv, protocol.MethodFilesLs, s.Ls)
	rpc.Register(srv, protocol.MethodFilesStat, s.Stat)
	rpc.Register(srv, protocol.MethodFilesCat, s.Cat)
	rpc.Register(srv, protocol.MethodFilesComplete, s.Complete)
	rpc.Register(srv, protocol.MethodFilesSearch, s.Search)
	rpc.Register(srv, protocol.MethodFilesSizes, s.Sizes)
	rpc.Register(srv, protocol.MethodFilesJob, s.Job)
	rpc.Register(srv, protocol.MethodFilesJobCancel, s.JobCancel)
	rpc.Register(srv, protocol.MethodFilesPreview, s.Preview)
	rpc.Register(srv, protocol.MethodFilesSave, s.Save)
	rpc.Register(srv, protocol.MethodFilesMake, s.Make)
	rpc.Register(srv, protocol.MethodFilesMove, s.Move)
	rpc.Register(srv, protocol.MethodFilesCopy, s.Copy)
	rpc.Register(srv, protocol.MethodFilesRemove, s.Remove)
	rpc.Register(srv, protocol.MethodFilesChmod, s.Chmod)
	rpc.Register(srv, protocol.MethodFilesChown, s.Chown)
	rpc.Register(srv, protocol.MethodFilesUploadStart, s.UploadStart)
	rpc.Register(srv, protocol.MethodFilesUploadChunk, s.UploadChunk)
	rpc.Register(srv, protocol.MethodFilesUploadFinish, s.UploadFinish)
	rpc.Register(srv, protocol.MethodFilesUploadCancel, s.UploadCancel)
	rpc.Register(srv, protocol.MethodFilesDownloadStart, s.DownloadStart)
	rpc.Register(srv, protocol.MethodFilesDownloadRead, s.DownloadRead)
	rpc.Register(srv, protocol.MethodFilesDownloadEnd, s.DownloadEnd)
	rpc.Register(srv, protocol.MethodFilesCompress, s.Compress)
	rpc.Register(srv, protocol.MethodFilesExtract, s.Extract)
	rpc.Register(srv, protocol.MethodFilesAccounts, s.Accounts)
	rpc.Register(srv, protocol.MethodFilesRootOn, s.RootOn)
	rpc.Register(srv, protocol.MethodFilesRootOff, s.RootOff)
	rpc.Register(srv, protocol.MethodFilesRootStatus, s.RootStatus)
}
