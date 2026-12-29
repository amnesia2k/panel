import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import { checkKeyLogin, getSshAccess, getSshKeys } from "./ssh-access-api";

/** Query keys for Server setup › Access › SSH access. */
export const sshAccessKeys = {
  all: ["ssh-access"] as const,
  access: () => [...sshAccessKeys.all, "access"] as const,
  keys: (user: string) => [...sshAccessKeys.all, "keys", user] as const,
};

export const sshAccessQueryOptions = () =>
  queryOptions({ queryKey: sshAccessKeys.access(), queryFn: ({ signal }) => getSshAccess(signal) });

export function useSshAccess() {
  return useQuery(sshAccessQueryOptions());
}

export const sshKeysQueryOptions = (user: string) =>
  queryOptions({ queryKey: sshAccessKeys.keys(user), queryFn: ({ signal }) => getSshKeys(user, signal), enabled: user !== "" });

export function useSshKeys(user: string) {
  return useQuery(sshKeysQueryOptions(user));
}

export function useKeyLoginCheck() {
  return useMutation({
    mutationFn: ({ user, fingerprint, since }: { user: string; fingerprint: string; since?: string }) => checkKeyLogin(user, fingerprint, since),
  });
}
