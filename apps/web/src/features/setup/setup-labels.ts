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

/** The catalog's group ids as headings. Unknown groups show as they are. */
export const GROUP_LABELS: Readonly<Record<string, string>> = {
  base: "Base system",
  access: "Your access",
  security: "Security",
  software: "Software",
};

/**
 * The order a new server is best set up in: updates first, your own admin
 * account before SSH is locked down, the firewall before software that
 * opens ports. Recipes not listed (added later) go last, in catalog order.
 */
export const SETUP_ORDER: readonly string[] = [
  "system-upgrade",
  "unattended-upgrades",
  "timezone",
  "hostname",
  "swap",
  "essentials",
  "admin-user",
  "ssh-hardening",
  "firewall",
  "fail2ban",
  "docker",
  "docker-access",
  "web-server",
  "ssh-port",
  "build-tools",
  "python",
  "node",
  "pm2",
  "go",
  "postgresql",
  "postgres-database",
  "mariadb",
  "mariadb-database",
  "redis",
];

/** The recipe root may run in setup mode: creating the admin account. */
export const ADMIN_USER_RECIPE = "admin-user";
