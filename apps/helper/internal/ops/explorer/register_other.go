//go:build !linux

package explorer

import (
	"context"

	"panel/helper/internal/protocol"
	"panel/helper/internal/rpc"
)

// The helper only runs on Linux; this lets it build (and its portable
// parts be tested) elsewhere. Every explorer call says so.

func unsupported[P, R any](srv *rpc.Server, method string) {
	rpc.Register(srv, method, func(context.Context, rpc.Caller, P) (R, error) {
		var r R
		return r, rpc.Errorf(protocol.RpcErrorCodeConflict, "The file explorer needs Linux.")
	})
}

// Register adds the files.* explorer methods, each refusing off Linux.
func (s *Service) Register(srv *rpc.Server) {
	unsupported[protocol.FilesLsParams, protocol.FilesLsResult](srv, protocol.MethodFilesLs)
	unsupported[protocol.FilesPathParams, protocol.FilesStatResult](srv, protocol.MethodFilesStat)
	unsupported[protocol.FilesPathParams, protocol.FilesCatResult](srv, protocol.MethodFilesCat)
	unsupported[protocol.FilesPathParams, protocol.FilesCompleteResult](srv, protocol.MethodFilesComplete)
	unsupported[protocol.FilesSearchParams, protocol.FilesSearchResult](srv, protocol.MethodFilesSearch)
	unsupported[protocol.FilesPathParams, protocol.FilesJobStarted](srv, protocol.MethodFilesSizes)
	rpc.Register(srv, protocol.MethodFilesJob, s.Job)
	rpc.Register(srv, protocol.MethodFilesJobCancel, s.JobCancel)
	unsupported[protocol.FilesPathParams, protocol.FilesPreviewResult](srv, protocol.MethodFilesPreview)
	unsupported[protocol.FilesSaveParams, protocol.FilesSaveResult](srv, protocol.MethodFilesSave)
	unsupported[protocol.FilesMakeParams, protocol.FilesChangeResult](srv, protocol.MethodFilesMake)
	unsupported[protocol.FilesMoveParams, protocol.FilesChangeResult](srv, protocol.MethodFilesMove)
	unsupported[protocol.FilesMoveParams, protocol.FilesChangeResult](srv, protocol.MethodFilesCopy)
	unsupported[protocol.FilesConfirmParams, protocol.FilesChangeResult](srv, protocol.MethodFilesRemove)
	unsupported[protocol.FilesChmodParams, protocol.FilesChangeResult](srv, protocol.MethodFilesChmod)
	unsupported[protocol.FilesChownParams, protocol.FilesChangeResult](srv, protocol.MethodFilesChown)
	unsupported[protocol.FilesUploadStartParams, protocol.FilesUploadStartResult](srv, protocol.MethodFilesUploadStart)
	unsupported[protocol.FilesUploadChunkParams, protocol.FilesUploadChunkResult](srv, protocol.MethodFilesUploadChunk)
	unsupported[protocol.FilesUploadIDParams, protocol.FilesJobStarted](srv, protocol.MethodFilesUploadFinish)
	unsupported[protocol.FilesUploadIDParams, protocol.FilesJobCancelResult](srv, protocol.MethodFilesUploadCancel)
	unsupported[protocol.FilesDownloadStartParams, protocol.FilesDownloadStartResult](srv, protocol.MethodFilesDownloadStart)
	unsupported[protocol.FilesDownloadReadParams, protocol.FilesDownloadReadResult](srv, protocol.MethodFilesDownloadRead)
	unsupported[protocol.FilesDownloadEndParams, protocol.FilesJobCancelResult](srv, protocol.MethodFilesDownloadEnd)
	unsupported[protocol.FilesCompressParams, protocol.FilesJobStarted](srv, protocol.MethodFilesCompress)
	unsupported[protocol.FilesExtractParams, protocol.FilesJobStarted](srv, protocol.MethodFilesExtract)
	rpc.Register(srv, protocol.MethodFilesAccounts, s.Accounts)
	rpc.Register(srv, protocol.MethodFilesRootOn, s.RootOn)
	rpc.Register(srv, protocol.MethodFilesRootOff, s.RootOff)
	rpc.Register(srv, protocol.MethodFilesRootStatus, s.RootStatus)
}

// Run does nothing off Linux.
func (s *Service) Run(context.Context) {}

// ownerOf can't stat off Linux.
func ownerOf(string) (uint32, uint32, bool) { return 0, 0, false }

// isDir can't stat off Linux.
func isDir(string) bool { return false }
