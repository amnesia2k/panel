import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import { DRIVER_PACK_NAMES, type DriverPack, type DriverPackName, type Engine } from "./databases-contracts";

/** The engines whose driver comes as a pack (the rest ship with the panel). */
const ENGINE_PACK: Partial<Record<Engine, DriverPackName>> = {
  mssql: "sqlserver",
  oracle: "oracle",
  cassandra: "cassandra",
  neo4j: "neo4j",
};

export function packForEngine(engine: string | undefined): DriverPackName | undefined {
  return engine ? ENGINE_PACK[engine as Engine] : undefined;
}

const BYTES_PER_MB = 1024 * 1024;

/** "Install the SQL Server driver (3.4 MB)", or without a size before the release list is read. */
export function installLabel(pack: Pick<DriverPack, "label" | "bytes">): string {
  if (pack.bytes === null) return `Install the ${pack.label} driver`;
  const mb = pack.bytes / BYTES_PER_MB;
  return `Install the ${pack.label} driver (${mb < 0.1 ? "0.1" : mb.toFixed(1)} MB)`;
}

/** The pack a failed request asked for (the API's 4130), from an error or a Test result's code. */
export function packFromError(error: unknown): DriverPackName | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== API_ERROR_CODES.driverPackRequired) return undefined;
  const pack = error.body?.data.details?.pack;
  return typeof pack === "string" && (DRIVER_PACK_NAMES as readonly string[]).includes(pack) ? (pack as DriverPackName) : undefined;
}
