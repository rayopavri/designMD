import type { Metadata } from 'next';
import { listAllPublishedBundles } from '@/lib/db/queries/bundles';
import { serializeJsonForHtml } from '@/lib/security/safe-json';
import { apiToBundleItem, serializeListItem } from '@/lib/ui-data/bundleListAdapter';
import { HomeHero } from "./HomeHero";
import { HomeFeaturedBundles } from "./HomeFeaturedBundles";
import { HomeSignIn } from "./HomeSignIn";
import { HomeExample } from "./HomeExample";
import { HOME_FAQ } from "./home-faq";

// ISR: server-render for crawlers, but refresh periodically so newly published
// bundles appear without waiting for a redeploy (the client no longer refetches
// when seeded from the server).
export const revalidate = 300;

export const metadata: Metadata = {
  title: 'Design Systems for AI Tools',
  description:
    'DESIGN.md files based on Linear, Stripe, Vercel and over 250 other websites, ready to give to Claude, Cursor or Codex. Or generate one from your own site, usually in about a minute.',
  alternates: {
    canonical: 'https://uiuxskills.com',
  },
  openGraph: {
    title: 'Design Systems for AI Tools',
    description:
      'DESIGN.md files based on Linear, Stripe, Vercel and over 250 other websites, ready to give to Claude, Cursor or Codex. Or generate one from your own site, usually in about a minute.',
    url: 'https://uiuxskills.com',
    type: 'website',
  },
};

async function Home() {
  // Server-render the featured grid so the bundle links are in the first HTML
  // payload — crawlable by Google + non-JS AI crawlers, and no client fetch
  // waterfall for the LCP content.
  const initialItems = (await listAllPublishedBundles()).map((b) =>
    apiToBundleItem(serializeListItem(b)),
  );

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': 'https://uiuxskills.com/#organization',
        name: 'UIUXskills',
        url: 'https://uiuxskills.com',
        logo: 'https://uiuxskills.com/icon.svg',
      },
      {
        '@type': 'WebSite',
        '@id': 'https://uiuxskills.com/#website',
        url: 'https://uiuxskills.com',
        name: 'UIUXskills',
        publisher: { '@id': 'https://uiuxskills.com/#organization' },
        potentialAction: {
          '@type': 'SearchAction',
          target: {
            '@type': 'EntryPoint',
            urlTemplate: 'https://uiuxskills.com/library?q={search_term_string}',
          },
          'query-input': 'required name=search_term_string',
        },
      },
      {
        '@type': 'FAQPage',
        '@id': 'https://uiuxskills.com/#faq',
        mainEntity: HOME_FAQ.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonForHtml(jsonLd) ?? '' }}
      />
      <HomeHero skillCount={initialItems.length} />
      <HomeExample />
      <HomeFeaturedBundles initialItems={initialItems} />
      <HomeSignIn />
    </>
  );
}

export default Home;
