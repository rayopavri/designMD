/**
 * useBundleDetail — fetches a single published bundle from
 * /api/bundles/[slug] and maps it into the UI's BundleItem shape so the
 * existing library detail components keep working unchanged.
 *
 * The row → UI conversion lives in `@/lib/ui-data/bundleDetailAdapter` (a
 * server-safe module) so the detail Server Component can pre-convert the
 * bundle and pass it here as `initialItem`. When seeded, the hook renders the
 * seed immediately (no loading spinner) and skips the initial fetch. The seed
 * is the signed-out (gated) version; once the viewer is known to be signed in
 * the hook fetches the full spec from the session-aware API. The polling leg still runs to upgrade a freshly-generated bundle
 * whose companion prompt / screenshot land after first paint.
 */
'use client';

import { useEffect, useRef, useState } from 'react';
import { COMPANION_GIVE_UP_MS } from '@/lib/generator/run-timing';
import { type BundleItem } from '@/lib/ui-data/items';
import {
  type ApiBundleDetail,
  detailToBundleItem,
  isWithinLastMinutes,
} from '@/lib/ui-data/bundleDetailAdapter';

/** Fired after drafts made before sign-in are claimed, so open pages refresh. */
export const BUNDLES_CLAIMED_EVENT = 'bundles-claimed';

// ─── Hook ───────────────────────────────────────────────────

interface UseBundleDetailResult {
  item: BundleItem | null;
  loading: boolean;
  notFound: boolean;
  error: Error | null;
}

export function useBundleDetail(
  slug: string | undefined,
  initialItem?: BundleItem | null,
  /** Who is looking: a uid, "anon", or undefined while sign-in is still loading. */
  viewer?: string,
): UseBundleDetailResult {
  const [item, setItem] = useState<BundleItem | null>(initialItem ?? null);
  const [loading, setLoading] = useState(!initialItem);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  // Slug we were SSR-seeded with. The initial fetch is skipped for this slug
  // (the server already gave us correct, rendered data), but a client-side
  // navigation to a *different* slug still fetches normally.
  const seededSlugRef = useRef<string | null>(initialItem ? (slug ?? null) : null);

  // Owner-only details (draft buttons, claim state) depend on who is looking.
  // Reload when the person signs in or out, or claims their drafts, without a
  // full page refresh. The first settled viewer is the one the page loaded for.
  const [reloadTick, setReloadTick] = useState(0);
  const loadedSlugRef = useRef<string | undefined>(undefined);
  const settledViewerRef = useRef<string | undefined>(undefined);
  // The SSR seed is always the signed-out (gated) version, because the server
  // page is cached and shared. A viewer who turns out to be signed in must
  // fetch the full spec straight away, not only after a later sign-in.
  const gatedRef = useRef(initialItem?.type === 'bundle' && initialItem.bundle.gated === true);
  useEffect(() => {
    gatedRef.current = item?.type === 'bundle' && item.bundle.gated === true;
  }, [item]);
  useEffect(() => {
    if (viewer === undefined) return;
    const firstSettle = settledViewerRef.current === undefined;
    if (!firstSettle && settledViewerRef.current !== viewer) {
      setReloadTick((t) => t + 1);
    } else if (firstSettle && viewer !== 'anon' && gatedRef.current) {
      setReloadTick((t) => t + 1);
    }
    settledViewerRef.current = viewer;
  }, [viewer]);
  useEffect(() => {
    const reload = () => setReloadTick((t) => t + 1);
    window.addEventListener(BUNDLES_CLAIMED_EVENT, reload);
    return () => window.removeEventListener(BUNDLES_CLAIMED_EVENT, reload);
  }, []);

  useEffect(() => {
    if (!slug) {
      setLoading(false);
      setNotFound(true);
      return;
    }
    if (seededSlugRef.current === slug) {
      loadedSlugRef.current = slug;
      // Consume the seed once so a later refetch (e.g. same-slug remount) still
      // works, but we don't flash a spinner over already-rendered SSR content.
      seededSlugRef.current = null;
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function load(quiet: boolean) {
      if (!quiet) {
        setLoading(true);
        setNotFound(false);
        setError(null);
      }
      try {
        const res = await fetch(`/api/bundles/${encodeURIComponent(slug!)}`, {
          credentials: 'include',
        });
        if (res.status === 404) {
          if (!cancelled) {
            setNotFound(true);
            setItem(null);
          }
          return;
        }
        if (!res.ok) throw new Error(`API ${res.status}`);
        const json = (await res.json()) as { data: ApiBundleDetail };
        if (cancelled) return;
        setItem(detailToBundleItem(json.data));
      } catch (err) {
        if (cancelled) return;
        // A background refresh that fails keeps the page already on screen.
        if (quiet) {
          console.warn('[bundle-detail] background refresh failed:', err);
          return;
        }
        setError(err instanceof Error ? err : new Error('Failed to load bundle'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    // A reload of the same page keeps what's on screen instead of a spinner.
    void load(loadedSlugRef.current === slug);
    loadedSlugRef.current = slug;
    return () => {
      cancelled = true;
    };
  }, [slug, reloadTick]);

  // Two pieces of a freshly-generated bundle land asynchronously *after* the
  // row (and its slug) already exist, so a visitor can arrive mid-flight:
  //   1. the companion prompt — written by the Sonnet worker (Phase 3);
  //   2. the durable hero screenshot — captured by the capture-screenshot
  //      task that runs in parallel with Phases 2/3.
  // Poll the detail endpoint every 3s while either is still outstanding so the
  // page upgrades in place. Without the screenshot leg, a visitor who landed
  // before the capture task stored `previewImageUrl` was stuck with the
  // PreviewPane fallback forever (nothing refetched once the companion was
  // ready). That most visibly bit anonymous users viewing a bundle right after
  // generating it — signed-in owners tend to revisit later, once the capture
  // has landed — which looked like "screenshots only work for some people".
  //
  // Attempts are tracked in a ref (reset only when the slug changes) so the
  // cap survives the item-reference churn each poll causes, guaranteeing we
  // stop even when a screenshot never arrives (capture failed, or the source
  // genuinely produced none).
  const pollAttemptsRef = useRef(0);
  // Bumped after a failed poll so the effect schedules another attempt (it
  // otherwise only re-runs when `item` changes, so one error stopped polling).
  const [retryTick, setRetryTick] = useState(0);
  useEffect(() => {
    pollAttemptsRef.current = 0;
  }, [slug]);

  useEffect(() => {
    if (!slug || item?.type !== 'bundle') return;
    const b = item.bundle;

    // Stop waiting once the companion is past the point where the page says
    // it isn't coming (same rule as CompanionSection), so old pages with a
    // lost companion don't poll on every visit.
    const companionPending =
      b.companionStatus === 'pending' && isWithinLastMinutes(b.updatedAt, COMPANION_GIVE_UP_MS / 60_000);
    // A screenshot can still be in flight only for URL-sourced bundles
    // (uploads never produce one — `url` is empty) updated recently enough for
    // the capture task to plausibly still be running. The attempt cap is the
    // hard backstop against polling forever when capture failed.
    const screenshotPending =
      !b.previewImageUrl && !!b.url && isWithinLastMinutes(b.updatedAt, 10);

    if (!companionPending && !screenshotPending) return;
    // A companion can legitimately arrive late: a lost one is re-sent by the
    // supervisor after the run lease (~7 min). So while it may still come,
    // keep checking until the give-up time: every 3s at first, then every
    // 15s. The last check after that time re-renders the page, which then
    // shows the "isn't coming" message. Screenshot-only waits keep the
    // attempt cap (~4 min at 3s) as their backstop.
    const MAX_SCREENSHOT_POLLS = 80;
    if (!companionPending && pollAttemptsRef.current >= MAX_SCREENSHOT_POLLS) return;
    const sinceUpdate = b.updatedAt ? Date.now() - new Date(b.updatedAt).getTime() : 0;
    const delay = companionPending && sinceUpdate > 4 * 60_000 ? 15_000 : 3000;

    let cancelled = false;
    const timeout = window.setTimeout(async () => {
      pollAttemptsRef.current += 1;
      try {
        const res = await fetch(`/api/bundles/${encodeURIComponent(slug)}`, {
          credentials: 'include',
        });
        if (!res.ok) {
          if (!cancelled) setRetryTick((t) => t + 1);
          return;
        }
        const json = (await res.json()) as { data: ApiBundleDetail };
        if (cancelled) return;
        setItem(detailToBundleItem(json.data));
      } catch {
        if (!cancelled) setRetryTick((t) => t + 1);
      }
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [slug, item, retryTick]);

  return { item, loading, notFound, error };
}
