"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, Compass, Heart, LayoutDashboard, LayoutList, LogOut, ShieldCheck, Upload, User as UserIcon } from "lucide-react";
import { BORDER, INK, MONO, MUTED, SUB, SURFACE, SURFACE_2 } from "@/lib/ui-data/tokens";
import { signOut, useAuth } from "@/lib/ui-data/mockAuth";

const ADMIN_LINKS = [
  { href: "/admin/users", label: "Admin dashboard", Icon: LayoutDashboard },
  { href: "/admin/bundles", label: "Manage bundles", Icon: LayoutList },
  { href: "/admin/queue", label: "Reviewer queue", Icon: ShieldCheck },
  { href: "/admin/discovery", label: "Discovery", Icon: Compass },
  { href: "/admin/bulk-upload", label: "Bulk upload", Icon: Upload },
] as const;

export function UserMenu() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const _router = useRouter();
  const navigate = (path: string) => _router.push(path);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!user) return null;

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex items-center gap-2 h-8 rounded-full border pl-1 pr-2.5 text-[12.5px]"
        style={{ borderColor: BORDER, background: SURFACE, color: INK }}
      >
        {user.avatarUrl ? (
          <img src={user.avatarUrl} alt="" className="h-6 w-6 rounded-full" />
        ) : (
          <span
            className="h-6 w-6 rounded-full inline-flex items-center justify-center text-[12px] font-medium"
            style={{ background: SURFACE_2, color: INK }}
          >
            {user.displayName.charAt(0).toUpperCase()}
          </span>
        )}
        <span className="hidden sm:inline max-w-[10ch] truncate">{user.displayName}</span>
        <ChevronDown className="h-3 w-3" style={{ color: MUTED }} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-60 rounded-lg border shadow-xl overflow-hidden z-50"
          style={{ background: SURFACE, borderColor: BORDER, color: INK }}
        >
          <div className="px-3 py-3 border-b" style={{ borderColor: BORDER }}>
            <div className="text-[12.5px] truncate" style={{ color: INK }}>
              {user.displayName}
            </div>
            <div className="text-[12px] truncate" style={{ color: MUTED }}>
              {user.email}
            </div>
          </div>
          <Link
            href="/account"
            onClick={() => setOpen(false)}
            role="menuitem"
            className="flex items-center gap-2.5 px-3 py-2.5 text-[12.5px] hover:bg-[var(--hover-row)]"
            style={{ color: INK }}
          >
            <UserIcon className="h-3.5 w-3.5" style={{ color: SUB }} />
            Account
          </Link>
          <Link
            href="/account/bundles"
            onClick={() => setOpen(false)}
            role="menuitem"
            className="flex items-center gap-2.5 px-3 py-2.5 text-[12.5px] hover:bg-[var(--hover-row)]"
            style={{ color: INK }}
          >
            <LayoutList className="h-3.5 w-3.5" style={{ color: SUB }} />
            Your DESIGN.md files
          </Link>
          <Link
            href="/account/favorites"
            onClick={() => setOpen(false)}
            role="menuitem"
            className="flex items-center gap-2.5 px-3 py-2.5 text-[12.5px] hover:bg-[var(--hover-row)]"
            style={{ color: INK }}
          >
            <Heart className="h-3.5 w-3.5" style={{ color: SUB }} />
            Your favorites
          </Link>
          {user.isEditor ? (
            <div className="border-t" style={{ borderColor: BORDER }}>
              <div
                className="px-3 pt-2.5 pb-1 text-[12px] font-medium"
                style={{ color: MUTED }}
              >
                Admin
              </div>
              {ADMIN_LINKS.map(({ href, label, Icon }) => (
                <Link
                  key={href}
                  href={href}
                  onClick={() => setOpen(false)}
                  role="menuitem"
                  className="flex items-center gap-2.5 px-3 py-2.5 text-[12.5px] hover:bg-[var(--hover-row)]"
                  style={{ color: INK }}
                >
                  <Icon className="h-3.5 w-3.5" style={{ color: SUB }} />
                  {label}
                </Link>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              signOut();
              navigate("/");
            }}
            className="w-full text-left flex items-center gap-2.5 px-3 py-2.5 text-[12.5px] hover:bg-[var(--hover-row)] border-t"
            style={{ color: INK, borderColor: BORDER }}
          >
            <LogOut className="h-3.5 w-3.5" style={{ color: SUB }} />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
