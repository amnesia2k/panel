import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { InlineError } from "@/components/ui/inline-error";
import { LoadingState } from "@/components/ui/state-panels";
import { TextField } from "@/components/ui/text-field";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { cn } from "@/lib/cn";
import { getAccessPreview } from "../databases-api";
import type { Discovered } from "../databases-contracts";
import { engineLabel } from "../databases-format";
import { useCreateAccess, useDropAccess } from "../databases-hooks";
import { AccessGuide } from "./databases-guides";

type Mode = "read" | "write";

/**
 * "Let the panel log in": shows the exact statements the helper will run as
 * the engine's admin, then creates the panel's own account. Both creating
 * and removing are destructive in the helper, so they ask for the password.
 */
export function AccessDialog({ found, onClose }: { found: Discovered; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>("read");
  const [error, setError] = useState<string>();
  const [confirmDrop, setConfirmDrop] = useState(false);
  // What the password prompt says it unlocks: the last button pressed.
  const [doing, setDoing] = useState("create the panel's database account");
  const navigate = useNavigate();
  const create = useCreateAccess();
  const drop = useDropAccess();
  const password = useWithPassword(setError);
  const exists = found.connectionIds.length > 0;
  // A MongoDB or Redis that asks for a login: the administrator's, typed
  // now, sent once and kept nowhere.
  const [adminUser, setAdminUser] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const preview = useQuery({
    queryKey: ["databases", "access-preview", found.engine, mode],
    queryFn: () => getAccessPreview(found.engine, mode),
    gcTime: 0,
  });

  const onCreate = () => {
    setError(undefined);
    setDoing("create the panel's database account");
    void password.run(async () => {
      const connection = await create.mutateAsync({
        engine: found.engine,
        mode,
        ...(preview.data?.adminLogin ? { adminLogin: { adminUser: adminUser.trim(), adminPassword } } : {}),
      });
      onClose();
      void navigate({ to: "/databases/$id", params: { id: connection.id }, search: { tab: "browse", view: "rows" } });
    });
  };

  const onDrop = () => {
    setError(undefined);
    setConfirmDrop(false);
    setDoing("remove the panel's database account");
    void password.run(async () => {
      await drop.mutateAsync({ engine: found.engine, mode });
      onClose();
    });
  };

  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={`Let the panel log in to ${engineLabel(found.engine)}`}
      description="The panel creates its own database account, with a random password stored encrypted on this server."
      footer={
        <>
          {exists ? (
            confirmDrop ? (
              <Button variant="danger" isPending={drop.isPending} pendingLabel="Removing…" onClick={onDrop}>
                Yes, remove access
              </Button>
            ) : (
              <Button variant="ghost" className="mr-auto" onClick={() => setConfirmDrop(true)}>
                Remove access
              </Button>
            )
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            isPending={create.isPending}
            pendingLabel="Creating…"
            disabled={!preview.data || (preview.data.adminLogin && adminPassword === "")}
            onClick={onCreate}
          >
            {exists ? "Re-create access" : "Create the account"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <AccessGuide />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium">What may it do?</legend>
          <div className="flex gap-2">
            {(["read", "write"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
                className={cn(
                  "rounded-md border px-3 py-1.5",
                  mode === m ? "border-signal-strong bg-signal-soft font-medium" : "border-border hover:bg-muted",
                )}
              >
                {m === "read" ? "Read only" : "Read and write"}
              </button>
            ))}
          </div>
        </fieldset>
        {exists ? (
          <p className="rounded-md bg-amber-soft px-3 py-2 text-amber-strong">
            The panel already has access. Re-creating it resets its password and grants it the databases that exist now: do this
            after you create a new database.
          </p>
        ) : null}
        <div>
          <p className="mb-1 font-medium">{preview.data ? `It will run, as the server's admin, for the account ${preview.data.user}:` : "It will run:"}</p>
          {preview.isPending ? <LoadingState label="Preparing the statements…" /> : null}
          {preview.isError ? <InlineError>{preview.error.message}</InlineError> : null}
          {preview.data ? (
            <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
              {preview.data.statements.join("\n")}
            </pre>
          ) : null}
        </div>
        {preview.data?.adminLogin ? (
          <fieldset className="flex flex-col gap-3 rounded-md border border-border p-3">
            <legend className="px-1 font-medium">{engineLabel(found.engine)} asks for a login</legend>
            <p className="text-muted-foreground">
              Type its administrator&apos;s login (the one you set when you turned on its password). The panel uses it once to create
              its own account and doesn&apos;t keep it.
            </p>
            <TextField
              label={found.engine === "mongodb" ? "Administrator user" : "User (leave empty for the default user)"}
              value={adminUser}
              onChange={(e) => setAdminUser(e.target.value)}
              autoComplete="off"
              placeholder={found.engine === "mongodb" ? "admin" : "default"}
            />
            <TextField
              label="Password"
              type="password"
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              autoComplete="off"
            />
          </fieldset>
        ) : null}
        {error ? <InlineError>{error}</InlineError> : null}
      </div>
      <ReauthDialog
        open={password.asking}
        action={doing}
        onCancel={password.cancel}
        onConfirmed={() => void password.retry()}
      />
    </Dialog>
  );
}
