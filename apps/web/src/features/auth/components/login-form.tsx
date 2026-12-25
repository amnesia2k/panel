import { InlineError } from "@/components/ui/inline-error";
import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import { useLogin, useLoginStatus } from "../auth-hooks";
import { loginSchema, type LoginFields } from "../schemas/login.schema";
import { forgetSetupUser, readSetupUser } from "../setup-mode";

interface LoginFormProps {
  onLoggedIn: () => void;
}

/** Username, password, and the claim token until the panel is claimed. */
export function LoginForm({ onLoggedIn }: LoginFormProps) {
  const status = useLoginStatus();
  const loginMutation = useLogin();
  const [formError, setFormError] = useState<string>();
  const [claimAsked, setClaimAsked] = useState(false);
  // Shown once the server says the account has two-step login.
  const [totpAsked, setTotpAsked] = useState(false);
  const setupMode = status.data?.setupMode === true;
  // In setup mode root needs the token on every login, claimed or not.
  const needsClaim = claimAsked || setupMode || status.data?.claimed === false;
  // The admin account root just created, once setup mode has ended.
  const [setupUser] = useState(readSetupUser);
  const justSetUp = status.data !== undefined && !setupMode && setupUser !== undefined;

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<LoginFields>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: setupUser ?? "", password: "", claimToken: "", totpCode: "" },
  });

  const onSubmit = async (fields: LoginFields) => {
    setFormError(undefined);
    try {
      await loginMutation.mutateAsync({
        username: fields.username,
        password: fields.password,
        ...(fields.claimToken ? { claimToken: fields.claimToken } : {}),
        ...(totpAsked && fields.totpCode ? { totpCode: fields.totpCode } : {}),
      });
      forgetSetupUser();
      onLoggedIn();
    } catch (error: unknown) {
      if (!(error instanceof ApiRequestError)) {
        setFormError("Something went wrong. Try again.");
        return;
      }
      if (error.code === API_ERROR_CODES.claimRequired) {
        setClaimAsked(true);
        setError("claimToken", { type: "server", message: error.message }, { shouldFocus: true });
        return;
      }
      if (error.code === API_ERROR_CODES.totpRequired) {
        setTotpAsked(true);
        setError("totpCode", { type: "server", message: error.message }, { shouldFocus: true });
        return;
      }
      setFormError(error.message);
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="flex flex-col gap-4">
      {setupMode ? (
        <p className="rounded-md bg-amber-soft px-3 py-2 text-sm">
          This server has no admin account besides root yet. Log in as <span className="font-mono">root</span> with the claim
          token to create one; after that, root can't log in here.
        </p>
      ) : null}
      {justSetUp ? (
        <p role="status" className="rounded-md bg-signal-soft px-3 py-2 text-sm">
          Setup is done. Log in as <span className="font-mono">{setupUser}</span> with the password you chose.
        </p>
      ) : null}
      <TextField
        label="Username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.username?.message}
        {...register("username")}
      />
      <TextField
        label="Password"
        type="password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...register("password")}
      />
      {needsClaim ? (
        <TextField
          label="Claim token"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          hint={
            setupMode
              ? "Printed by the installer. Root needs it until the admin account exists; lost it? Run sudo panelctl reset-token."
              : "Printed by the installer. Needed only for the first login; lost it? Run sudo panelctl reset-token."
          }
          error={errors.claimToken?.message}
          {...register("claimToken")}
        />
      ) : null}
      {totpAsked ? (
        <TextField
          label="Code from your authenticator app"
          inputMode="numeric"
          autoComplete="one-time-code"
          spellCheck={false}
          className="font-mono"
          hint="Lost your phone? Type one of your recovery codes instead."
          error={errors.totpCode?.message}
          {...register("totpCode")}
        />
      ) : null}
      {formError ? (
        <InlineError>
          {formError}
        </InlineError>
      ) : null}
      <Button type="submit" isPending={loginMutation.isPending} pendingLabel="Logging in…">
        Log in
      </Button>
    </form>
  );
}
