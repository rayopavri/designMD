"use client";

/**
 * For pages that need a signed-in person. Waits until the sign-in check has
 * finished (useAuth().loading) before sending anyone to /login, so a refresh
 * or a direct link no longer bounces a signed-in person through /login.
 * Uses replace, so Back doesn't land on /login and bounce forward again.
 */
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/lib/ui-data/mockAuth";

export function useRequireSignIn(fallbackPath: string) {
  const auth = useAuth();
  const router = useRouter();
  const location = usePathname();
  const { user, loading } = auth;

  useEffect(() => {
    if (loading || user) return;
    router.replace(`/login?returnTo=${encodeURIComponent(location || fallbackPath)}`);
  }, [user, loading, router, location, fallbackPath]);

  return auth;
}
