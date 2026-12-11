import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { setCsrfToken } from "@/lib/api/csrf";
import { getCurrentSession, getLoginStatus, login, logout } from "./auth-api";
import { authKeys } from "./auth-keys";

export const loginStatusQueryOptions = () =>
  queryOptions({
    queryKey: authKeys.status(),
    queryFn: ({ signal }) => getLoginStatus(signal),
  });

/** The signed-in session. Also restores the CSRF token after a reload. */
export const sessionQueryOptions = () =>
  queryOptions({
    queryKey: authKeys.session(),
    queryFn: async ({ signal }) => {
      const session = await getCurrentSession(signal);
      setCsrfToken(session.csrfToken);
      return session;
    },
    // Never retry: a 401 must reach the route guard straight away.
    retry: false,
  });

export function useLoginStatus() {
  return useQuery(loginStatusQueryOptions());
}

export function useSession() {
  return useQuery(sessionQueryOptions());
}

export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: [...authKeys.all, "login"],
    mutationFn: login,
    onSuccess: async (session) => {
      setCsrfToken(session.csrfToken);
      // Drop anything cached for a previous user, then load the new session.
      queryClient.clear();
      await queryClient.fetchQuery(sessionQueryOptions());
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: [...authKeys.all, "logout"],
    mutationFn: logout,
    onSettled: () => {
      setCsrfToken(undefined);
      queryClient.clear();
    },
  });
}
