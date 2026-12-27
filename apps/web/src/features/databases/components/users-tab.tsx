import { Link } from "@tanstack/react-router";
import { Panel, PanelBody } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { useEngineUsers } from "../database-health-hooks";
import type { Connection } from "../databases-contracts";
import { UsersGuide } from "./health-guides";

/** The recipe that gives an app a database and an account, per engine. */
const DATABASE_RECIPE: Partial<Record<Connection["engine"], string>> = {
  postgresql: "postgres-database",
  mariadb: "mariadb-database",
  mysql: "mariadb-database",
};

/** Database accounts and roles, read-only; new ones come from the setup recipes. */
export function UsersTab({ connection }: { connection: Connection }) {
  const users = useEngineUsers(connection.id);
  const recipe = connection.local ? DATABASE_RECIPE[connection.engine] : undefined;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <UsersGuide />
        {recipe ? (
          <Link to="/setup/recipes/$recipeId" params={{ recipeId: recipe }} className="text-sm underline">
            Add a database and account for an app
          </Link>
        ) : null}
      </div>
      {users.isPending ? <LoadingState label="Asking the database…" /> : null}
      {users.isError ? <ErrorState message={users.error.message} /> : null}
      {users.data ? (
        <Panel>
          <PanelBody className="overflow-x-auto pt-4">
            {users.data.users.length === 0 ? (
              <p className="text-sm text-muted-foreground">No accounts to show.</p>
            ) : (
              <table className="w-full min-w-[36rem] text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-3 font-normal">Account</th>
                    <th className="py-1 pr-3 font-normal">Can log in</th>
                    <th className="py-1 font-normal">Rights</th>
                  </tr>
                </thead>
                <tbody>
                  {users.data.users.map((u) => (
                    <tr key={`${u.name}@${u.host}`} className="border-t border-border align-top">
                      <td className="py-2 pr-3 font-mono text-xs">
                        {u.name}
                        {u.host ? <span className="text-muted-foreground">@{u.host}</span> : null}
                      </td>
                      <td className="py-2 pr-3 text-xs">{u.canLogin ? "Yes" : "No (a role)"}</td>
                      <td className="py-2 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {u.superuser ? <StatusBadge tone="attention">Superuser</StatusBadge> : null}
                          {u.attributes.join(" · ") || (u.superuser ? "" : "—")}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </PanelBody>
        </Panel>
      ) : null}
      {users.data && users.data.notes.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
          {users.data.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
