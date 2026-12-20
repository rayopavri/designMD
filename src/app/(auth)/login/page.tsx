"use client";

import { Suspense, useEffect, useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthCard } from "@/components/ui/AuthCard";
import { postAuthDestination, useAuth } from "@/lib/ui-data/mockAuth";
import { safeInternalPath } from "@/lib/security/redirects";
import Link from "next/link";
import { BG, BORDER_SOFT, INK, SUB, SURFACE } from "@/lib/ui-data/tokens";

function Login() {
  const router = useRouter();
  const search = useSearchParams().toString();
  const returnTo = useMemo(
    () => safeInternalPath(new URLSearchParams(search).get("returnTo"), "/generate"),
    [search],
  );
  const { user } = useAuth();

  // If already signed in, bounce straight to the destination.
  useEffect(() => {
    if (user) router.replace(postAuthDestination(returnTo));
  }, [user, router, returnTo]);

  return (
    <section className="flex-1 min-h-[calc(100vh-3.5rem-1.75rem)]" style={{ background: BG }}>
      <div className="mx-auto max-w-6xl px-6 lg:px-8 py-12 lg:py-16 grid grid-cols-1 lg:grid-cols-[1fr_420px] gap-8 lg:gap-12 items-center">
        {/* Left — what an account is for (the h1 shows at every width; the list from lg) */}
        <div className="w-full max-w-[420px] mx-auto lg:mx-0 lg:max-w-[34rem]">
          <h1
            className="text-[34px] lg:text-[56px] leading-[1.04] lg:leading-[1.02] font-medium tracking-[-0.022em] lg:mb-8"
            style={{ color: INK }}
          >
            Stop fighting the model&apos;s defaults.
          </h1>
          <ul className="hidden lg:block space-y-4 text-[15px] leading-[1.6]" style={{ color: SUB }}>
            <li>
              <span className="font-medium" style={{ color: INK }}>Browsing is open.</span>{" "}
              Every DESIGN.md in the library, with its token preview, is free to browse without an account.{" "}
              <Link href="/library" className="underline underline-offset-4" style={{ color: INK }}>
                Browse the library
              </Link>
            </li>
            <li>
              <span className="font-medium" style={{ color: INK }}>An account gets you the files.</span>{" "}
              Read, copy and download each DESIGN.md and companion prompt, save favorites, and run
              up to 10 generations an hour.
            </li>
          </ul>
        </div>

        {/* Right — auth card */}
        <div
          className="w-full max-w-[420px] mx-auto rounded-xl border p-7"
          style={{ background: SURFACE, borderColor: BORDER_SOFT, color: INK }}
        >
          <AuthCard variant="full" />
        </div>
      </div>
    </section>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <Login />
    </Suspense>
  );
}
