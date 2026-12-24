import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSchedules } from "../logs-hooks";

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : "–");

/** What runs on a schedule: systemd timers and cron jobs, read-only. */
export function SchedulesView() {
  const schedules = useSchedules();
  if (schedules.isPending) return <LoadingState label="Reading timers and crontabs…" />;
  if (schedules.isError) return <ErrorState message={schedules.error.message} />;
  const { timers, cron } = schedules.data;
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">systemd timers · {timers.length}</h2>
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b border-border">
                <th className="px-4 py-2 font-medium">Timer</th>
                {/* On phones the unit it starts and the last run fold under the timer's name. */}
                <th className="hidden px-4 py-2 font-medium sm:table-cell">Starts</th>
                <th className="px-4 py-2 font-medium">Next run</th>
                <th className="hidden px-4 py-2 font-medium md:table-cell">Last run</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {timers.map((t) => (
                <tr key={t.unit}>
                  <td className="px-4 py-2 font-mono break-all">
                    {t.unit.replace(/\.timer$/, "")}
                    <span className="block text-xs text-muted-foreground sm:hidden">{t.activates}</span>
                  </td>
                  <td className="hidden px-4 py-2 font-mono text-muted-foreground sm:table-cell">{t.activates}</td>
                  <td className="px-4 py-2 sm:whitespace-nowrap">
                    {when(t.next)}
                    <span className="block text-xs text-muted-foreground md:hidden">last {when(t.last)}</span>
                  </td>
                  <td className="hidden px-4 py-2 whitespace-nowrap text-muted-foreground md:table-cell">{when(t.last)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Cron jobs · {cron.length}</h2>
        {cron.length === 0 ? (
          <p className="text-sm text-muted-foreground">No cron jobs.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {cron.map((job, i) => (
              <li key={`${job.source}-${i}`} className="flex flex-col gap-0.5 px-4 py-2">
                <p className="flex flex-wrap items-center gap-x-3 font-mono text-sm">
                  <span className="text-signal-strong">{job.schedule}</span>
                  <span className="text-xs text-muted-foreground">as {job.user}</span>
                </p>
                <p className="font-mono text-xs break-all">{job.command}</p>
                <p className="text-xs text-muted-foreground">{job.source}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
