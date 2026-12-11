"use client";

import { useRequireSignIn } from "@/hooks/useRequireSignIn";
import { useEffect, useState } from "react";
import { BUNDLES_CLAIMED_EVENT } from "@/hooks/useBundleDetail";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { SectionLabel } from "@/components/ui/Shell";
import { BrandLogo } from "@/components/ui/BrandLogo";
import {
  BG,
  BORDER,
  BORDER_SOFT,
  DANGER,
  INK,
  LIME,
  MONO,
  MUTED,
  SUB,
  SURFACE,
} from "@/lib/ui-data/tokens";

interface UserBundle {
  id: string;
  slug: string;
  title: string;
  description: string;
  status: string;
  companionStatus: string;
  paletteColors: string[];
  brandLogoUrl: string | null;
  brandInitial: string | null;
  brandColor: string | null;
  sourceDomain: string | null;
  primaryCategoryName: string | null;
  updatedAt: string;
  canRegenerate: boolean;
  activeRunJobId: string | null;
  /** False while the first run is still writing the DESIGN.md. */
  hasDesignMd: boolean;
}

type OwnerAction = "delete" | "unpublish" | "regenerate" | "submit" | "withdraw";

const CONFIRM: Partial<Record<OwnerAction, string>> = {
  delete:
    "Delete this design skill? It leaves the library and your list, and anyone (you included) can generate this website again.",
  unpublish:
    "Unpublish this design skill? It leaves the library and search and stays here as your private draft, at a new private link. The old public link stops working.",
  regenerate:
    "Re-run the generator on this website? Your current version stays as it is until the new run succeeds, then it's replaced. This counts toward your hourly limit.",
  submit:
    "Submit this design skill to the library? Editors review it, and if they approve, it's listed publicly for everyone. You can withdraw it while it's waiting.",
};

const DONE: Record<OwnerAction, string> = {
  delete: "Deleted.",
  unpublish: "Unpublished. It's now a private draft with a new private link.",
  regenerate: "Re-running. You can leave this page; the new version replaces the old one when it's done.",
  submit: "Submitted. Editors will review it before it's listed.",
  withdraw: "Withdrawn. It's a private draft again.",
};

const LABEL: Record<OwnerAction, string> = {
  submit: "Submit to library",
  withdraw: "Withdraw from review",
  regenerate: "Re-run",
  unpublish: "Unpublish",
  delete: "Delete",
};

function actionsFor(b: UserBundle): OwnerAction[] {
  if (b.status === "personal") {
    return [...(["submit"] as const), ...(b.canRegenerate ? (["regenerate"] as const) : []), "delete"];
  }
  if (b.status === "pending_review") return ["withdraw", "delete"];
  if (b.status === "published") return ["unpublish", "delete"];
  return ["delete"];
}

type StatusVisual = { label: string; color: string };

const STATUS_VISUALS: Record<string, StatusVisual> = {
  personal: { label: "draft", color: MUTED },
  pending_review: { label: "in review", color: "#F5A623" },
  published: { label: "published", color: LIME },
  flagged: { label: "flagged", color: DANGER },
  rejected: { label: "rejected", color: DANGER },
  archived: { label: "archived", color: MUTED },
};

function statusVisual(s: string): StatusVisual {
  return STATUS_VISUALS[s] ?? { label: s, color: MUTED };
}

function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  const now = Date.now();
  const diff = Math.max(0, now - then);
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}mo ago`;
  const y = Math.floor(d / 365);
  return `${y}y ago`;
}

function OwnerActions({
  b,
  onChanged,
}: {
  b: UserBundle;
  onChanged: (action: OwnerAction, slug?: string) => void;
}) {
  const [busy, setBusy] = useState<OwnerAction | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  // A re-run in progress (from the server on load, or just started here).
  const [runJobId, setRunJobId] = useState<string | null>(b.activeRunJobId);
  // The run that is creating it (no DESIGN.md yet), not a re-run.
  const firstRun = !b.hasDesignMd;

  useEffect(() => {
    if (!runJobId) return;
    let cancelled = false;
    let timer: number | undefined;
    const check = async () => {
      try {
        const res = await fetch(`/api/generate/${runJobId}`);
        if (cancelled) return;
        if (res.status === 404 || res.status === 401 || res.status === 403) {
          // Signed out elsewhere, or the run is gone: stop checking.
          setRunJobId(null);
          setMessage({ text: "We lost track of this run. Refresh the page to see where it stands.", error: true });
          return;
        }
        if (res.ok) {
          const job = (await res.json()) as { status: string };
          if (cancelled) return;
          if (job.status === "completed") {
            setRunJobId(null);
            setMessage({
              text: firstRun ? "Finished. Open it to see the DESIGN.md." : "Re-run finished. The new version is on its page now.",
              error: false,
            });
            onChanged("regenerate");
            return;
          }
          if (job.status === "failed") {
            setRunJobId(null);
            setMessage({
              text: firstRun
                ? "This run failed. You can generate this website again from the Generate page."
                : "The re-run failed. Your previous version is unchanged. Try again later.",
              error: true,
            });
            return;
          }
        }
      } catch {
        // Network blip: keep checking.
      }
      if (!cancelled) timer = window.setTimeout(check, 4000);
    };
    void check();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
    // onChanged is recreated by the parent on every render; the job id is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runJobId]);

  const actions = actionsFor(b);

  async function run(action: OwnerAction) {
    const confirmText = CONFIRM[action];
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(action);
    setMessage(null);
    try {
      const res = await fetch(`/api/me/bundles/${b.id}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string; jobId?: string; slug?: string };
      if (!res.ok) {
        setMessage({ text: body.message ?? "That didn't work. Try again in a minute.", error: true });
        return;
      }
      setMessage({ text: DONE[action], error: false });
      if (action === "regenerate" && body.jobId) setRunJobId(body.jobId);
      else onChanged(action, body.slug);
    } catch {
      setMessage({ text: "We couldn't reach UIUXskills. Check your connection and try again.", error: true });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-2.5 pl-14 flex flex-wrap items-center gap-2">
      {runJobId ? (
        <span
          role="status"
          className="inline-flex items-center gap-1.5 text-[11.5px]"
          style={{ color: SUB, fontFamily: MONO }}
        >
          <span className="h-1.5 w-1.5 rounded-full animate-pulse" style={{ background: LIME }} aria-hidden />
          {firstRun
            ? "Still being written… it will be ready here in a minute or two."
            : "Re-running… your current version stays until the new one is ready."}
        </span>
      ) : (
        actions.map((a) => (
          <button
            key={a}
            type="button"
            onClick={() => run(a)}
            disabled={busy !== null}
            className="rounded-md border px-2.5 py-1 text-[11.5px] disabled:opacity-50"
            style={{
              borderColor: BORDER,
              color: a === "delete" ? DANGER : a === "submit" ? INK : SUB,
              fontFamily: MONO,
            }}
          >
            {busy === a ? "Working…" : LABEL[a]}
          </button>
        ))
      )}
      {message ? (
        <span
          role="status"
          className="text-[11.5px] w-full sm:w-auto"
          style={{ color: message.error ? DANGER : SUB }}
        >
          {message.text}
        </span>
      ) : null}
    </div>
  );
}

function BundleRow({
  b,
  onChanged,
}: {
  b: UserBundle;
  onChanged: (action: OwnerAction, slug?: string) => void;
}) {
  return (
    <div className="border-b py-5" style={{ borderColor: BORDER_SOFT }}>
      <BundleRowLink b={b} />
      <OwnerActions b={b} onChanged={onChanged} />
    </div>
  );
}

function BundleRowLink({ b }: { b: UserBundle }) {
  const v = statusVisual(b.status);
  const palette = (b.paletteColors ?? []).slice(0, 3);
  return (
    <Link href={`/library/${b.slug}`} className="block group">
      <div className="flex items-start gap-4">
        {/* Brand glyph */}
        <div
          className="shrink-0 h-10 w-10 rounded-md border inline-flex items-center justify-center overflow-hidden relative"
          style={{
            borderColor: BORDER,
            background: b.brandColor || SURFACE,
            color: INK,
          }}
        >
          <span
            className="absolute inset-0 inline-flex items-center justify-center text-[13px] font-medium"
            style={{ fontFamily: MONO }}
          >
            {(b.brandInitial || b.title.charAt(0) || "?").toUpperCase()}
          </span>
          <div className="relative z-10">
            <BrandLogo
              src={b.brandLogoUrl}
              fallbackDomain={b.sourceDomain}
              size={40}
            />
          </div>
        </div>

        {/* Main */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3">
            <h3
              className="text-[15px] font-medium tracking-[-0.012em] truncate"
              style={{ color: INK }}
            >
              {b.title}
            </h3>
            <div className="flex gap-0.5">
              {palette.map((c, i) => (
                <span
                  key={`${c}-${i}`}
                  className="h-2 w-2 rounded-full"
                  style={{ background: c, border: `1px solid ${BORDER}` }}
                />
              ))}
            </div>
          </div>
          <p
            className="mt-1 text-[12.5px] leading-[1.5] truncate"
            style={{ color: SUB }}
          >
            {b.description || "—"}
          </p>
          <div
            className="mt-1.5 text-[11px] inline-flex items-center gap-2"
            style={{ color: MUTED, fontFamily: MONO }}
          >
            <span>updated {timeAgo(b.updatedAt)}</span>
            {b.primaryCategoryName ? (
              <>
                <span>·</span>
                <span>{b.primaryCategoryName}</span>
              </>
            ) : null}
          </div>
        </div>

        {/* Status */}
        <div className="shrink-0 inline-flex items-center gap-1.5 mt-1">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: v.color }}
          />
          <span
            className="text-[10.5px] uppercase tracking-[0.22em]"
            style={{ color: v.color, fontFamily: MONO }}
          >
            {v.label}
          </span>
          <ArrowUpRight
            className="h-3.5 w-3.5 ml-1 opacity-0 group-hover:opacity-100 transition-opacity"
            style={{ color: SUB }}
          />
        </div>
      </div>
    </Link>
  );
}

function SkeletonRow() {
  return (
    <div className="border-b py-5" style={{ borderColor: BORDER_SOFT }}>
      <div className="flex items-start gap-4 animate-pulse">
        <div
          className="shrink-0 h-10 w-10 rounded-md"
          style={{ background: SURFACE }}
        />
        <div className="flex-1 space-y-2">
          <div className="h-3 w-40 rounded" style={{ background: SURFACE }} />
          <div className="h-3 w-64 rounded" style={{ background: SURFACE }} />
          <div className="h-2.5 w-24 rounded" style={{ background: SURFACE }} />
        </div>
        <div className="h-3 w-16 rounded" style={{ background: SURFACE }} />
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <div
      className="border rounded-xl px-6 py-12 text-center"
      style={{ borderColor: BORDER_SOFT, background: SURFACE }}
    >
      <p className="text-[14px]" style={{ color: SUB }}>
        You haven&apos;t generated any design skills yet.
      </p>
      <Link
        href="/generate"
        className="mt-4 inline-flex items-center gap-1.5 text-[13px] font-medium"
        style={{ color: INK }}
      >
        Generate your first
        <ArrowUpRight className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
}

function YourBundles() {
  const { user } = useRequireSignIn("/account/bundles");
  const [items, setItems] = useState<UserBundle[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped when drafts are claimed from the banner, so the list reloads.
  const [claimTick, setClaimTick] = useState(0);
  useEffect(() => {
    const bump = () => setClaimTick((n) => n + 1);
    window.addEventListener(BUNDLES_CLAIMED_EVENT, bump);
    return () => window.removeEventListener(BUNDLES_CLAIMED_EVENT, bump);
  }, []);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/me/bundles");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { data: UserBundle[] };
        if (!cancelled) {
          setItems(json.data ?? []);
          setError(null);
        }
      } catch (err) {
        console.error("[account/bundles] load failed:", err);
        if (!cancelled) {
          setError("We couldn't load your design skills just now. Refresh the page in a minute to try again.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, claimTick]);

  if (!user) return null;

  const loading = items === null && !error;
  const count = items?.length ?? 0;

  return (
    <section className="flex-1" style={{ background: BG }}>
      <div className="mx-auto max-w-3xl px-6 lg:px-8 py-16">
        <SectionLabel t="Account" />
        <h1
          className="mt-4 text-[36px] leading-[1.06] font-medium tracking-[-0.022em] inline-flex items-baseline gap-3"
          style={{ color: INK }}
        >
          Your design skills
          {!loading && !error && count > 0 ? (
            <span
              className="text-[18px] font-normal"
              style={{ color: MUTED, fontFamily: MONO }}
            >
              {count}
            </span>
          ) : null}
        </h1>
        <p className="mt-3 text-[14px] leading-[1.6]" style={{ color: SUB }}>
          {loading
            ? "Loading…"
            : error
              ? "Something went wrong loading your design skills."
              : count === 0
                ? "Anything you generate from a URL shows up here."
                : `Generated by ${user.displayName || "you"}. Re-run, unpublish or delete them here.`}
        </p>

        <div className="mt-8">
          {loading ? (
            <>
              <SkeletonRow />
              <SkeletonRow />
              <SkeletonRow />
            </>
          ) : error ? (
            <div
              className="border rounded-lg p-4 text-[13px]"
              style={{ borderColor: BORDER, color: SUB, background: SURFACE }}
            >
              {error}
            </div>
          ) : count === 0 ? (
            <EmptyState />
          ) : (
            items?.map((b) => (
              <BundleRow
                key={b.id}
                b={b}
                onChanged={(action, newSlug) => {
                  // Keep the confirmation visible briefly, then reflect the change.
                  window.setTimeout(() => {
                    setItems((prev) =>
                      (prev ?? []).flatMap((x) =>
                        x.id !== b.id
                          ? [x]
                          : action === "delete"
                            ? []
                            : action === "unpublish" || action === "withdraw"
                              ? [{ ...x, status: "personal", slug: newSlug ?? x.slug }]
                              : action === "submit"
                                ? [{ ...x, status: "pending_review" }]
                                : [{ ...x, activeRunJobId: null, hasDesignMd: true, updatedAt: new Date().toISOString() }],
                      ),
                    );
                  }, action === "delete" ? 1500 : 0);
                }}
              />
            ))
          )}
        </div>
      </div>
    </section>
  );
}

export default YourBundles;
