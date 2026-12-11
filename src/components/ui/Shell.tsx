"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Loader2, X } from "lucide-react";
import { clearActiveGenJob, useActiveGenJob } from "@/hooks/useActiveGenJob";
import { BG_SOFT_HEADER } from "@/lib/ui-data/constants";
import {
  BG,
  BORDER,
  INK,
  INK_ON_LIGHT,
  LIME,
  MONO,
  MUTED,
  PEACH,
  SANS,
  SUB,
  SURFACE,
  VIOLET,
} from "@/lib/ui-data/tokens";
import { openAuthModal, useAuth, useAuthStorageSync } from "@/lib/ui-data/mockAuth";
import { TOOL_LANDINGS } from "@/lib/ui-data/landing";
import { AdminNav } from "./AdminNav";
import { AuthModal } from "./AuthModal";
import { UserMenu } from "./UserMenu";
import { ClaimBundlesBanner } from "./ClaimBundlesBanner";
import { HeaderSearch, MobileSearchTrigger, MobileSearchSheet, type HeaderSearchHandle } from "./HeaderSearch";

type NavItem = { label: string; href: string; matches: (path: string) => boolean };

function basePath(p: string): string {
  return p.split("?")[0].split("#")[0];
}

const NAV: NavItem[] = [
  { label: "Design Skills", href: "/library", matches: (p) => basePath(p).startsWith("/library") },
  { label: "Generate", href: "/generate", matches: (p) => basePath(p).startsWith("/generate") },
];

const STEP_LABELS: Record<string, string> = {
  "queued": "starting",
  "scraping": "reading the page",
  "parsing-computed": "reading styles",
  "extracting": "finding the design",
  "resolving-orphans": "finding the design",
  "persisting": "saving",
  "writing-design-md": "writing DESIGN.md",
  "linting": "checking",
  "scoring": "checking",
  "processing-image": "reading the image",
};

function GenPill() {
  const location = usePathname();
  // /generate watches its own run, so the pill doesn't check it there too.
  const job = useActiveGenJob(location.startsWith("/generate"));
  if (!job) return null;
  // /generate shows its own progress for a run it is still watching.
  if (!job.finished && location.startsWith("/generate")) return null;

  const dismiss = (
    <button
      type="button"
      onClick={() => clearActiveGenJob(job.jobId)}
      aria-label="Dismiss"
      title="Dismiss"
      className="-mr-1 ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full"
      style={{ color: MUTED }}
    >
      <X className="h-3 w-3" aria-hidden="true" />
    </button>
  );

  if (job.status === "completed") {
    return (
      <span
        className="flex h-7 items-center gap-1.5 rounded-full border px-3 text-[11px] font-medium"
        style={{ borderColor: LIME, color: LIME, background: SURFACE }}
      >
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: LIME }} />
        <Link href={job.resultBundleSlug ? `/library/${job.resultBundleSlug}` : "/library"}>
          Done<span className="hidden sm:inline"> · View design skill</span>
        </Link>
        {dismiss}
      </span>
    );
  }

  if (job.status === "failed") {
    return (
      <span
        className="flex h-7 items-center gap-1.5 rounded-full border px-3 text-[11px]"
        style={{ borderColor: PEACH, color: PEACH, background: SURFACE }}
      >
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: PEACH }} />
        <Link href={`/generate?show=${encodeURIComponent(job.jobId)}`}>
          {job.currentStep && job.currentStep.startsWith("Taking longer") ? (
            <>Slow<span className="hidden sm:inline"> · may still finish</span></>
          ) : (
            <>Stopped<span className="hidden sm:inline"> · see why</span></>
          )}
        </Link>
        {dismiss}
      </span>
    );
  }

  const stepLabel = job.currentStep ? (STEP_LABELS[job.currentStep] ?? job.currentStep) : "starting";

  return (
    <Link
      href="/generate"
      className="flex h-7 items-center gap-1.5 rounded-full border px-3 text-[11px]"
      style={{ borderColor: BORDER, color: SUB, background: SURFACE }}
      title="Generation in progress — click to view"
    >
      <Loader2 className="h-3 w-3 animate-spin" style={{ color: VIOLET }} aria-hidden="true" />
      <span style={{ color: INK }}>Generating</span>
      <span className="hidden sm:inline">·</span>
      <span className="hidden sm:inline">{stepLabel}</span>
    </Link>
  );
}

export function Header() {
  const location = usePathname();
  const { user } = useAuth();
  const headerSearchRef = useRef<HeaderSearchHandle>(null);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        if (window.matchMedia('(min-width: 1024px)').matches) {
          headerSearchRef.current?.focus();
        } else {
          setMobileSearchOpen(true);
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <header
      className="sticky top-0 z-50 w-full border-b backdrop-blur-md"
      style={{ background: BG_SOFT_HEADER, borderColor: BORDER }}
    >
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6 lg:px-8">
        <div className="flex items-center gap-9">
          <Link href="/" className="flex items-center gap-2.5" aria-label="UIUXskills">
            <Image
              src="/logo-header.png"
              alt="UIUXskills"
              height={38}
              width={57}
              priority
              style={{ height: '38px', width: 'auto', filter: 'invert(1)' }}
            />
            <span className="text-[15px] font-medium tracking-tight" style={{ color: INK }}>UIUXskills</span>
          </Link>
          <nav className="hidden md:flex items-center gap-7 text-[12.5px]" style={{ fontFamily: SANS, color: SUB }}>
            {NAV.map((n) => {
              const isActive = n.matches(location);
              return (
                <Link
                  key={n.label}
                  href={n.href}
                  className="relative inline-flex items-center gap-1.5"
                  style={{ color: isActive ? INK : SUB }}
                  aria-current={isActive ? "page" : undefined}
                >
                  {isActive ? <span className="h-1 w-1 rounded-full" style={{ background: VIOLET }} /> : null}
                  {n.label}
                </Link>
              );
            })}
          </nav>
        </div>
        <div className="flex items-center gap-3" style={{ fontFamily: SANS }}>
          <GenPill />
          <HeaderSearch controlRef={headerSearchRef} />
          <MobileSearchTrigger onOpen={() => setMobileSearchOpen(true)} />
          {user ? (
            <>
              <Link
                href="/generate"
                className="text-[12.5px] hidden sm:inline"
                style={{ color: SUB }}
                title="Submit a URL — we'll generate a draft and route it to the curation desk"
              >
                Submit a URL
              </Link>
              <UserMenu />
            </>
          ) : (
            <>
              <Link
                href="/library"
                className="text-[12.5px] portrait:max-[440px]:hidden md:hidden"
                style={{ color: SUB }}
              >
                Design Skills
              </Link>
              <Link
                href="/generate"
                className="text-[12.5px] portrait:max-[440px]:hidden md:hidden"
                style={{ color: SUB }}
              >
                Generate
              </Link>
              <button
                type="button"
                onClick={() => openAuthModal(null)}
                title="Sign in to track URLs you've generated and save favorites"
                className="h-8 rounded-full px-4 text-[12.5px] font-medium inline-flex items-center gap-1.5"
                style={{ background: INK, color: INK_ON_LIGHT }}
              >
                Sign in
              </button>
            </>
          )}
        </div>
      </div>
      <MobileSearchSheet open={mobileSearchOpen} onClose={() => setMobileSearchOpen(false)} />
    </header>
  );
}

export function Footer() {
  return (
    <footer className="border-t" style={{ borderColor: BORDER, background: BG }}>
      <div
        className="mx-auto max-w-6xl px-6 lg:px-8 py-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 text-[12px]"
        style={{ color: MUTED, fontFamily: MONO }}
      >
        <div className="flex items-center gap-4 flex-wrap">
          <Image
            src="/logo-header.png"
            alt="UIUXskills"
            height={25}
            width={38}
            style={{ height: '25px', width: 'auto', filter: 'invert(1)', opacity: 0.75 }}
          />
          <span>v0.42 · 2026 · uiuxskills.com</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: LIME }} />
            <span style={{ color: SUB }}>all systems operational</span>
          </span>
        </div>
        <div className="flex items-center gap-5 flex-wrap">
          <Link href="/library">design skills</Link>
          <Link href="/generate">generate</Link>
          {TOOL_LANDINGS.map((t) => (
            <Link key={t.slug} href={`/for/${t.slug}`}>
              for {t.name.toLowerCase()}
            </Link>
          ))}
          <Link href="/legal/terms">terms</Link>
          <Link href="/legal/privacy">privacy</Link>
          <Link href="/legal/attribution">attribution</Link>
        </div>
      </div>
    </footer>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  useAuthStorageSync();
  return (
    <div className="min-h-screen flex flex-col" style={{ background: BG, color: INK, fontFamily: SANS }}>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-[200] focus:m-3 focus:rounded-md focus:px-4 focus:py-2 focus:text-sm focus:font-medium"
        style={{ background: INK, color: INK_ON_LIGHT }}
      >
        Skip to content
      </a>
      <Header />
      <AdminNav />
      <ClaimBundlesBanner />
      <main id="main-content" className="flex-1">{children}</main>
      <Footer />
      <AuthModal />
    </div>
  );
}

export function SectionLabel({ t }: { n?: string; t: string }) {
  return (
    <div
      className="inline-flex items-center gap-2.5 text-[10.5px] uppercase tracking-[0.22em]"
      style={{ fontFamily: MONO, color: MUTED }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: VIOLET }} />
      <span style={{ color: SUB }}>{t}</span>
    </div>
  );
}
