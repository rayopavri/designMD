"use client";

import { useMemo } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import type { Item } from "./items";
import { INDUSTRY_LABELS, usableIndustry } from "./industries";
import type { Industry } from "@/lib/ai/business-profile";

/** "" means every industry. */
export type IndustryFilter = Industry | "";

export type IndustryOption = { value: IndustryFilter; label: string; count: number };

/**
 * Filter options: "All", then each industry that has at least one item, most
 * common first. Built from the items so the list never offers an empty filter.
 */
export function industryOptions(items: Item[]): IndustryOption[] {
  const counts = new Map<Industry, number>();
  for (const it of items) {
    const ind = usableIndustry(it.industry);
    if (ind) counts.set(ind, (counts.get(ind) ?? 0) + 1);
  }
  const options = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || INDUSTRY_LABELS[a[0]].localeCompare(INDUSTRY_LABELS[b[0]]))
    .map(([value, count]) => ({ value, label: INDUSTRY_LABELS[value], count }));
  return [{ value: "", label: "All", count: items.length }, ...options];
}

export function matchesIndustry(it: Item, industry: IndustryFilter): boolean {
  return industry === "" || it.industry === industry;
}

export type LibraryFilters = { industry: IndustryFilter };

export function useLibraryFilters(): {
  filters: LibraryFilters;
  setIndustry: (i: IndustryFilter) => void;
  reset: () => void;
  activeCount: number;
} {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();

  const params = useMemo(() => new URLSearchParams(search), [search]);

  const filters: LibraryFilters = {
    industry: usableIndustry(params.get("industry")) ?? "",
  };

  const replace = (next: URLSearchParams) => {
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const setIndustry = (i: IndustryFilter) => {
    const next = new URLSearchParams(search);
    // The old nine categories were replaced by industries; drop stale links' param.
    next.delete("category");
    if (i === "") next.delete("industry");
    else next.set("industry", i);
    replace(next);
  };

  const reset = () => {
    const next = new URLSearchParams(search);
    next.delete("category");
    next.delete("industry");
    next.delete("q");
    replace(next);
  };

  const activeCount = filters.industry !== "" ? 1 : 0;

  return { filters, setIndustry, reset, activeCount };
}
