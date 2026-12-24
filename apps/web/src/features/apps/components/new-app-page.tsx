import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { TextField } from "@/components/ui/text-field";
import { RecipePage } from "@/features/setup/components/recipe-page";
import { APP_RECIPE, isAppFieldHidden, newAppInputs, type NewAppSource } from "../app-form";
import { inspectRepo } from "../apps-api";
import type { AppSource, GitAccess, Inspection } from "../apps-contracts";
import { GitAccessStep } from "./git-access-step";
import { InspectionNotes } from "./inspection-notes";
import { NewAppGuide } from "./app-guides";
import { ListeningPorts } from "./listening-ports";
import { RunAsField } from "./run-as-field";
import { accountsQueryOptions } from "../apps-hooks";
import { defaultAccount } from "../default-account";
import { useSession } from "@/features/auth/auth-hooks";
import { PageHeader } from "@/components/layout/page-header";

/** The same rules the helper checks, so a typo is caught before any call. */
const NAME_PATTERN = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;
const USER_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;

interface Found {
  source: NewAppSource;
  inspection: Inspection;
}

/**
 * Add an app in four steps: where the code is, access to it, which branch,
 * then the app recipe's form filled in from what the repository holds.
 */
export function NewAppPage() {
  const [source, setSource] = useState<AppSource>();
  const [token, setToken] = useState("");
  const [access, setAccess] = useState<GitAccess>();
  const [found, setFound] = useState<Found>();

  if (source && found) {
    return (
      <RecipePage
        recipeId={APP_RECIPE}
        options={{
          title: `Deploy ${source.app}`,
          description: "Check what the panel found, change anything that's wrong, then preview the deploy.",
          back: { to: "/apps", label: "Apps" },
          start: newAppInputs(found.source, found.inspection, token),
          locked: ["name", "user", "repo"],
          isHidden: isAppFieldHidden,
          intro: (
            <>
              <InspectionNotes inspection={found.inspection} />
              <ListeningPorts />
            </>
          ),
        }}
      />
    );
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <Link to="/apps" className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="h-4 w-4" />
        Apps
      </Link>
      <PageHeader
        title="Add an app"
        description="The panel clones the repository into /var/www/<name>, builds it and keeps it running as the account you choose."
        help={<NewAppGuide />}
      />
      <Panel>
        <PanelHeader title="1. Where the code is" />
        <PanelBody>
          <SourceForm
            done={source}
            onDone={(next) => {
              setSource(next);
              setAccess(undefined);
            }}
            onEdit={() => {
              setSource(undefined);
              setAccess(undefined);
            }}
          />
        </PanelBody>
      </Panel>
      {source ? (
        <Panel>
          <PanelHeader title="2. Access to the repository" />
          <PanelBody>
            {access ? (
              <p className="text-sm">The app's account can read the repository ({access.branches.length} branches).</p>
            ) : (
              <GitAccessStep source={source} token={token} onToken={setToken} onAccess={setAccess} />
            )}
          </PanelBody>
        </Panel>
      ) : null}
      {source && access ? (
        <Panel>
          <PanelHeader title="3. Branch to deploy" />
          <PanelBody>
            <BranchStep source={source} token={token} access={access} onFound={setFound} />
          </PanelBody>
        </Panel>
      ) : null}
    </div>
  );
}

interface SourceFormProps {
  done: AppSource | undefined;
  onDone: (source: AppSource) => void;
  onEdit: () => void;
}

function SourceForm({ done, onDone, onEdit }: SourceFormProps) {
  const [name, setName] = useState(done?.app ?? "");
  const [picked, setUser] = useState(done?.user ?? "");
  const accounts = useQuery(accountsQueryOptions());
  const session = useSession();
  // Until one is picked, the form shows (and submits) the default account.
  const user = picked || defaultAccount(accounts.data, session.data?.user);
  const [repo, setRepo] = useState(done?.repo ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next: Record<string, string> = {};
    if (!NAME_PATTERN.test(name)) next.name = "2 to 32 lower-case letters, digits and dashes, starting with a letter.";
    if (!USER_PATTERN.test(user) || user === "root") next.user = "An account on this server (not root), like deploy.";
    if (repo === "") next.repo = "Paste the repository's SSH or HTTPS address.";
    setErrors(next);
    if (Object.keys(next).length === 0) onDone({ app: name, user, repo });
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-5">
      <TextField
        label="App name"
        className="max-w-sm font-mono"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={name}
        disabled={done !== undefined}
        hint="Short and lower-case, like shop or api. Its folder is /var/www/<name>."
        error={errors.name}
        onChange={(event) => setName(event.target.value.trim())}
      />
      <RunAsField value={user} onChange={setUser} disabled={done !== undefined} error={errors.user} />
      <TextField
        label="Repository"
        className="max-w-xl font-mono"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="git@github.com:you/app.git"
        value={repo}
        disabled={done !== undefined}
        hint="SSH (git@github.com:you/app.git) uses a deploy key. HTTPS (https://github.com/you/app.git) works for public repositories, or private ones with a token."
        error={errors.repo}
        onChange={(event) => setRepo(event.target.value.trim())}
      />
      <div>
        {done ? (
          <Button type="button" variant="outline" onClick={onEdit}>
            Change
          </Button>
        ) : (
          <Button type="submit">Continue</Button>
        )}
      </div>
    </form>
  );
}

interface BranchStepProps {
  source: AppSource;
  token: string;
  access: GitAccess;
  onFound: (found: Found) => void;
}

function BranchStep({ source, token, access, onFound }: BranchStepProps) {
  const [branch, setBranch] = useState(access.defaultBranch ?? access.branches[0] ?? "main");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string>();

  const read = async () => {
    setReading(true);
    setError(undefined);
    try {
      const inspection = await inspectRepo({ ...source, token: token || undefined }, branch);
      onFound({ source: { name: source.app, user: source.user, repo: source.repo, branch }, inspection });
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : "The repository couldn't be read.");
    } finally {
      setReading(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Branch
        <select value={branch} onChange={(event) => setBranch(event.target.value)} className="h-10 max-w-sm rounded-md border border-border bg-surface px-3 font-mono text-sm font-normal">
          {access.branches.map((b) => (
            <option key={b} value={b}>
              {b}
              {b === access.defaultBranch ? " (default)" : ""}
            </option>
          ))}
        </select>
      </label>
      <p className="text-sm text-muted-foreground">
        The panel reads the branch's files (nothing runs) to fill in how to install, build and start the app.
      </p>
      <div>
        <Button onClick={() => void read()} isPending={reading} pendingLabel="Reading the repository…" disabled={access.branches.length === 0}>
          Continue
        </Button>
      </div>
      {access.branches.length === 0 ? <p className="text-sm text-danger">The repository has no branches yet: push some code first.</p> : null}
      {error ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
