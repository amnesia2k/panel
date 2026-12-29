import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { navigationHolds, useNavigationHolds } from "@/lib/navigation-lock";

/**
 * Keeps people on the page while something they started is still going:
 * a request in flight (saving, checking, starting) or a job that is
 * running. Leaving hid the progress and showed the start button again, so
 * people reloaded or started the same work twice. There is deliberately no
 * "leave anyway": the wait is the answer. Going to the login page (session
 * expired, logged out) always goes through.
 */
export function NavigationGuard() {
  const queryClient = useQueryClient();
  const requests = useIsMutating();
  const holds = useNavigationHolds();

  // Read fresh on every attempt, so the answer is never a stale render's.
  const busy = () => queryClient.isMutating() > 0 || navigationHolds().length > 0;

  const blocker = useBlocker({
    shouldBlockFn: ({ next }) => next.fullPath !== "/login" && busy(),
    // The browser shows its own "Leave site?" prompt; reloading can't be stopped outright.
    enableBeforeUnload: busy,
    withResolver: true,
  });

  if (blocker.status !== "blocked") return null;

  // It ended while the dialog was open. Don't move on by itself: the page
  // now shows whether it worked, which is worth a look before leaving.
  if (requests === 0 && holds.length === 0) {
    return (
      <Dialog
        open
        size="sm"
        onClose={blocker.reset}
        title="It's finished"
        footer={
          <>
            <Button variant="ghost" onClick={blocker.reset}>
              Stay and see the result
            </Button>
            <Button onClick={blocker.proceed} autoFocus>
              Go there now
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted-foreground">You can leave this page now.</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      size="sm"
      onClose={blocker.reset}
      title="Wait for this to finish"
      footer={
        <Button onClick={blocker.reset} autoFocus>
          Stay here
        </Button>
      }
    >
      <div className="flex flex-col gap-2 text-sm text-muted-foreground">
        <p className="text-foreground">{holds[0] ?? "A change you started is still being sent to the server."}</p>
        <p>
          You can move around the panel once it is done. Leaving now would hide its progress, and starting it again
          would run the same work twice.
        </p>
      </div>
    </Dialog>
  );
}
