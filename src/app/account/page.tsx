"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { BG, BORDER, BORDER_SOFT, DANGER, INK, MONO, MUTED, SUB } from "@/lib/ui-data/tokens";
import { deleteAccount, useAuth } from "@/lib/ui-data/mockAuth";

function Account() {
  const { user } = useAuth();
  const router = useRouter();
  const location = usePathname();

  useEffect(() => {
    if (!user) router.push(`/login?returnTo=${encodeURIComponent(location || "/account")}`);
  }, [user, router, location]);

  if (!user) return null;

  return (
    <section className="flex-1" style={{ background: BG }}>
      <div className="mx-auto max-w-3xl px-6 lg:px-8 py-16">
        <div
          className="text-[10.5px] uppercase tracking-[0.22em] mb-4"
          style={{ fontFamily: MONO, color: MUTED }}
        >
          Account · placeholder
        </div>
        <h1
          className="text-[36px] leading-[1.06] font-medium tracking-[-0.022em] mb-3"
          style={{ color: INK }}
        >
          Hello, {user.displayName}.
        </h1>
        <p className="text-[14px] leading-[1.6]" style={{ color: SUB }}>
          The full account section (design skills, submissions, settings, profile) is coming next. For
          now this confirms sign-in is working — your session persists across reloads and you can
          sign out from the menu in the header.
        </p>
        <div
          className="mt-8 pt-6 border-t text-[12.5px] grid grid-cols-1 sm:grid-cols-2 gap-3"
          style={{ borderColor: BORDER_SOFT, color: SUB }}
        >
          <div>
            <div style={{ color: MUTED, fontFamily: MONO }} className="text-[10.5px] uppercase tracking-[0.22em] mb-1">
              Email
            </div>
            <div style={{ color: INK, fontFamily: MONO }}>{user.email}</div>
          </div>
          <div>
            <div style={{ color: MUTED, fontFamily: MONO }} className="text-[10.5px] uppercase tracking-[0.22em] mb-1">
              Handle
            </div>
            <div style={{ color: INK, fontFamily: MONO }}>
              {user.handle ? `@${user.handle}` : "—"}
            </div>
          </div>
          <div>
            <div style={{ color: MUTED, fontFamily: MONO }} className="text-[10.5px] uppercase tracking-[0.22em] mb-1">
              Sign-in method
            </div>
            <div style={{ color: INK, fontFamily: MONO }}>{user.provider}</div>
          </div>
          <div>
            <div style={{ color: MUTED, fontFamily: MONO }} className="text-[10.5px] uppercase tracking-[0.22em] mb-1">
              Preferred tools
            </div>
            <div style={{ color: INK, fontFamily: MONO }}>
              {user.preferredTools.length ? user.preferredTools.join(", ") : "—"}
            </div>
          </div>
        </div>
        <DeleteAccount />
      </div>
    </section>
  );
}

function DeleteAccount() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirmDelete() {
    setBusy(true);
    setError(null);
    const result = await deleteAccount();
    if (result.ok) {
      router.replace("/?account=deleted");
      return;
    }
    setBusy(false);
    setError(result.message);
  }

  return (
    <div className="mt-12 pt-6 border-t" style={{ borderColor: BORDER_SOFT }}>
      <h2 className="text-[15px] font-medium" style={{ color: INK }}>
        Delete account
      </h2>
      <p className="mt-2 text-[13px] leading-[1.6]" style={{ color: SUB }}>
        This removes your account, your private drafts, your favorites and your votes. Design skills
        already published in the library stay there, without your name. This can&apos;t be undone.
      </p>
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-4 rounded-md border px-3 py-1.5 text-[12.5px]"
          style={{ borderColor: BORDER, color: DANGER, fontFamily: MONO }}
        >
          Delete my account…
        </button>
      ) : (
        <div className="mt-4">
          <label className="block text-[12.5px]" style={{ color: SUB }} htmlFor="delete-confirm">
            Type DELETE to confirm.
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              id="delete-confirm"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              className="rounded-md border px-2.5 py-1.5 text-[13px] bg-transparent"
              style={{ borderColor: BORDER, color: INK, fontFamily: MONO }}
            />
            <button
              type="button"
              onClick={confirmDelete}
              disabled={typed !== "DELETE" || busy}
              className="rounded-md border px-3 py-1.5 text-[12.5px] disabled:opacity-50"
              style={{ borderColor: DANGER, color: DANGER, fontFamily: MONO }}
            >
              {busy ? "Deleting…" : "Delete my account"}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setTyped("");
                setError(null);
              }}
              disabled={busy}
              className="px-2 py-1.5 text-[12.5px]"
              style={{ color: SUB, fontFamily: MONO }}
            >
              Cancel
            </button>
          </div>
          {error ? (
            <p role="alert" className="mt-2 text-[12.5px]" style={{ color: DANGER }}>
              {error}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default Account;
