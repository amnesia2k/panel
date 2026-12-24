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
                <th className="px-4 py-2 font-medium">Starts</th>
                <th className="px-4 py-2 font-medium">Next run</th>
                <th className="px-4 py-2 font-medium">Last run</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {timers.map((t) => (
                <tr key={t.unit}>
                  <td className="px-4 py-2 font-mono">{t.unit.replace(/\.timer$/, "")}</td>
                  <td className="px-4 py-2 font-mono text-muted-foreground">{t.activates}</td>
                  <td className="px-4 py-2 whitespace-nowrap">{when(t.next)}</td>
                  <td className="px-4 py-2 whitespace-nowrap text-muted-foreground">{when(t.last)}</td>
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
