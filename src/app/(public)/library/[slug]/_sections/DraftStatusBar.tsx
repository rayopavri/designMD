"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BG, BORDER, DANGER, INK, LIME, MONO, SUB, SURFACE_2 } from "@/lib/ui-data/tokens";
import { openAuthModal, useAuth } from "@/lib/ui-data/mockAuth";
import { BUNDLES_CLAIMED_EVENT } from "@/hooks/useBundleDetail";

type Status = "personal" | "pending_review" | "published" | "flagged" | "rejected" | undefined;

const COPY: Record<Exclude<Status, "published" | undefined>, { label: string; detail: string }> = {
  personal: {
    label: "Private draft",
    detail: "Only people with this link can open it. It isn't listed in the library or search.",
  },
  pending_review: {
    label: "Waiting for review",
    detail:
      "Submitted to the library. Editors check it before it's listed; until then only people with this link can open it.",
  },
  rejected: {
    label: "Not accepted",
    detail: "An editor reviewed it and didn't list it. Only people with this link can open it.",
  },
  flagged: {
    label: "Under re-review",
    detail: "People flagged this design skill, so editors are checking it again.",
  },
};

type Ownership =
  | { owned: false }
  | { owned: true; id: string; status: string; canSubmit: boolean; reasons: string[] };

// Status of a design skill that isn't published, shown at the top of the
// result page: what it is, who can see it, and (for its owner) what they can
// do next. Nothing goes to the library unless the owner submits it.
export function DraftStatusBar({ slug, status }: { slug: string; status: Status }) {
  const { user } = useAuth();
  const [ownership, setOwnership] = useState<Ownership | null>(null);
  // Bumped when drafts are claimed in this tab, so ownership is checked again.
  const [claimTick, setClaimTick] = useState(0);
  useEffect(() => {
    const bump = () => setClaimTick((n) => n + 1);
    window.addEventListener(BUNDLES_CLAIMED_EVENT, bump);
    return () => window.removeEventListener(BUNDLES_CLAIMED_EVENT, bump);
  }, []);
  const [state, setState] = useState<{ busy: boolean; message: string | null; error: boolean }>({
    busy: false,
    message: null,
    error: false,
  });

  useEffect(() => {
    if (!user || !status || status === "published") {
      setOwnership(null);
      return;
    }
    let cancelled = false;
    fetch(`/api/me/bundles/owned?slug=${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? r.json() : { owned: false }))
      .then((j: Ownership) => {
        if (!cancelled) setOwnership(j);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user, slug, status, claimTick]);

  if (!status || status === "published") return null;
  const owned = ownership?.owned ? ownership : null;
  const effectiveStatus = (owned?.status as Status) ?? status;
  const copy = COPY[effectiveStatus as keyof typeof COPY] ?? COPY.personal;

  async function act(action: "submit" | "withdraw") {
    if (!owned) return;
    if (
      action === "submit" &&
      !window.confirm(
        "Submit this design skill to the library? Editors review it, and if they approve, it's listed publicly for everyone.",
      )
    ) {
      return;
    }
    setState({ busy: true, message: null, error: false });
    try {
      const res = await fetch(`/api/me/bundles/${owned.id}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setState({ busy: false, message: body.message ?? "That didn't work. Try again in a minute.", error: true });
        return;
      }
      setOwnership({ ...owned, status: action === "submit" ? "pending_review" : "personal" });
      setState({
        busy: false,
        message: action === "submit" ? "Submitted. Editors will review it." : "Withdrawn. It's a private draft again.",
        error: false,
      });
    } catch {
      setState({ busy: false, message: "We couldn't reach UIUXskills. Try again.", error: true });
    }
  }

  return (
    <div
      className="mb-4 rounded-md border px-3 py-2.5 text-[12px] leading-[1.55]"
      style={{ borderColor: BORDER, background: SURFACE_2 }}
      role="status"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ background: SUB }} aria-hidden />
        <span style={{ color: INK }}>{owned ? `Your design skill · ${copy.label}` : copy.label}</span>
        <span style={{ color: SUB }}>{copy.detail}</span>
      </div>

      {owned && effectiveStatus === "personal" ? (
        owned.canSubmit ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => act("submit")}
              disabled={state.busy}
              className="rounded-md px-3 py-1.5 text-[12px] font-medium disabled:opacity-60"
              style={{ background: INK, color: BG }}
            >
              {state.busy ? "Submitting…" : "Submit to library"}
            </button>
            <span style={{ color: SUB }}>Optional. It stays private unless you submit it.</span>
          </div>
        ) : (
          <div className="mt-2" style={{ color: SUB }}>
            Not ready for the library yet:
            <ul className="mt-1 list-disc pl-5">
              {owned.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        )
      ) : null}

      {owned && effectiveStatus === "pending_review" ? (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => act("withdraw")}
            disabled={state.busy}
            className="rounded-md border px-2.5 py-1 text-[11.5px] disabled:opacity-60"
            style={{ borderColor: BORDER, color: SUB, fontFamily: MONO }}
          >
            {state.busy ? "Working…" : "Withdraw from review"}
          </button>
        </div>
      ) : null}

      {owned ? (
        <div className="mt-2" style={{ color: SUB }}>
          Re-run or delete it from{" "}
          <Link href="/account/bundles" className="underline" style={{ color: INK }}>
            Your design skills
          </Link>
          .
        </div>
      ) : !user ? (
        <div className="mt-2" style={{ color: SUB }}>
          Made this without an account?{" "}
          <button
            type="button"
            onClick={() => openAuthModal(`/library/${slug}`, "Sign in to keep this design skill in your account.")}
            className="underline"
            style={{ color: INK }}
          >
            Sign in on this browser
          </button>{" "}
          to keep it in Your design skills, where you can submit, re-run or delete it.
        </div>
      ) : null}

      {state.message ? (
        <div className="mt-2" style={{ color: state.error ? DANGER : LIME }}>
          {state.message}
        </div>
      ) : null}
    </div>
  );
}
