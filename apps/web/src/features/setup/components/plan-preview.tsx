import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  GitBranch,
  Hammer,
  FileText,
  HardDrive,
  KeyRound,
  Link2,
  Lock,
  Package,
  Power,
  Rocket,
  Search,
  Server,
  Shield,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import type { ReactNode } from "react";
import type { RecipeChange, RecipePlan } from "../setup-contracts";
import { PreviewGuide } from "../guides/page-guides";
import { FileDiff } from "./file-diff";

const KIND_ICON: Readonly<Record<string, ReactNode>> = {
  "apt.install": <Package aria-hidden className="h-4 w-4" />,
  "file.write": <FileText aria-hidden className="h-4 w-4" />,
  "service.enable": <Power aria-hidden className="h-4 w-4" />,
  "timezone.set": <Clock aria-hidden className="h-4 w-4" />,
  "apt.upgrade": <Package aria-hidden className="h-4 w-4" />,
  "apt.repo": <Package aria-hidden className="h-4 w-4" />,
  "service.reload": <Power aria-hidden className="h-4 w-4" />,
  "service.restart": <Power aria-hidden className="h-4 w-4" />,
  "hostname.set": <Server aria-hidden className="h-4 w-4" />,
  "swap.file": <HardDrive aria-hidden className="h-4 w-4" />,
  "user.create": <UserPlus aria-hidden className="h-4 w-4" />,
  "user.groups": <Users aria-hidden className="h-4 w-4" />,
  "ssh.key": <KeyRound aria-hidden className="h-4 w-4" />,
  "firewall.allow": <Shield aria-hidden className="h-4 w-4" />,
  "firewall.limit": <Shield aria-hidden className="h-4 w-4" />,
  "firewall.enable": <Shield aria-hidden className="h-4 w-4" />,
  "go.install": <Package aria-hidden className="h-4 w-4" />,
  "nvm.install": <Package aria-hidden className="h-4 w-4" />,
  "node.install": <Package aria-hidden className="h-4 w-4" />,
  "pm2.install": <Package aria-hidden className="h-4 w-4" />,
  "postgres.database": <Database aria-hidden className="h-4 w-4" />,
  "mariadb.database": <Database aria-hidden className="h-4 w-4" />,
  "ssh.socket-restart": <Power aria-hidden className="h-4 w-4" />,
  "ssh.keyRemove": <KeyRound aria-hidden className="h-4 w-4" />,
  "ssh.userPasswordAuth": <KeyRound aria-hidden className="h-4 w-4" />,
  "ssh.accessCheck": <Search aria-hidden className="h-4 w-4" />,
  "file.symlink": <Link2 aria-hidden className="h-4 w-4" />,
  "file.remove": <Trash2 aria-hidden className="h-4 w-4" />,
  "dir.ensure": <HardDrive aria-hidden className="h-4 w-4" />,
  "sysctl.set": <FileText aria-hidden className="h-4 w-4" />,
  "nginx.test": <Search aria-hidden className="h-4 w-4" />,
  "nginx.reload": <Power aria-hidden className="h-4 w-4" />,
  "certbot.cert": <Lock aria-hidden className="h-4 w-4" />,
  "certbot.install": <Lock aria-hidden className="h-4 w-4" />,
  "certbot.delete": <Trash2 aria-hidden className="h-4 w-4" />,
  "http.check": <Search aria-hidden className="h-4 w-4" />,
  "git.credentials": <KeyRound aria-hidden className="h-4 w-4" />,
  "app.node": <Package aria-hidden className="h-4 w-4" />,
  "app.sync": <GitBranch aria-hidden className="h-4 w-4" />,
  "app.build": <Hammer aria-hidden className="h-4 w-4" />,
  "app.migrate": <Database aria-hidden className="h-4 w-4" />,
  "app.start": <Rocket aria-hidden className="h-4 w-4" />,
  "app.check": <Search aria-hidden className="h-4 w-4" />,
  "app.stop": <Power aria-hidden className="h-4 w-4" />,
  "app.delete-files": <Trash2 aria-hidden className="h-4 w-4" />,
};

/** Changes that write a file, whose content the preview shows as a diff. */
const FILE_KINDS = new Set(["file.write", "ssh.key"]);

interface PlanPreviewProps {
  plan: RecipePlan;
}

/** Exactly what applying will do, file contents included, and what is already in place. */
export function PlanPreview({ plan }: PlanPreviewProps) {
  return (
    <div className="flex flex-col gap-4">
      {(plan.warnings ?? []).map((warning) => (
        <p key={warning} role="alert" className="flex items-start gap-2 rounded-md bg-amber-soft px-3 py-2 text-sm">
          <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-strong" />
          {warning}
        </p>
      ))}
      {plan.changes.length === 0 ? (
        <p className="flex items-center gap-2 text-sm">
          <CheckCircle2 aria-hidden className="h-4 w-4 text-signal-strong" />
          Nothing to change: this server already matches.
        </p>
      ) : (
        <div>
          <h3 className="mb-2 text-sm font-medium">
            {plan.changes.length === 1 ? "1 change" : `${plan.changes.length} changes`}, in this order
          </h3>
          <ol className="flex flex-col gap-3">
            {plan.changes.map((change, index) => (
              <li key={index} className="rounded-md border border-border p-3">
                <ChangeItem change={change} />
              </li>
            ))}
          </ol>
        </div>
      )}
      {plan.changes.length > 0 ? <PreviewGuide /> : null}
      {plan.unchanged.length > 0 ? (
        <div>
          <h3 className="mb-2 text-sm font-medium">Already in place</h3>
          <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
            {plan.unchanged.map((item) => (
              <li key={item} className="flex items-center gap-2">
                <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0 text-signal-strong" />
                {item}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function ChangeItem({ change }: { change: RecipeChange }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-2 text-sm font-medium">
        <span className="text-muted-foreground">{KIND_ICON[change.kind]}</span>
        {change.summary}
      </p>
      {change.packages && change.packages.length > 0 ? (
        <p className="font-mono text-xs text-muted-foreground">apt-get install {change.packages.join(" ")}</p>
      ) : null}
      {FILE_KINDS.has(change.kind) && change.content !== undefined ? (
        <details open={change.previous !== undefined}>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            <span className="font-mono">{change.path}</span>
            {change.mode ? <span className="ml-2">mode {change.mode}</span> : null}
            {change.previous === undefined ? <span className="ml-2">(new file)</span> : <span className="ml-2">(replaces the current file)</span>}
          </summary>
          <div className="mt-2">
            <FileDiff before={change.previous} after={change.content} />
          </div>
        </details>
      ) : null}
    </div>
  );
}
