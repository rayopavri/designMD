import type { Metadata } from 'next';
import { listAllPublishedBundles } from '@/lib/db/queries/bundles';
import { serializeJsonForHtml } from '@/lib/security/safe-json';
import { apiToBundleItem, serializeListItem } from '@/lib/ui-data/bundleListAdapter';
import LibraryClient from './LibraryClient';

// ISR: server-render the grid for crawlers, refresh periodically so newly
// published bundles appear without a redeploy.
export const revalidate = 300;

export const metadata: Metadata = {
  title: 'DESIGN.md Library',
  description:
    'DESIGN.md files based on Linear, Stripe, Vercel and over 250 other websites. Give one to Claude, Cursor or Codex before you ask for UI.',
  openGraph: {
    title: 'DESIGN.md Library',
    description:
      'DESIGN.md files based on over 250 real websites, ready for your AI tool.',
    url: 'https://uiuxskills.com/library',
    images: [{ url: '/api/og?t=Design+System+Library&i=D&b=8B7BFF&cat=library', width: 1200, height: 630 }],
  },
  twitter: {
    card: 'summary_large_image',
    images: ['/api/og?t=Design+System+Library&i=D&b=8B7BFF&cat=library'],
  },
  alternates: {
    canonical: 'https://uiuxskills.com/library',
  },
};

const collectionJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'CollectionPage',
  '@id': 'https://uiuxskills.com/library',
  name: 'UIUXskills Design Library',
  description:
    'DESIGN.md files based on Linear, Stripe, Vercel and over 250 other websites. Give one to Claude, Cursor or Codex before you ask for UI.',
  url: 'https://uiuxskills.com/library',
  publisher: {
    '@type': 'Organization',
    name: 'UIUXskills',
    url: 'https://uiuxskills.com',
  },
};

export default async function LibraryPage() {
  // Server-render the full grid so every bundle link is in the first HTML
  // payload (crawlable). The client component still handles search, filtering,
  // and sorting interactively on top of this seed.
  const initialItems = (await listAllPublishedBundles()).map((b) =>
    apiToBundleItem(serializeListItem(b)),
  );

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonForHtml(collectionJsonLd) ?? '' }}
      />
      <LibraryClient initialItems={initialItems} />
    </>
  );
}
