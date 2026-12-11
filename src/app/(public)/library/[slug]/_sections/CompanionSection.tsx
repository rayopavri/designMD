"use client";

import { SectionLabel } from "@/components/ui/Shell";
import { CodePanel } from "@/components/ui/CodePanel";
import {
  BORDER,
  BORDER_SOFT,
  INK,
  INK_ON_LIGHT,
  MONO,
  MUTED,
  SUB,
  SURFACE,
  SURFACE_2,
  VIOLET,
} from "@/lib/ui-data/tokens";
import { type Bundle } from "@/lib/ui-data/bundles";
import { PreviewPane } from "./PreviewPane";
import { COMPANION_GIVE_UP_MS } from "@/lib/generator/run-timing";
import { openAuthModal } from "@/lib/ui-data/mockAuth";
import { Lock } from "lucide-react";

export type CompanionTab = "preview" | "design.md" | "companion";

/**
 * The bundle reader: a live preview, the design.md spec, and the companion
 * prompt, behind a tab toggle. Preview leads as the default tab; design.md and
 * the companion prompt are the underlying source files.
 */
export function CompanionSection({
  bundle,
  tab,
  setTab,
  n,
  signedIn,
  onCopied,
}: {
  bundle: Bundle;
  tab: CompanionTab;
  setTab: (t: CompanionTab) => void;
  n: string;
  signedIn: boolean;
  /** A file was copied from a reader panel (usage tracking). */
  onCopied?: () => void;
}) {
  const gated = bundle.gated === true;
  // Only private drafts made from a URL can be re-run (owner-actions.ts).
  const canRerun = Boolean(bundle.url) && bundle.lifecycleStatus === "personal";
  return (
    <section className="border-b" style={{ borderColor: BORDER_SOFT }}>
      <div className="mx-auto max-w-6xl px-6 lg:px-8 py-16">
        <div className="grid grid-cols-12 gap-8">
          <div className="col-span-12 lg:col-span-3">
            <SectionLabel n={n} t="The design system" />
            <h2 className="mt-3 text-[28px] leading-[1.08] font-medium tracking-[-0.018em]">
              Two files,{" "}
              <span style={{ color: SUB }}>versioned together.</span>
            </h2>
            <p className="mt-5 text-[13.5px] leading-[1.6]" style={{ color: SUB }}>
              Read the spec, then read the prompt that teaches the model how to use it.
            </p>
          </div>
          <div className="col-span-12 lg:col-span-9">
            <div
              className="text-[10.5px] uppercase tracking-[0.22em] mb-2"
              style={{ fontFamily: MONO, color: MUTED }}
            >
              explore the bundle
            </div>
            <div
              className="inline-flex items-center gap-1 rounded-full border p-1 mb-6"
              style={{ borderColor: BORDER, background: SURFACE_2 }}
            >
              {(["preview", "design.md", "companion"] as CompanionTab[]).map((t) => {
                const isActive = tab === t;
                const label = t === "design.md" ? "design.md" : t === "companion" ? "companion prompt" : "preview";
                return (
                  <button
                    key={t}
                    onClick={() => setTab(t)}
                    className="h-8 rounded-full px-4 text-[12.5px] transition-colors"
                    style={{
                      background: isActive ? INK : "transparent",
                      color: isActive ? INK_ON_LIGHT : SUB,
                      fontFamily: t === "design.md" ? MONO : undefined,
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {gated ? (
              <p className="gated-content -mt-3 mb-5 text-[12px] inline-flex items-center gap-1.5" style={{ color: SUB }}>
                <Lock className="h-3 w-3" aria-hidden />
                The full design.md and companion prompt are free with an account.
                {!signedIn ? (
                  <button
                    onClick={() => promptSignIn("Sign in free to read the full DESIGN.md and companion prompt.")}
                    className="underline underline-offset-2"
                    style={{ color: VIOLET }}
                  >
                    Sign in
                  </button>
                ) : null}
              </p>
            ) : null}

            {tab === "preview" ? (
              <PreviewPane bundle={bundle} />
            ) : gated ? (
              <GatedFile bundle={bundle} kind={tab} signedIn={signedIn} />
            ) : tab === "design.md" ? (
              <CodePanel
                title={`${bundle.name.toLowerCase()} / design.md`}
                language="yaml"
                source={bundle.designMd}
                onCopied={onCopied}
                rightMeta={
                  <>
                    <span>{bundle.tokens.toLocaleString()} tokens</span>
                    <span className="inline-flex items-center gap-1.5" style={{ color: INK }}>
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: MUTED }} />
                      {bundle.coverage}% complete
                    </span>
                  </>
                }
              />
            ) : bundle.companionStatus === "pending" && companionLooksStuck(bundle.updatedAt) ? (
              <CompanionFailed stuck canRerun={canRerun} />
            ) : bundle.companionStatus === "pending" ? (
              <CompanionPending />
            ) : bundle.companionStatus === "failed" ? (
              <CompanionFailed canRerun={canRerun} />
            ) : (
              <CodePanel
                title={`${bundle.name.toLowerCase()} / companion.md`}
                language="md"
                source={bundle.companionPrompt}
                onCopied={onCopied}
                rightMeta={
                  <span className="inline-flex items-center gap-1.5" style={{ color: INK }}>
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: VIOLET }} />
                    for Claude and other AI tools
                  </span>
                }
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function CompanionPending() {
  return (
    <div
      className="rounded-lg border p-8 flex flex-col items-center justify-center gap-3 text-center"
      style={{ borderColor: BORDER, background: SURFACE }}
    >
      <span
        className="inline-block h-2 w-2 rounded-full animate-pulse"
        style={{ background: VIOLET }}
        aria-hidden
      />
      <div className="text-[13.5px]" style={{ color: INK }}>
        Writing the companion prompt…
      </div>
      <div className="text-[11px] max-w-sm" style={{ color: SUB, fontFamily: MONO }}>
        This usually takes under a minute, and this page checks for it on its own for a few minutes. If it
        hasn&apos;t appeared by then, reload the page. The design.md above is complete and usable now.
      </div>
    </div>
  );
}

// A companion still "pending" this long after the bundle last changed is not
// coming: the worker's whole budget is 3 minutes. Say so instead of spinning.
const COMPANION_STUCK_AFTER_MS = COMPANION_GIVE_UP_MS;

function companionLooksStuck(updatedAt: string | undefined): boolean {
  if (!updatedAt) return false;
  const t = new Date(updatedAt).getTime();
  return Number.isFinite(t) && Date.now() - t > COMPANION_STUCK_AFTER_MS;
}

function CompanionFailed({ stuck = false, canRerun }: { stuck?: boolean; canRerun: boolean }) {
  return (
    <div
      className="rounded-lg border p-8 flex flex-col items-center justify-center gap-3 text-center"
      style={{ borderColor: BORDER, background: SURFACE }}
    >
      <div className="text-[13.5px]" style={{ color: INK }}>
        Companion prompt unavailable
      </div>
      <div className="text-[11px] max-w-sm" style={{ color: SUB, fontFamily: MONO }}>
        {stuck ? "It didn't finish. " : "It couldn't be written. "}
        The design.md is complete and usable on its own.
        {canRerun
          ? " If this design skill is yours, re-run it from Your design skills to try again."
          : " You can still give the DESIGN.md to your AI tool directly."}
      </div>
    </div>
  );
}

function promptSignIn(intent: string) {
  openAuthModal(null, intent);
}

/**
 * What a signed-out visitor sees on the design.md and companion tabs: the
 * opening lines of the DESIGN.md fading out under a sign-in card. The server
 * never sent the rest (see `@/lib/bundles/gate`).
 */
function GatedFile({
  bundle,
  kind,
  signedIn,
}: {
  bundle: Bundle;
  kind: "design.md" | "companion";
  signedIn: boolean;
}) {
  const lines = bundle.designMdLineCount;
  const intent =
    kind === "design.md"
      ? "Sign in free to read the full DESIGN.md and companion prompt."
      : "Sign in free to read the companion prompt.";
  return (
    <div className="relative">
      {kind === "design.md" && bundle.designMd ? (
        <div aria-hidden className="pointer-events-none select-none">
          <CodePanel
            title={`${bundle.name.toLowerCase()} / design.md`}
            language="yaml"
            source={bundle.designMd}
            onCopyOverride={() => promptSignIn(intent)}
          />
        </div>
      ) : (
        <div className="h-64 rounded-xl border" style={{ borderColor: BORDER, background: SURFACE }} />
      )}
      <div
        className="absolute inset-x-0 bottom-0 h-[70%] rounded-b-xl flex items-end justify-center pb-8"
        style={{ background: `linear-gradient(to bottom, transparent, ${SURFACE} 55%)` }}
      >
        <div
          className="gated-content rounded-xl border px-6 py-5 text-center max-w-sm"
          style={{ borderColor: BORDER, background: SURFACE_2 }}
        >
          <div className="text-[14px] font-medium" style={{ color: INK }}>
            {signedIn ? "Loading the full files…" : "Free with an account"}
          </div>
          {!signedIn ? (
            <>
              <p className="mt-2 text-[12.5px] leading-[1.55]" style={{ color: SUB }}>
                {kind === "design.md"
                  ? `Sign in to read all ${lines ? `${lines} lines of ` : ""}this DESIGN.md, its companion prompt, and to copy or download them.`
                  : "Sign in to read the companion prompt that teaches your AI tool to use this spec."}
              </p>
              <button
                onClick={() => promptSignIn(intent)}
                className="mt-4 h-9 rounded-full px-5 text-[12.5px] font-medium"
                style={{ background: INK, color: INK_ON_LIGHT }}
              >
                Sign in free
              </button>
              <div className="mt-2 text-[10.5px]" style={{ color: MUTED, fontFamily: MONO }}>
                Google or a one-tap email link · no password
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
