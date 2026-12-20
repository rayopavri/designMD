import type { Metadata } from 'next';
import { industryLabel, usableIndustry } from '@/lib/ui-data/industries';
import { humanizeSlug } from '@/lib/ai/business-profile';
import { notFound } from 'next/navigation';
import { getVisibleBundleBySlug } from '@/lib/db/queries/bundles';
import { redactBundleForViewer } from '@/lib/bundles/gate';
import type { BundleDetail } from '@/lib/db/queries/bundles';
import { serializeJsonForHtml } from '@/lib/security/safe-json';
import { detailToBundleItem, serializeDetail } from '@/lib/ui-data/bundleDetailAdapter';
import BundleDetailClient from './BundleDetailClient';

// ISR: cache the server-rendered spec, refresh periodically. A freshly
// generated bundle's companion/screenshot still upgrade client-side via polling.
export const revalidate = 300;

function buildKeywords(
  bundle: Pick<BundleDetail, 'primaryCategoryName' | 'compatibleTools' | 'businessProfile'>,
): string {
  const biz = bundle.businessProfile;
  return [
    bundle.primaryCategoryName,
    ...(biz ? [humanizeSlug(biz.industry), humanizeSlug(biz.type), ...biz.keywords.slice(0, 6)] : []),
    ...bundle.compatibleTools,
    'design system',
    'DESIGN.md',
  ]
    .filter((k) => k && k !== 'other')
    .join(', ');
}

interface Props {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const bundle = await getVisibleBundleBySlug(slug);
  if (!bundle) return { title: 'DESIGN.md not found' };

  const coverage = bundle.coverageScore != null ? `Quality ${bundle.coverageScore}/100.` : null;
  const topTools = bundle.compatibleTools.slice(0, 3).join(', ');
  const industry = usableIndustry(bundle.businessProfile?.industry);
  const groupName = industry ? industryLabel(industry) : bundle.primaryCategoryName;
  const category = groupName ? ` · ${groupName}` : '';

  const title = `${bundle.title} Design System`;
  const description = [
    `A DESIGN.md based on ${bundle.sourceDomain ?? bundle.title}${category}.`,
    coverage,
    topTools ? `Works with ${topTools}.` : null,
    'Give it to Claude, Cursor or Codex before you ask for UI.',
  ]
    .filter(Boolean)
    .join(' ');

  const paletteParam = bundle.paletteColors
    .slice(0, 6)
    .map(c => c.replace('#', ''))
    .join(',');
  const brandHexParam = (bundle.brandColor ?? '8B7BFF').replace('#', '');
  const initialParam = bundle.brandInitial ?? bundle.title.charAt(0).toUpperCase();
  const categoryParam = groupName ?? '';
  const ogImageUrl =
    `https://uiuxskills.com/api/og` +
    `?t=${encodeURIComponent(bundle.title)}` +
    `&c=${paletteParam}` +
    `&i=${encodeURIComponent(initialParam)}` +
    `&b=${brandHexParam}` +
    `&cat=${encodeURIComponent(categoryParam)}`;

  return {
    title,
    description,
    keywords: buildKeywords(bundle),
    openGraph: {
      title,
      description,
      url: `https://uiuxskills.com/library/${slug}`,
      images: [{ url: ogImageUrl, width: 1200, height: 630 }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogImageUrl],
    },
    alternates: {
      canonical: `https://uiuxskills.com/library/${slug}`,
      // Point AI crawlers / agents at the clean-markdown representation of this
      // spec (see /library/[slug]/raw). llms.txt links to the same endpoints.
      types: {
        'text/markdown': `https://uiuxskills.com/library/${slug}/raw`,
      },
    },
    // Drafts / non-published bundles are reachable (owners preview them) and now
    // server-rendered, so explicitly keep them out of the index. Only published
    // bundles should be crawled and ranked.
    robots: bundle.status === 'published' ? undefined : { index: false, follow: true },
  };
}

export default async function Page({ params }: Props) {
  const { slug } = await params;
  const bundle = await getVisibleBundleBySlug(slug);
  // Real 404 for unknown/archived slugs instead of a 200 soft-404: the server
  // component previously rendered the client shell regardless, so bad URLs
  // returned 200 and could be indexed. `notFound()` renders not-found.tsx with
  // a proper 404 status.
  if (!bundle) notFound();

  // Pre-convert the bundle to the UI shape on the server and hand it to the
  // client component so metadata, palette, coverage and the DESIGN.md teaser
  // are in the first HTML payload. This page is ISR-cached and identical for
  // every visitor, so it ALWAYS gets the signed-out (gated) version: the full
  // spec and companion prompt are fetched client-side from the session-aware
  // /api/bundles/[slug] once the viewer is known to be signed in.
  const initialItem = detailToBundleItem(serializeDetail(redactBundleForViewer(bundle, false)));

  // Genuine user-vote ratings → star rich-results in Google. positiveVoteRate
  // is a 0–100 percentage; map it onto a 0–5 scale. Only emit when there are
  // real votes so we never claim an unrated bundle has a rating.
  const rate = Number(bundle.positiveVoteRate);
  const aggregateRating =
    bundle.voteCount > 0 && !Number.isNaN(rate)
      ? {
          '@type': 'AggregateRating',
          ratingValue: Math.round((rate / 20) * 10) / 10,
          bestRating: 5,
          worstRating: 0,
          ratingCount: bundle.voteCount,
        }
      : undefined;

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          {
            '@type': 'ListItem',
            position: 1,
            name: 'Library',
            item: 'https://uiuxskills.com/library',
          },
          {
            '@type': 'ListItem',
            position: 2,
            name: bundle.title,
            item: `https://uiuxskills.com/library/${slug}`,
          },
        ],
      },
      {
        '@type': 'CreativeWork',
        '@id': `https://uiuxskills.com/library/${slug}`,
        name: `${bundle.title} Design System`,
        description: `A DESIGN.md based on ${bundle.sourceDomain ?? bundle.title}: colours, type, spacing and components for Claude, Cursor and Codex. Not an official ${bundle.title} file.`,
        url: `https://uiuxskills.com/library/${slug}`,
        encodingFormat: 'text/markdown',
        // The full spec needs a free account; tell Google which part of the
        // page is gated so the teaser-only HTML isn't read as cloaking.
        isAccessibleForFree: false,
        hasPart: {
          '@type': 'WebPageElement',
          isAccessibleForFree: false,
          cssSelector: '.gated-content',
        },
        keywords: buildKeywords(bundle),
        // What the source business does, so search engines and agents can
        // match the design to a kind of business.
        about: bundle.businessProfile?.niche
          ? { '@type': 'Thing', name: bundle.businessProfile.niche }
          : undefined,
        datePublished: bundle.publishedAt?.toISOString(),
        dateModified: bundle.updatedAt.toISOString(),
        sameAs: bundle.sourceUrl ?? undefined,
        aggregateRating,
        creator: {
          '@type': 'Organization',
          name: 'UIUXskills',
          url: 'https://uiuxskills.com',
        },
        isPartOf: {
          '@type': 'CollectionPage',
          '@id': 'https://uiuxskills.com/library',
          name: 'UIUXskills Design Library',
          url: 'https://uiuxskills.com/library',
        },
      },
    ],
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonForHtml(jsonLd) ?? '' }}
      />
      <BundleDetailClient initialItem={initialItem} />
    </>
  );
}
