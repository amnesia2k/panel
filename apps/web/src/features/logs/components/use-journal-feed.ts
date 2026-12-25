import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLiveStream } from "@/lib/live/use-live-stream";
import { getJournal } from "../logs-api";
import { journalSchema, type JournalEntry, type JournalFilters } from "../logs-contracts";
import { appendEntries } from "../logs-format";
import { logsKeys } from "../logs-keys";

/** How often a followed journal asks for what came next. */
const FOLLOW_MS = 2_000;

interface Feed {
  /** dataUpdatedAt of the first page these lines grew from. */
  at: number;
  entries: JournalEntry[];
  cursor?: string;
}

/**
 * The journal for a set of filters: one page, then (while following) only
 * the lines after the last cursor, appended. The live socket pushes them;
 * while it is down they are polled. Changing a filter starts over.
 */
export function useJournalFeed(filters: JournalFilters, follow: boolean) {
  const first = useQuery({
    queryKey: logsKeys.journal(filters),
    queryFn: ({ signal }) => getJournal(filters, undefined, signal),
    // Logs can hold secrets: not kept once the page is left.
    gcTime: 0,
  });
  const [feed, setFeed] = useState<Feed>({ at: 0, entries: [] });
  const [followError, setFollowError] = useState<string>();

  let current = feed;
  if (first.data && first.dataUpdatedAt !== feed.at) {
    current = { at: first.dataUpdatedAt, entries: first.data.entries, cursor: first.data.cursor };
    setFeed(current);
  }

  const filtersKey = JSON.stringify(filters);
  const { at, cursor } = current;
  const stream = useLiveStream({
    kind: "journal",
    enabled: follow && cursor !== undefined,
    // Reopened per first page (a reload or new filters), not per cursor: the server keeps the cursor.
    resetKey: `${filtersKey}\n${at}`,
    params: () => {
      const f = JSON.parse(filtersKey) as JournalFilters;
      return { ...f, ...(current.cursor ? { after: current.cursor } : {}) };
    },
    schema: journalSchema,
    onData: (page) =>
      setFeed((prev) =>
        prev.at !== at ? prev : { ...prev, entries: page.entries.length ? appendEntries(prev.entries, page.entries) : prev.entries, cursor: page.cursor ?? prev.cursor },
      ),
  });
  const streaming = stream.live;

  useEffect(() => {
    if (!follow || !cursor || streaming) return;
    const controller = new AbortController();
    // One request at a time: the next waits for this one to finish.
    const timer = setTimeout(async () => {
      try {
        const page = await getJournal(JSON.parse(filtersKey) as JournalFilters, cursor, controller.signal);
        setFollowError(undefined);
        setFeed((prev) =>
          prev.at !== at ? prev : { ...prev, entries: page.entries.length ? appendEntries(prev.entries, page.entries) : prev.entries, cursor: page.cursor ?? prev.cursor },
        );
      } catch (error: unknown) {
        if (!controller.signal.aborted) setFollowError(error instanceof Error ? error.message : "Following stopped.");
        // Try again on the next tick with the same cursor.
        setFeed((prev) => (prev.at !== at ? prev : { ...prev }));
      }
    }, FOLLOW_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [follow, cursor, at, filtersKey, current.entries.length, streaming]);

  return { first, entries: current.entries, followError: stream.error ?? followError, streaming };
}
