import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import { Readable } from 'node:stream';
import type { FilesDownloadStartParams } from '@panel/protocol';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  HELPER_RPC_CONNECT,
  type HelperRpcConnect,
} from '../../../common/helper/helper-rpc.interface';
import { ExplorerService } from './explorer.service';

/** How long a started download may wait for the browser to fetch it. */
const DOWNLOAD_WINDOW_MS = 10 * 60_000;
/** Between reads while the helper is still packing a folder. */
const POLL_MS = 300;

interface StartedDownload {
  username: string;
  name: string;
  size: number;
  format: FilesDownloadStartParams['format'];
  startedAt: number;
}

export interface DownloadStarted {
  downloadId: string;
  name: string;
  size: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The download's name, safe in a Content-Disposition header. */
export function attachmentName(name: string): string {
  const ascii = name.replace(/[^A-Za-z0-9._-]/g, '_') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Downloads from the file explorer: a file as it is, or a folder packed
 * as .tar.gz or .zip while it streams. Started with a POST (CSRF, and the
 * helper's password check for folders and secrets), then fetched with a
 * plain GET so the browser streams it to disk instead of into memory.
 */
@Injectable()
export class ExplorerDownloadsService {
  private readonly logger = new Logger(ExplorerDownloadsService.name);
  private readonly started = new Map<string, StartedDownload>();

  constructor(
    private readonly explorer: ExplorerService,
    @Inject(HELPER_RPC_CONNECT) private readonly connect: HelperRpcConnect,
  ) {}

  async start(
    session: RequestSession,
    params: FilesDownloadStartParams,
  ): Promise<DownloadStarted> {
    const result = await this.explorer.call(
      'files.downloadStart',
      params,
      session.helperTicket,
    );
    const now = Date.now();
    for (const [id, d] of this.started) {
      if (now - d.startedAt > DOWNLOAD_WINDOW_MS) this.started.delete(id);
    }
    this.started.set(result.downloadId, {
      username: session.username,
      name: result.name,
      size: result.size,
      format: params.format,
      startedAt: now,
    });
    return result;
  }

  /**
   * Streams it on a separate helper connection, so a long download doesn't
   * queue every other page's calls behind its reads. Once per download.
   */
  download(session: RequestSession, downloadId: string): StreamableFile {
    const started = this.started.get(downloadId);
    if (!started || started.username !== session.username) {
      throw new NotFoundException('That download is gone. Start it again.');
    }
    this.started.delete(downloadId);
    const helper = this.connect();
    const ticket = session.helperTicket;

    async function* chunks(): AsyncGenerator<Buffer> {
      let offset = 0;
      try {
        for (;;) {
          const part = await helper.call(
            'files.downloadRead',
            { downloadId, offset },
            ticket,
          );
          if (part.error) throw new Error(part.error);
          if (part.data) {
            const bytes = Buffer.from(part.data, 'base64');
            offset += bytes.length;
            yield bytes;
            continue;
          }
          if (part.done) return;
          await sleep(POLL_MS);
        }
      } finally {
        // Finished, failed or the tab closed: the helper drops its copy.
        await helper
          .call('files.downloadEnd', { downloadId }, ticket)
          .catch(() => undefined);
        helper.close();
      }
    }

    const stream = Readable.from(chunks());
    stream.on('error', (error) => {
      this.logger.warn(`A file download stopped part way: ${error.message}`);
    });
    return new StreamableFile(stream, {
      type:
        started.format === 'zip'
          ? 'application/zip'
          : started.format === 'tar.gz'
            ? 'application/gzip'
            : 'application/octet-stream',
      disposition: attachmentName(started.name),
      // A file's size is known; an archive's isn't until it's packed.
      length: started.format === 'file' ? started.size : undefined,
    });
  }
}
