import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parse } from 'smol-toml';
import { z } from 'zod';
import { DEFAULT_CONFIG_PATH } from './app.constants';
import { buildAllowlist } from './ip-allowlist';

/**
 * The panel is configured by /etc/panel/config.toml rather than env vars:
 * it is an installed system daemon, and the installer, `panelctl` and the
 * user all edit one file. Differs from the playbook on purpose (AGENTS.md ›
 * This project). Validated once at startup; the process refuses to start
 * with a clear list of problems.
 */

/** 100 GB: past this a browser upload is the wrong tool (scp, rsync). */
const MAX_UPLOAD_MB = 100 * 1024;

const BASE_PATH_PATTERN = /^\/[a-z0-9-]{1,64}$/;

const serverSchema = z
  .object({
    host: z.string().default('0.0.0.0'),
    port: z.number().int().min(1).max(65_535).default(8443),
    /** Random per install (e.g. /p-7f3a9c), so bots probing / find nothing. */
    base_path: z
      .string()
      .regex(
        BASE_PATH_PATTERN,
        'must look like /p-7f3a9c (lowercase letters, digits, dashes)',
      ),
    /** See config/trust-proxy.ts. Only matters once the panel sits behind Nginx. */
    trust_proxy: z.string().optional(),
  })
  .strict();

/** An https:// address: release checks never go over plain HTTP. */
const httpsUrl = z
  .string()
  .url()
  .refine((v) => v.startsWith('https://'), 'must start with https://');

const panelConfigSchema = z
  .object({
    server: serverSchema,
    tls: z
      .object({
        cert: z.string().optional(),
        key: z.string().optional(),
        /** Development only. Forced off in production whatever the file says. */
        insecure_http: z.boolean().default(false),
      })
      .strict()
      .default({ insecure_http: false }),
    helper: z
      .object({
        socket: z.string().default('/run/panel/helper.sock'),
        timeout_ms: z.number().int().min(100).max(120_000).default(30_000),
      })
      .strict()
      .default({ socket: '/run/panel/helper.sock', timeout_ms: 30_000 }),
    storage: z
      .object({
        /**
         * The API's own folder (SQLite). Owned by the panel user; the parent
         * /var/lib/panel belongs to the root helper.
         */
        data_dir: z.string().default('/var/lib/panel/api'),
        /**
         * Where driver packs are unpacked (PLAN.md 5.9.3): owned by the
         * panel user, made by the installer. Unset: /var/lib/panel/driver-packs.
         */
        driver_packs_dir: z.string().optional(),
      })
      .strict()
      .default({ data_dir: '/var/lib/panel/api' }),
    auth: z
      .object({
        /**
         * Root may log in to the panel. True by default since Phase 8.2 (the
         * installer writes it too); installs from before keep the false
         * their installer wrote. The helper enforces it.
         */
        allow_root: z.boolean().default(true),
        admin_groups: z.array(z.string()).default(['sudo', 'admin', 'wheel']),
      })
      .strict()
      .default({ allow_root: true, admin_groups: ['sudo', 'admin', 'wheel'] }),
    access: z
      .object({
        /** IPs or CIDRs allowed to reach the panel at all. Empty: everyone. */
        ip_allowlist: z
          .array(z.string())
          .default([])
          .superRefine((entries, ctx) => {
            try {
              buildAllowlist(entries);
            } catch (error: unknown) {
              ctx.addIssue({
                code: 'custom',
                message:
                  error instanceof Error ? error.message : 'invalid entry',
              });
            }
          }),
      })
      .strict()
      .default({ ip_allowlist: [] }),
    updates: z
      .object({
        /**
         * Ask GitHub once a day whether a newer release exists. Off for
         * servers that mustn't call out; updating by hand still works.
         */
        check: z.boolean().default(true),
        /**
         * Another release server instead of GitHub (a mirror, or the update
         * test): where the newest release is announced, in GitHub's "latest
         * release" JSON. The installer reads release_url and release_pubkey
         * from the same section; the API only checks they come together.
         */
        latest_url: httpsUrl.optional(),
        release_url: httpsUrl.optional(),
        release_pubkey: z.string().startsWith('/').optional(),
      })
      .strict()
      .refine(
        (u) =>
          [u.latest_url, u.release_url, u.release_pubkey].every(
            (v) => v === undefined,
          ) ||
          [u.latest_url, u.release_url, u.release_pubkey].every(
            (v) => v !== undefined,
          ),
        {
          message:
            'latest_url, release_url and release_pubkey go together: set all three or none',
        },
      )
      .default({ check: true }),
    files: z
      .object({
        /**
         * The file explorer's upload limits, in megabytes. The helper reads
         * and enforces them; they are here so a typo fails the API's start
         * too (the schema is strict).
         */
        upload_max_mb: z.number().int().min(1).max(MAX_UPLOAD_MB).default(1024),
        upload_keep_free_mb: z
          .number()
          .int()
          .min(0)
          .max(MAX_UPLOAD_MB)
          .default(1024),
      })
      .strict()
      .default({ upload_max_mb: 1024, upload_keep_free_mb: 1024 }),
    web: z
      .object({
        /** Folder with the built web app. Empty: don't serve it (dev uses Vite). */
        static_dir: z.string().default(''),
      })
      .strict()
      .default({ static_dir: '' }),
  })
  .strict();

/** The validated panel configuration. */
export type PanelConfig = Readonly<z.infer<typeof panelConfigSchema>>;

/** Thrown when the config file is missing, unreadable or invalid. */
export class PanelConfigError extends Error {}

/** Parses and validates config text. Throws PanelConfigError listing every problem. */
export function validatePanelConfig(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): PanelConfig {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new PanelConfigError(`Config is not valid TOML: ${message}`);
  }

  const result = panelConfigSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new PanelConfigError(`Invalid config:\n${lines.join('\n')}`);
  }

  const config = result.data;
  if (config.tls.insecure_http) {
    // Safety switch: forced off in production in code (CODEBASE.md §6).
    if (env.NODE_ENV === 'production') {
      throw new PanelConfigError(
        'tls.insecure_http is only allowed in development',
      );
    }
    return Object.freeze(config);
  }
  if (!config.tls.cert || !config.tls.key) {
    throw new PanelConfigError(
      'tls.cert and tls.key are required: the panel never serves plain HTTP, because login passwords are real server passwords',
    );
  }
  return Object.freeze(config);
}

/**
 * Loads the config from PANEL_CONFIG or /etc/panel/config.toml. Relative
 * paths inside the file are relative to the file, not the working directory.
 */
export function loadPanelConfig(
  env: NodeJS.ProcessEnv = process.env,
): PanelConfig {
  const path = env.PANEL_CONFIG || DEFAULT_CONFIG_PATH;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new PanelConfigError(`Cannot read config ${path}: ${message}`);
  }

  const config = validatePanelConfig(text, env);
  const fromConfigDir = (value: string) =>
    value && !isAbsolute(value) ? resolve(dirname(path), value) : value;
  return Object.freeze({
    ...config,
    storage: {
      data_dir: fromConfigDir(config.storage.data_dir),
      ...(config.storage.driver_packs_dir
        ? { driver_packs_dir: fromConfigDir(config.storage.driver_packs_dir) }
        : {}),
    },
    web: { static_dir: fromConfigDir(config.web.static_dir) },
  });
}
