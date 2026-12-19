import type { Metadata } from 'next';
import { listAllPublishedBundles } from '@/lib/db/queries/bundles';
import { serializeJsonForHtml } from '@/lib/security/safe-json';
import { apiToBundleItem, serializeListItem } from '@/lib/ui-data/bundleListAdapter';
import { HomeHero } from "./HomeHero";
import { HomeFeaturedBundles } from "./HomeFeaturedBundles";
import { HomeSignIn } from "./HomeSignIn";

// ISR: server-render for crawlers, but refresh periodically so newly published
// bundles appear without waiting for a redeploy (the client no longer refetches
// when seeded from the server).
export const revalidate = 300;

export const metadata: Metadata = {
  title: 'Design Systems for AI Tools',
  description:
    'Design skills for Linear, Stripe, Vercel and over 250 other brands, ready to paste into Claude or Cursor. Or make one from any website in about a minute.',
  alternates: {
    canonical: 'https://uiuxskills.com',
  },
  openGraph: {
    title: 'Design Systems for AI Tools',
    description:
      'Design skills for Linear, Stripe, Vercel and over 250 other brands, ready to paste into Claude or Cursor. Or make one from any website in about a minute.',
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
        mainEntity: [
          {
            '@type': 'Question',
            name: 'What is a design skill (DESIGN.md)?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: "A design skill is a brand's design system written down as a DESIGN.md file: its colours, type, spacing, components, and the do's and don'ts. It comes with a short prompt that tells your AI tool how to use the file, so the UI it builds looks like that brand and not like every other AI-made page.",
            },
          },
          {
            '@type': 'Question',
            name: 'Which AI tools do design skills work with?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Claude, Cursor, Lovable, and Figma Make. Copy the DESIGN.md and companion prompt into any of them before you ask for UI.',
            },
          },
          {
            '@type': 'Question',
            name: 'How do I use a design skill?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Open a skill in the library, copy the DESIGN.md and the companion prompt, or download both as a zip. Paste them into your AI tool before you ask it for UI.',
            },
          },
          {
            '@type': 'Question',
            name: 'Can I create a design skill for any brand?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Yes. Paste a website address on the Generate page. We load the site, measure its real colours, type and spacing, and write the DESIGN.md and companion prompt from what we found. It takes about a minute.',
            },
          },
        ],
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
      <HomeFeaturedBundles initialItems={initialItems} />
      <HomeSignIn />
    </>
  );
}

export default Home;
