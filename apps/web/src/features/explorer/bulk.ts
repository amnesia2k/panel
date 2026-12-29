import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";

/** One entry a bulk action couldn't change, and the helper's reason. */
export interface BulkFailure {
  name: string;
  message: string;
}

/**
 * Words for a helper refusal in a bulk result. A protected path's "type
 * its name" means nothing in a list of several: that one is done alone.
 */
export function failureMessage(message: string): string {
  if (/type its name/i.test(message)) return "protected: change it on its own, where its name can be typed";
  return message;
}

/**
 * Runs change on each name in turn, as PLAN.md 5.11.4 has bulk actions:
 * the helper checks every entry on its own, so one refusal doesn't stop
 * the rest. Names in done are skipped and added to as they succeed, so a
 * retry after the password dialog doesn't change anything twice. A
 * password request (1006) stops the run and is thrown for the dialog.
 */
export async function runEach(names: string[], done: Set<string>, change: (name: string) => Promise<unknown>): Promise<BulkFailure[]> {
  const failures: BulkFailure[] = [];
  for (const name of names) {
    if (done.has(name)) continue;
    try {
      await change(name);
      done.add(name);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError && error.code === API_ERROR_CODES.reauthRequired) throw error;
      failures.push({ name, message: failureMessage(error instanceof Error ? error.message : "Something went wrong.") });
    }
  }
  return failures;
}

/** The summary shown when some entries were refused. */
export function failureSummary(total: number, failures: BulkFailure[]): string {
  const lines = failures.map((f) => `${f.name}: ${f.message}`);
  return [`${total - failures.length} of ${total} done. Not changed:`, ...lines].join("\n");
}
