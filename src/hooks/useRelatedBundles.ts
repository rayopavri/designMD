/**
 * useRelatedBundles — fetches related published bundles from
 * /api/bundles/[slug]/related and maps each row into the UI's BundleItem
 * shape with the shared list adapter, so cards match the library exactly.
 */
'use client';

import { useEffect, useState } from 'react';
import type { BundleItem } from '@/lib/ui-data/items';
import { apiToBundleItem, type ApiBundleListItem } from '@/lib/ui-data/bundleListAdapter';

// ─── Hook ───────────────────────────────────────────────────

interface UseRelatedBundlesResult {
  items: BundleItem[];
  loading: boolean;
  sourceIndustry: string | null;
  sourceCategoryName: string | null;
}

export function useRelatedBundles(slug: string | undefined): UseRelatedBundlesResult {
  const [items, setItems] = useState<BundleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [sourceCategoryName, setSourceCategoryName] = useState<string | null>(null);
  const [sourceIndustry, setSourceIndustry] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) {
      setItems([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const res = await fetch(`/api/bundles/${encodeURIComponent(slug!)}/related`, {
          credentials: 'include',
        });
        if (!res.ok) throw new Error(`API ${res.status}`);
        const json = (await res.json()) as {
          data: ApiBundleListItem[];
          sourceIndustry?: string | null;
          sourceCategoryName: string | null;
        };
        if (cancelled) return;
        setItems(json.data.map(apiToBundleItem));
        setSourceCategoryName(json.sourceCategoryName ?? null);
        setSourceIndustry(json.sourceIndustry ?? null);
      } catch {
        if (!cancelled) setItems([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  return { items, loading, sourceIndustry, sourceCategoryName };
}
