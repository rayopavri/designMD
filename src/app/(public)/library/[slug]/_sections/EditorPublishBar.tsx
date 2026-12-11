"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BG, BORDER, DANGER, INK, LIME, MONO, SUB, SURFACE_2 } from "@/lib/ui-data/tokens";
import { useAuth } from "@/lib/ui-data/mockAuth";

type Status = "personal" | "pending_review" | "published" | "flagged" | "rejected" | undefined;

// Editors' generations no longer publish themselves. This bar sits under the
// captured screenshot so the editor looks at what the design skill was built
// from, then publishes with one click.
export function EditorPublishBar({ slug, status }: { slug: string; status: Status }) {
  const { user } = useAuth();
  const router = useRouter();
  const [isEditor, setIsEditor] = useState(false);
  const [state, setState] = useState<"idle" | "publishing" | "published" | "error">("idle");

  useEffect(() => {
    if (!user) {
      setIsEditor(false);
      return;
    }
    let cancelled = false;
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { user?: { isEditor?: boolean } | null } | null) => {
        if (!cancelled) setIsEditor(Boolean(j?.user?.isEditor));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Drafts submitted for review and private drafts, anyone's: editors can
  // publish over the owner. The creator stays the author either way; only
  // the reviewer is recorded as the editor.
  if (!isEditor || (status !== "pending_review" && status !== "personal")) return null;

  async function publish() {
    setState("publishing");
    try {
      const res = await fetch(`/api/admin/bundles/${encodeURIComponent(slug)}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json().catch(() => ({}))) as { slug?: string };
      setState("published");
      // Publishing moves a draft to its clean public address.
      window.setTimeout(() => {
        if (body.slug && body.slug !== slug) router.push(`/library/${encodeURIComponent(body.slug)}`);
        else window.location.reload();
      }, 800);
    } catch {
      setState("error");
    }
  }

  return (
    <div
      className="mt-3 rounded-md border px-3 py-2.5 flex flex-wrap items-center gap-3 text-[12px]"
      style={{ borderColor: BORDER, background: SURFACE_2 }}
    >
      <div className="flex-1 min-w-[220px]" style={{ color: SUB }}>
        <span style={{ color: INK }}>Editor check.</span> Is the captured page above the right site, and
        does the design skill match it? Publishing lists it in the library for everyone.
        {status === "personal" ? (
          <> This is still a private draft; its creator stays credited as the author.</>
        ) : null}
      </div>
      {state === "published" ? (
        <span style={{ color: LIME, fontFamily: MONO }}>Published</span>
      ) : (
        <button
          type="button"
          onClick={publish}
          disabled={state === "publishing"}
          className="shrink-0 rounded-md px-3 py-1.5 text-[12px] font-medium disabled:opacity-60"
          style={{ background: INK, color: BG }}
        >
          {state === "publishing" ? "Publishing…" : "Looks right, publish"}
        </button>
      )}
      {state === "error" ? (
        <span className="w-full" style={{ color: DANGER }}>
          Couldn&apos;t publish. Try again, or use the admin review queue.
        </span>
      ) : null}
    </div>
  );
}
