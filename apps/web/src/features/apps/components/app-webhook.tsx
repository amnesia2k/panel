import { InlineError } from "@/components/ui/inline-error";
import { useState } from "react";
import { Command } from "@/components/help/help-guide";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { StatusBadge } from "@/components/ui/status-badge";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { basePath } from "@/lib/base-path";
import { webhookUrl } from "../app-form";
import type { HookAction } from "../apps-contracts";
import { useChangeHook } from "../apps-hooks";
import { WebhookGuide } from "./app-guides";
import { useWithPassword } from "@/features/auth/use-with-password";

interface AppWebhookProps {
  name: string;
  enabled: boolean;
  branch: string;
}

/** Deploy on every push to the branch: the URL and secret to give GitHub or GitLab. */
export function AppWebhook({ name, enabled, branch }: AppWebhookProps) {
  const hook = useChangeHook(name);
  const [secret, setSecret] = useState<string>();
  const [error, setError] = useState<string>();
  const password = useWithPassword(setError);
  const url = webhookUrl(window.location.origin, basePath(), name);

  const change = async (action: HookAction) => {
    setError(undefined);
    await password.run(async () => {
      const result = await hook.mutateAsync(action);
      setSecret(result.secret);
    });
  };

  return (
    <Panel>
      <PanelHeader title="Deploy on push" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          {enabled ? <StatusBadge tone="healthy">On</StatusBadge> : <StatusBadge tone="neutral">Off</StatusBadge>}
          <span className="text-muted-foreground">
            {enabled ? `A push to ${branch} deploys the app, with the same rollback as the Deploy button.` : `Turn on to deploy each push to ${branch}.`}
          </span>
        </div>
        {enabled ? <Command text={url} label="Payload URL" /> : null}
        {secret ? <Command text={secret} label="Secret (GitHub) or secret token (GitLab)" /> : null}
        <div className="flex flex-wrap gap-2">
          {enabled ? (
            <>
              {secret ? null : (
                <Button variant="outline" size="sm" onClick={() => void change("show")} isPending={hook.isPending && hook.variables === "show"} pendingLabel="Loading…">
                  Show the secret
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => void change("create")} isPending={hook.isPending && hook.variables === "create"} pendingLabel="Making…">
                New secret
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void change("delete")} isPending={hook.isPending && hook.variables === "delete"} pendingLabel="Turning off…">
                Turn off
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => void change("create")} isPending={hook.isPending} pendingLabel="Turning on…">
              Turn on
            </Button>
          )}
        </div>
        {error ? (
          <InlineError>
            {error}
          </InlineError>
        ) : null}
        <WebhookGuide url={url} branch={branch} />
      </PanelBody>
      <ReauthDialog open={password.asking} action="see or change the webhook secret" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}
