import { Link } from "@tanstack/react-router";
import { Note, Warning } from "@/components/help/help-guide";
import { ErrorState } from "@/components/ui/state-panels";
import { RecipePage } from "@/features/setup/components/recipe-page";

/** The recipes this page starts, each with the values the page picked. */
const SSH_RECIPES = ["ssh-key-add", "ssh-key-remove", "ssh-password-login"] as const;
type SshRecipe = (typeof SSH_RECIPES)[number];

function isSshRecipe(id: string): id is SshRecipe {
  return (SSH_RECIPES as readonly string[]).includes(id);
}

interface SshRecipePageProps {
  recipeId: string;
  user?: string;
  keyLine?: string;
  fingerprint?: string;
}

/** Adding a key, removing one, or password login for one account. */
export function SshRecipePage({ recipeId, user = "", keyLine = "", fingerprint = "" }: SshRecipePageProps) {
  if (!isSshRecipe(recipeId)) return <ErrorState message={`${recipeId} isn't one of the SSH access steps.`} />;
  const start: Record<SshRecipe, Record<string, unknown>> = {
    "ssh-key-add": { username: user, key: keyLine },
    "ssh-key-remove": { username: user, fingerprint },
    "ssh-password-login": { username: user },
  };
  // The key and the account come from the page; changing them here would
  // make the preview describe something else than what was picked.
  const locked: Record<SshRecipe, readonly string[]> = {
    "ssh-key-add": [],
    "ssh-key-remove": ["username", "fingerprint"],
    "ssh-password-login": ["username"],
  };
  return (
    <RecipePage
      recipeId={recipeId}
      options={{
        back: { to: "/setup/ssh-access", label: "SSH access" },
        start: start[recipeId],
        locked: locked[recipeId],
        intro:
          recipeId === "ssh-password-login" ? <PasswordLoginIntro /> : undefined,
      }}
    />
  );
}

const LINK = "underline underline-offset-2";

/** What to know before either direction: the way back in, and what protects a password. */
function PasswordLoginIntro() {
  return (
    <div className="flex flex-col gap-2">
      <Warning>
        Turning password login off doesn't lock you out of this panel: the panel login goes through HTTPS, not SSH. If
        your key stops working, come back here and allow password login again.
      </Warning>
      <Note>
        Allowing it needs a password the account can log in with: set yours in{" "}
        <Link to="/settings" search={{ tab: "account" }} className={LINK}>
          Settings › Your account
        </Link>
        , someone else's in{" "}
        <Link to="/settings" search={{ tab: "accounts" }} className={LINK}>
          Settings › Other accounts
        </Link>
        . Bots guess SSH passwords all day, so also set up{" "}
        <Link to="/setup/recipes/$recipeId" params={{ recipeId: "fail2ban" }} className={LINK}>
          Block repeated login failures
        </Link>{" "}
        and SSH rate limiting in the{" "}
        <Link to="/setup/recipes/$recipeId" params={{ recipeId: "firewall" }} className={LINK}>
          Firewall
        </Link>
        .
      </Note>
    </div>
  );
}
