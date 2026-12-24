import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  LATEST_RELEASE_API,
  MAX_RELEASE_NOTES,
  RELEASE_FETCH_TIMEOUT_MS,
  VERSION_PATTERN,
} from '../updates.constants';
import type { PanelRelease, ReleaseSource } from './release-source.interface';

const releaseSchema = z.object({
  tag_name: z.string(),
  body: z.string().nullable().optional(),
  html_url: z.string().url(),
  published_at: z.string().nullable().optional(),
});

/**
 * GitHub's "latest release" (drafts and pre-releases excluded). Sends no
 * cookie, token or anything about this server: a generic user agent only,
 * which GitHub requires.
 */
@Injectable()
export class GithubReleaseSource implements ReleaseSource {
  async latest(): Promise<PanelRelease> {
    const response = await fetch(LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'panel-update-check',
      },
      signal: AbortSignal.timeout(RELEASE_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`GitHub answered ${response.status}`);
    }
    const release = releaseSchema.parse(await response.json());
    const version = release.tag_name.replace(/^v/, '');
    if (!VERSION_PATTERN.test(version)) {
      throw new Error(`unexpected release tag ${release.tag_name}`);
    }
    return {
      version,
      notes: (release.body ?? '').slice(0, MAX_RELEASE_NOTES),
      url: release.html_url,
      publishedAt: release.published_at ?? '',
    };
  }
}
