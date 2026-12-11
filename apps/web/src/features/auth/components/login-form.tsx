import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import { useLogin, useLoginStatus } from "../auth-hooks";
import { loginSchema, type LoginFields } from "../schemas/login.schema";

interface LoginFormProps {
  onLoggedIn: () => void;
}

/** Username, password, and the claim token until the panel is claimed. */
export function LoginForm({ onLoggedIn }: LoginFormProps) {
  const status = useLoginStatus();
  const loginMutation = useLogin();
  const [formError, setFormError] = useState<string>();
  const [claimAsked, setClaimAsked] = useState(false);
  const needsClaim = claimAsked || status.data?.claimed === false;

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<LoginFields>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: "", password: "", claimToken: "" },
  });

  const onSubmit = async (fields: LoginFields) => {
    setFormError(undefined);
    try {
      await loginMutation.mutateAsync({
        username: fields.username,
        password: fields.password,
        ...(fields.claimToken ? { claimToken: fields.claimToken } : {}),
      });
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
      setFormError(error.message);
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="flex flex-col gap-4">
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
          hint="Printed by the installer. Needed only for the first login; lost it? Run sudo panelctl reset-token."
          error={errors.claimToken?.message}
          {...register("claimToken")}
        />
      ) : null}
      {formError ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {formError}
        </p>
      ) : null}
      <Button type="submit" isPending={loginMutation.isPending} pendingLabel="Logging in…">
        Log in
      </Button>
    </form>
  );
}
