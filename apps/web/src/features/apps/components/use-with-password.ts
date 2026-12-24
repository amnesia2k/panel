import { useState } from "react";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";

/**
 * Runs an action that may need the password again (1006). When it does,
 * `asking` turns on; after the dialog confirms, `retry` runs it again.
 * Any other failure goes to onError as a message.
 */
export function useWithPassword(onError: (message: string) => void) {
  const [pending, setPending] = useState<() => Promise<void>>();

  const run = async (action: () => Promise<void>): Promise<void> => {
    try {
      await action();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError && error.code === API_ERROR_CODES.reauthRequired) {
        setPending(() => action);
        return;
      }
      onError(error instanceof Error ? error.message : "Something went wrong. Try again.");
    }
  };

  return {
    run,
    asking: pending !== undefined,
    cancel: () => setPending(undefined),
    retry: async () => {
      const action = pending;
      setPending(undefined);
      if (action) await run(action);
    },
  };
}
