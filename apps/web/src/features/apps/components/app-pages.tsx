import { RecipePage } from "@/features/setup/components/recipe-page";
import { APP_RECIPE, APP_REMOVE_RECIPE, appInputs, isAppFieldHidden } from "../app-form";
import { FindApp } from "./app-detail-page";
import { ListeningPorts } from "./listening-ports";

const BACK = { to: "/apps", label: "Apps" } as const;

/** Deploy again: the app recipe, filled in from the app's settings. */
export function DeployAppPage({ name }: { name: string }) {
  return (
    <FindApp name={name}>
      {(app) => (
        <RecipePage
          recipeId={APP_RECIPE}
          options={{
            title: `Deploy ${name}`,
            description:
              "Deploys the branch's newest commit, or applies changed settings. If the new version doesn't start, the previous one is put back.",
            back: BACK,
            start: appInputs(app.settings),
            // The folder, its owner and how it runs are fixed: delete and add the app to change them.
            locked: ["name", "user", "runtime"],
            isHidden: isAppFieldHidden,
            intro: <ListeningPorts />,
          }}
        />
      )}
    </FindApp>
  );
}

/** Delete an app the panel deployed. */
export function DeleteAppPage({ name }: { name: string }) {
  return (
    <FindApp name={name}>
      {() => (
        <RecipePage
          recipeId={APP_REMOVE_RECIPE}
          options={{
            title: `Delete ${name}`,
            back: BACK,
            start: { name, delete_files: false },
            locked: ["name"],
          }}
        />
      )}
    </FindApp>
  );
}
