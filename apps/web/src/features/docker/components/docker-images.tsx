import { InlineError } from "@/components/ui/inline-error";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Panel, PanelHeader } from "@/components/ui/panel";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { formatBytes } from "@/features/monitoring/monitoring-format";
import type { DockerImage } from "../docker-contracts";
import { imageInUse, imageName, shortId } from "../docker-format";
import { useRemoveImage } from "../docker-hooks";

/** The images on the server, with their size and whether a container uses them. */
export function DockerImages({ images, isAdmin }: { images: DockerImage[]; isAdmin: boolean }) {
  const remove = useRemoveImage();
  const [asking, setAsking] = useState<DockerImage>();
  const [error, setError] = useState<string>();
  const password = useWithPassword(setError);
  const total = images.reduce((sum, image) => sum + image.size, 0);

  const run = async (image: DockerImage) => {
    setAsking(undefined);
    setError(undefined);
    await password.run(() => remove.mutateAsync(image.id));
  };

  return (
    <Panel className="overflow-hidden">
      <PanelHeader title={`Images · ${images.length} · ${formatBytes(total)}`} />
      {error ? (
        <InlineError className="mx-5 mt-2">
          {error}
        </InlineError>
      ) : null}
      {images.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted-foreground">No images.</p>
      ) : (
        <ul className="mt-2 divide-y divide-border border-t border-border">
          {images.map((image) => (
            <li key={image.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-sm">{imageName(image)}</p>
                <p className="text-xs text-muted-foreground">
                  {shortId(image.id)}
                  {image.tags.length > 1 ? ` · also ${image.tags.slice(1).join(", ")}` : ""}
                </p>
              </div>
              <span className="font-mono text-xs text-muted-foreground">{formatBytes(image.size)}</span>
              <span className="w-28 text-xs text-muted-foreground">
                {image.containers > 0 ? `${image.containers} container${image.containers === 1 ? "" : "s"}` : image.containers === 0 ? "Unused" : ""}
              </span>
              {isAdmin ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={imageInUse(image) || remove.isPending}
                  title={imageInUse(image) ? "A container uses it: remove the container first" : undefined}
                  onClick={() => setAsking(image)}
                >
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {asking ? (
        <ConfirmDialog destructive title={`Remove ${imageName(asking)}?`} confirmLabel="Remove" onCancel={() => setAsking(undefined)} onConfirm={() => void run(asking)}>
          It frees {formatBytes(asking.size)} (less if other images share its layers). It is downloaded again the next time
          something needs it.
        </ConfirmDialog>
      ) : null}
      <ReauthDialog open={password.asking} action="remove the image" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}
