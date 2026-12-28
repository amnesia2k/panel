import type { StatusTone } from "@/components/ui/status-tones";
import type { JobState, JobStepState, RecipeState } from "./setup-contracts";

export const RECIPE_STATE_LABELS: Record<RecipeState, { label: string; tone: StatusTone }> = {
  done: { label: "Done", tone: "healthy" },
  partial: { label: "Partly done", tone: "attention" },
  todo: { label: "Not set up", tone: "neutral" },
  "needs-input": { label: "Needs your input", tone: "neutral" },
  blocked: { label: "Blocked", tone: "attention" },
};

export const JOB_STATE_LABELS: Record<JobState, { label: string; tone: StatusTone; explain: string }> = {
  running: { label: "Running", tone: "attention", explain: "Applying the changes. You can leave this page; the job keeps going." },
  succeeded: { label: "Succeeded", tone: "healthy", explain: "Every change was applied and checked." },
  "rolled-back": {
    label: "Rolled back",
    tone: "danger",
    explain: "A step failed, so every finished step was undone. The server is as it was before.",
  },
  failed: {
    label: "Failed",
    tone: "danger",
    explain: "A step failed and undoing the earlier steps failed too. Check the steps below; some changes may still be in place.",
  },
  interrupted: {
    label: "Interrupted",
    tone: "danger",
    explain: "The panel's helper stopped in the middle of this job (a restart or a reboot). Some steps may have run; plan the recipe again to see what is left.",
  },
};

export const STEP_STATE_LABELS: Record<JobStepState, string> = {
  pending: "Waiting",
  running: "Running",
  done: "Done",
  failed: "Failed",
  undone: "Undone",
  "undo-failed": "Undo failed",
};

/** How much a recipe matters on a typical server. */
export type RecipeNeed = "recommended" | "optional";

export const NEED_LABELS: Record<RecipeNeed, string> = {
  recommended: "Recommended",
  optional: "Optional",
};

export interface SetupSection {
  id: string;
  title: string;
  description: string;
  /** In the order they are best applied. */
  recipes: readonly { id: string; need: RecipeNeed }[];
}

/**
 * Server setup, grouped by what you are trying to do. The order inside a
 * section is the order a new server is best set up in: updates first, your
 * own account before SSH is locked down, the firewall before software that
 * opens ports. Recommended is what nearly every server wants; optional
 * depends on what you run on it.
 */
export const SETUP_SECTIONS: readonly SetupSection[] = [
  {
    id: "start",
    title: "Get started",
    description: "Updates, your own admin account and the basics every server needs.",
    recipes: [
      { id: "system-upgrade", need: "recommended" },
      { id: "admin-user", need: "recommended" },
      { id: "essentials", need: "recommended" },
      { id: "unattended-upgrades", need: "recommended" },
      { id: "timezone", need: "recommended" },
      { id: "swap", need: "optional" },
      { id: "hostname", need: "optional" },
    ],
  },
  {
    id: "secure",
    title: "Secure the server",
    description: "Close the ports you don't use and slow down anyone guessing passwords.",
    recipes: [
      { id: "firewall", need: "recommended" },
      { id: "fail2ban", need: "recommended" },
      { id: "ssh-hardening", need: "recommended" },
      { id: "ssh-port", need: "optional" },
    ],
  },
  {
    id: "apps",
    title: "Run your apps",
    description: "The web server for your sites, and only the runtimes your code uses.",
    recipes: [
      { id: "web-server", need: "recommended" },
      { id: "node", need: "optional" },
      { id: "pm2", need: "optional" },
      { id: "docker", need: "optional" },
      { id: "docker-switch", need: "optional" },
      { id: "docker-access", need: "optional" },
      { id: "python", need: "optional" },
      { id: "go", need: "optional" },
      { id: "build-tools", need: "optional" },
    ],
  },
  {
    id: "databases",
    title: "Databases",
    description: "Install only the ones your apps use. Each one listens on this server only.",
    recipes: [
      { id: "postgresql", need: "optional" },
      { id: "postgres-database", need: "optional" },
      { id: "mariadb", need: "optional" },
      { id: "mariadb-database", need: "optional" },
      { id: "mysql", need: "optional" },
      { id: "mysql-database", need: "optional" },
      { id: "mongodb", need: "optional" },
      { id: "mongodb-database", need: "optional" },
      { id: "redis", need: "optional" },
      { id: "valkey", need: "optional" },
      { id: "redis-user", need: "optional" },
      { id: "memcached", need: "optional" },
      { id: "sqlite", need: "optional" },
      { id: "clickhouse", need: "optional" },
      { id: "elasticsearch", need: "optional" },
      { id: "opensearch", need: "optional" },
      { id: "couchdb", need: "optional" },
      { id: "influxdb", need: "optional" },
      { id: "neo4j", need: "optional" },
      { id: "database-container", need: "optional" },
    ],
  },
];

/** The recipe root may run in setup mode: creating the admin account. */
export const ADMIN_USER_RECIPE = "admin-user";
