import React, { createContext, useContext, useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
const BASE = "";

type User = {
  id: number;
  email: string;
  username: string;
};

type OrgSummary = { id: number; name: string; slug: string };

type ImpersonationState = {
  isImpersonating: boolean;
  originalOrgId: number | null;
};

type AuthContextType = {
  user: User | null;
  orgs: OrgSummary[];
  activeOrgId: number;
  onboardingCompletedAt: string | null;
  impersonation: ImpersonationState;
  isLoading: boolean;
  /** True while the session is still being read; a guard must wait, not redirect. */
  isAuthPending: boolean;
  login: (user: User, orgs: OrgSummary[], activeOrgId: number) => void;
  logout: () => void;
  switchOrg: (orgId: number) => void;
  refreshSession: () => Promise<void>;
  startImpersonation: (targetOrgId: number) => void;
  stopImpersonation: () => void;
  refreshOnboarding: () => void;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [orgs, setOrgs] = useState<OrgSummary[]>([]);

  // 0 signals "not yet loaded" — consumers will wait for a real value
  const [activeOrgId, setActiveOrgId] = useState<number>(0);
  const [onboardingCompletedAt, setOnboardingCompletedAt] = useState<string | null>(null);
  const [impersonation, setImpersonation] = useState<ImpersonationState>({
    isImpersonating: false,
    originalOrgId: null,
  });

  const { data: authData, isLoading, isFetching } = useQuery({
    queryKey: ["auth_status"],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/auth/me`, { credentials: "include" });
      if (!res.ok) return null;
      return res.json();
    },
    // Prevent retries on 401s
    retry: false,
  });

  useEffect(() => {
    if (authData) {
      setUser({ id: authData.id, email: authData.email, username: authData.name });
      setOrgs(authData.orgs ?? []);
      if (!impersonation.isImpersonating) {
        setActiveOrgId(authData.activeOrgId ?? 0);
      }
      setOnboardingCompletedAt(authData.onboardingCompletedAt ?? null);
      // Store CSRF token if returned
      if (authData.csrfToken) {
        (window as Window & { __csrfToken?: string }).__csrfToken = authData.csrfToken;
      }
    } else {
      setUser(null);
      setOrgs([]);
      setOnboardingCompletedAt(null);
    }
  }, [authData, impersonation.isImpersonating]);

  // The state above is written by an effect, which runs AFTER the render in
  // which isLoading first turns false. A guard that reads "not loading and no
  // user" during that one render sends a signed-in person to /login, so a hard
  // refresh of any page logged you out. Reading straight from the query as
  // well closes that gap; the state still carries login, org switching and
  // impersonation.
  const derivedUser: User | null = authData
    ? { id: authData.id, email: authData.email, username: authData.name }
    : null;
  const effectiveUser = user ?? derivedUser;
  const effectiveOrgs = orgs.length > 0 ? orgs : (authData?.orgs ?? []);
  const effectiveActiveOrgId = activeOrgId || (impersonation.isImpersonating ? activeOrgId : authData?.activeOrgId ?? 0);
  const effectiveOnboarding = onboardingCompletedAt ?? authData?.onboardingCompletedAt ?? null;

  const refreshOnboarding = () => {
    queryClient.invalidateQueries({ queryKey: ["auth_status"] });
  };

  /**
   * Re-reads the session from the server and resolves once it is in the cache.
   *
   * Signing in happens outside this provider, so without this the cached
   * "signed out" answer from the login page's own load survives the login and
   * RequireAuth sends the person straight back to /login. Awaiting the refetch
   * before navigating is what makes the redirect land.
   */
  const refreshSession = () => queryClient.refetchQueries({ queryKey: ["auth_status"] });

  /**
   * True while we still do not know who the viewer is.
   *
   * `isLoading` alone is only true on the very first load, so during any
   * refetch — signing in being the one that matters — a guard reading it sees
   * "finished loading, nobody here" and redirects a person who has just
   * authenticated straight back to the login page. Nobody is sent away while
   * the question is still outstanding.
   */
  const isAuthPending = isLoading || (isFetching && !effectiveUser);

  const login = (newUser: User, newOrgs: OrgSummary[], newActiveOrgId: number) => {
    setUser(newUser);
    setOrgs(newOrgs);
    setActiveOrgId(newActiveOrgId);
    queryClient.invalidateQueries();
  };

  const logout = () => {
    setUser(null);
    setOrgs([]);
    setImpersonation({ isImpersonating: false, originalOrgId: null });
    queryClient.clear();
  };

  const switchOrg = (orgId: number) => {
    setActiveOrgId(orgId);
    queryClient.clear();
  };

  const startImpersonation = (targetOrgId: number) => {
    if (!user) return; // Must be logged in

    setImpersonation({
      isImpersonating: true,
      originalOrgId: activeOrgId,
    });
    setActiveOrgId(targetOrgId);

    // Clear all queries since we are shifting contexts
    queryClient.clear();
  };

  const stopImpersonation = () => {
    if (!impersonation.isImpersonating || !impersonation.originalOrgId) return;

    setActiveOrgId(impersonation.originalOrgId);
    setImpersonation({
      isImpersonating: false,
      originalOrgId: null,
    });

    // Clear all queries to refetch your original data
    queryClient.clear();
  };

  return (
    <AuthContext.Provider
      value={{
        user: effectiveUser,
        orgs: effectiveOrgs,
        activeOrgId: effectiveActiveOrgId,
        onboardingCompletedAt: effectiveOnboarding,
        impersonation,
        isLoading,
        isAuthPending,
        login,
        logout,
        switchOrg,
        startImpersonation,
        stopImpersonation,
        refreshOnboarding,
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
