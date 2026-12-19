/**
 * bundleListAdapter — converts an API/DB bundle *list* row into the UI's
 * BundleItem shape.
 *
 * Extracted from the (client-only) useBundleItems hook so it can be shared
 * with Server Components: the home and library pages now convert bundles on
 * the server and pass them to the client hooks as `initialItems`, which lets
 * the first HTML payload contain the full list of bundle links (crawlable by
 * Google + AI crawlers that don't execute JavaScript).
 *
 * This module intentionally has NO 'use client' directive: importing a value
 * (function/type) from a 'use client' module into a Server Component turns it
 * into a client-reference proxy that cannot be called on the server, so the
 * converter has to live in a neutral module.
 */
import { NO_LICENSE_LABEL } from '@/lib/ui-data/license';
import {
  type BundleItem,
  type DiscoveryMethod,
  type Tool,
  TYPE_META,
} from '@/lib/ui-data/items';
import type { Bundle as UiBundle, SectionCoverage } from '@/lib/ui-data/bundles';
import { industryLabel, usableIndustry } from '@/lib/ui-data/industries';

export interface ApiBundleListItem {
  id: string;
  slug: string;
  title: string;
  description: string;
  type: string;
  coverageScore: number | null;
  primaryCategorySlug: string | null;
  primaryCategoryName: string | null;
  designStyle: string[];
  compatibleTools: string[];
  paletteColors: string[];
  brandLogoUrl: string | null;
  brandInitial: string | null;
  brandColor: string | null;
  voteCount: number;
  positiveVoteRate: string;
  isFeatured: boolean;
  isCurated: boolean;
  sourceDomain: string | null;
  authorName: string | null;
  license: string | null;
  publishedAt: string | null;
  updatedAt: string;
  /** Business profile; only the industry is read here. */
  businessProfile?: { industry?: string | null } | null;
}

/** DB row shape (dates are Date objects); server-side callers pass this in. */
export interface DbBundleListItem extends Omit<ApiBundleListItem, 'publishedAt' | 'updatedAt'> {
  publishedAt: Date | null;
  updatedAt: Date;
}

/**
 * Serialise a DB list row into the JSON shape the client hook consumes, so
 * server- and client-produced BundleItems are byte-identical (no hydration
 * mismatch). Mirrors what `NextResponse.json()` does for the /api/bundles route.
 */
export function serializeListItem(row: DbBundleListItem): ApiBundleListItem {
  return {
    ...row,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ─── Reverse mappers (DB → UI) ──────────────────────────────

type UiFeel = UiBundle['feel'];
type UiCategory = UiBundle['category'];
type ItemCategory = BundleItem['category'];

function feelFromDesignStyle(styles: string[]): UiFeel {
  const s = styles[0];
  switch (s) {
    case 'dark-mode':
      return 'Dark';
    case 'minimal':
      return 'Editorial';
    case 'bold':
      return 'Bold';
    case 'playful':
      return 'Playful';
    case 'enterprise':
    case 'accessible':
      return 'Corporate';
    default:
      return 'Editorial';
  }
}

function uiCategoryFromSlug(slug: string | null, bundleSlug: string): UiCategory {
  // Per-bundle overrides matching the legacy hardcoded taxonomy.
  const override: Record<string, UiCategory> = {
    linear: 'Devtools',
    stripe: 'Finance',
    notion: 'Editorial',
    carbon: 'Enterprise',
    arc: 'Consumer',
    vercel: 'Devtools',
    ramp: 'Finance',
    atlassian: 'Enterprise',
  };
  if (override[bundleSlug]) return override[bundleSlug];
  switch (slug) {
    case 'marketing-sites':
      return 'Marketing';
    case 'mobile-apps':
      return 'Consumer';
    default:
      return 'Devtools';
  }
}

function toolsFromCompatible(tools: string[]): UiBundle['worksWith'] {
  const out: UiBundle['worksWith'] = [];
  for (const t of tools) {
    if (t === 'claude') out.push('Claude');
    else if (t === 'cursor') out.push('Cursor');
    else if (t === 'lovable') out.push('Lovable');
    else if (t === 'figma-make') out.push('Figma Make');
  }
  return out;
}

function itemToolsFromCompatible(tools: string[]): Tool[] {
  const out: Tool[] = [];
  for (const t of tools) {
    if (t === 'claude') out.push('Claude');
    else if (t === 'cursor') out.push('Cursor');
    else if (t === 'lovable') out.push('Lovable');
    else if (t === 'figma-make') out.push('Figma Make');
  }
  return out;
}

function relativeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  const diffMs = Date.now() - then;
  const h = Math.floor(diffMs / (60 * 60 * 1000));
  if (h < 1) return 'just now';
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  const w = Math.floor(d / 7);
  if (w < 5) return `${w}w ago`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}mo ago`;
  const y = Math.floor(d / 365);
  return `${y}y ago`;
}

// Pre-migration the home grid hardcoded a per-bundle-slug category override
// because the DB seed didn't match the UI taxonomy. After the category
// migration, the DB now stores the canonical 9-domain taxonomy directly,
// so we read `primaryCategoryName` from the API response and trust it.
function itemCategoryFor(apiCategoryName: string | null, industry: string | null): ItemCategory {
  // The business-profile industry is read from the site's own copy, so it is
  // right more often than the old hand-set category; fall back to that.
  const usable = usableIndustry(industry);
  if (usable) return industryLabel(usable);
  return apiCategoryName ?? 'Productivity & SaaS';
}

/**
 * Card tagline: the description's first sentence, whole. Cards clamp it to
 * two lines with CSS, so it is never cut mid-word.
 */
export function taglineFrom(description: string, title: string): string {
  const first = description.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? description;
  return first.trim() || title;
}

export function apiToBundleItem(row: ApiBundleListItem): BundleItem {
  const coverage = row.coverageScore ?? 0;
  const voteRate = parseFloat(row.positiveVoteRate);
  const palette = row.paletteColors.length > 0 ? row.paletteColors : ['#5E6AD2'];
  const worksWith = toolsFromCompatible(row.compatibleTools);
  const itemTools = itemToolsFromCompatible(row.compatibleTools);
  const sectionCoverage: SectionCoverage = {
    colors: 0,
    typography: 0,
    spacing: 0,
    elevation: 0,
    shapes: 0,
    components: 0,
    dosDonts: 0,
  };

  const tagSet = new Set<string>();
  if (row.primaryCategoryName) tagSet.add(row.primaryCategoryName);
  for (const s of row.designStyle) tagSet.add(s);
  const tags = Array.from(tagSet);

  const uiBundle: UiBundle = {
    id: row.slug,
    num: '—',
    name: row.title,
    tagline: taglineFrom(row.description, row.title),
    description: row.description,
    category: uiCategoryFromSlug(row.primaryCategorySlug, row.slug),
    feel: feelFromDesignStyle(row.designStyle),
    palette,
    brandLogoUrl: row.brandLogoUrl ?? undefined,
    coverage,
    sectionCoverage,
    tokens: 0,
    components: 0,
    voteRate: isNaN(voteRate) ? 0 : voteRate,
    voteCount: row.voteCount,
    forks: 0,
    updatedAgo: relativeAgo(row.updatedAt),
    url: row.sourceDomain ?? '',
    license: row.license ?? NO_LICENSE_LABEL,
    maintainer: row.authorName ?? '',
    version: '1.0.0',
    worksWith,
    tags,
    designMd: '',
    companionPrompt: '',
    scores: [],
  };

  return {
    id: row.slug,
    type: 'bundle',
    num: '—',
    name: row.title,
    tagline: uiBundle.tagline,
    description: row.description,
    tags,
    tools: itemTools,
    relatedIds: [],
    updatedAgo: uiBundle.updatedAgo,
    accent: TYPE_META.bundle.accent,
    icon: TYPE_META.bundle.icon,
    category: itemCategoryFor(row.primaryCategoryName, row.businessProfile?.industry ?? null),
    industry: usableIndustry(row.businessProfile?.industry) ?? undefined,
    publishedAt: row.publishedAt ?? row.updatedAt,
    attribution: {
      sourceUrl: `https://${row.sourceDomain ?? ''}`,
      author: row.authorName ?? '',
      license: row.license ?? NO_LICENSE_LABEL,
      discoveryMethod: (row.isCurated ? 'Editorial' : 'Auto-discovered') as DiscoveryMethod,
      discoveredAt: uiBundle.updatedAgo,
      verifiedAt: uiBundle.updatedAgo,
    },
    bundle: uiBundle,
  };
}
