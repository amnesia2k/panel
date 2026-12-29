import { Injectable } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  FLAVOUR_FEATURES,
  flavourLabel,
  type FlavourFeature,
} from '../domain/flavour';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

/** Which engine answered a connection, as the page shows it (Tier C). */
export interface FlavourView {
  /** cockroachdb, tidb… or the adapter's own id (postgresql, sqlite). */
  id: string;
  /** "CockroachDB v24.2.4" */
  label: string;
  name: string;
  /** The protocol it speaks: "PostgreSQL". */
  speaks: string;
  /** A compatible engine rather than the original. */
  compatible: boolean;
  /** Features hidden on this engine, each with why. */
  unsupported: Array<{ feature: FlavourFeature; reason: string }>;
  notes: string[];
}

/**
 * Reads which engine is behind a connection: CockroachDB answering the
 * PostgreSQL adapter, TiDB the MySQL one (domain/flavour.ts). The page
 * names it in the header and says what it hides, and why.
 */
@Injectable()
export class DatabaseFlavourService {
  constructor(
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
  ) {}

  async flavour(session: RequestSession, id: string): Promise<FlavourView> {
    const connection = this.connections.find(id);
    return this.runner.runAny(
      session,
      connection,
      async ({ engine, pool, ctx }) => {
        if (!engine.flavour) {
          // SQLite and Memcached have no compatible engines to tell apart.
          return {
            id: engine.id,
            label: await engine.version(pool, ctx),
            name: engine.label,
            speaks: engine.label,
            compatible: false,
            unsupported: [],
            notes: [],
          };
        }
        const flavour = await engine.flavour(pool, ctx);
        return {
          id: flavour.id,
          label: flavourLabel(flavour),
          name: flavour.name,
          speaks: flavour.speaks,
          compatible: flavour.compatible,
          unsupported: FLAVOUR_FEATURES.flatMap((feature) => {
            const reason = flavour.unsupported[feature];
            return reason ? [{ feature, reason }] : [];
          }),
          notes: flavour.notes,
        };
      },
    );
  }
}
