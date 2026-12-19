/**
 * Transactional email templates (B-5): welcome, bundle approved, bundle
 * rejected, and the weekly discovery summary for editors. Each returns a
 * subject plus the shared layout's HTML and plaintext.
 */
import { renderEmailHtml, renderEmailText, type EmailContent } from './layout';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function render(subject: string, content: EmailContent): RenderedEmail {
  return { subject, html: renderEmailHtml(content), text: renderEmailText(content) };
}

function firstName(displayName: string | null | undefined): string | null {
  const first = displayName?.trim().split(/\s+/)[0];
  return first ? first.slice(0, 40) : null;
}

export function welcomeEmail(input: { displayName: string | null; appUrl: string }): RenderedEmail {
  const name = firstName(input.displayName);
  return render('Welcome to UIUXskills', {
    preheader: 'Turn any website into a DESIGN.md your AI tools can follow.',
    heading: name ? `Welcome, ${name}` : 'Welcome to UIUXskills',
    blocks: [
      {
        kind: 'paragraph',
        text: 'Paste a website address and UIUXskills writes a DESIGN.md for it: the colours, type, spacing and components, plus a prompt that tells Claude how to use them.',
      },
      {
        kind: 'paragraph',
        text: 'Your account unlocks the full DESIGN.md and companion prompt on every entry in the library, and keeps the ones you generate in Your DESIGN.md files.',
      },
    ],
    cta: { label: 'Generate your first DESIGN.md', href: `${input.appUrl}/generate` },
    footnote: 'You are getting this because you just created a UIUXskills account.',
  });
}

export function bundleApprovedEmail(input: { title: string; bundleUrl: string }): RenderedEmail {
  return render(`${input.title} is now in the UIUXskills library`, {
    preheader: 'An editor reviewed your design skill and published it.',
    heading: 'Your design skill is published',
    blocks: [
      {
        kind: 'paragraph',
        text: `An editor reviewed ${input.title} and published it. Anyone browsing the library can now find it.`,
      },
    ],
    cta: { label: 'View it in the library', href: input.bundleUrl },
    footnote: 'You are getting this because you created this design skill on UIUXskills.',
  });
}

export function bundleRejectedEmail(input: { title: string; reason: string; accountUrl: string }): RenderedEmail {
  return render(`${input.title} wasn't added to the library`, {
    preheader: 'An editor reviewed your design skill. Here is why it was not published.',
    heading: "Your design skill wasn't published",
    blocks: [
      {
        kind: 'paragraph',
        text: `An editor reviewed ${input.title} and decided not to add it to the public library. Their note:`,
      },
      { kind: 'quote', text: input.reason },
      {
        kind: 'paragraph',
        text: 'It is still in your account, and you can generate it again after the site changes.',
      },
    ],
    cta: { label: 'Open Your DESIGN.md files', href: input.accountUrl },
    footnote: 'You are getting this because you created this design skill on UIUXskills.',
  });
}

const SOURCE_NAMES: Record<string, string> = {
  hackernews: 'Hacker News',
  github: 'GitHub',
  awwwards: 'Awwwards',
};

export interface DiscoverySummaryItem {
  url: string;
  title: string | null;
  source: string;
  compositeScore: number | null;
  suggestedCategory: string | null;
}

export function discoverySummaryEmail(input: {
  awaitingReview: number;
  newThisWeek: number;
  rejectedThisWeek: number;
  top: DiscoverySummaryItem[];
  reviewUrl: string;
}): RenderedEmail {
  const blocks: EmailContent['blocks'] = [
    {
      kind: 'paragraph',
      text: `This week discovery found ${input.newThisWeek} new site${input.newThisWeek === 1 ? '' : 's'} and screened out ${input.rejectedThisWeek}. ${input.awaitingReview} ${input.awaitingReview === 1 ? 'is' : 'are'} waiting for review.`,
    },
  ];
  if (input.top.length > 0) {
    blocks.push({ kind: 'paragraph', text: 'Highest scored:' });
    blocks.push({
      kind: 'list',
      items: input.top.map((item) => ({
        label: item.title || new URL(item.url).hostname,
        href: item.url,
        detail: [
          item.compositeScore != null ? `Score ${item.compositeScore}` : null,
          item.suggestedCategory,
          SOURCE_NAMES[item.source] ?? item.source,
        ]
          .filter(Boolean)
          .join(' · '),
      })),
    });
  }
  return render(`Discovery: ${input.awaitingReview} site${input.awaitingReview === 1 ? '' : 's'} to review`, {
    preheader: 'Weekly discovery summary for UIUXskills editors.',
    heading: 'Weekly discovery summary',
    blocks,
    cta: { label: 'Review candidates', href: input.reviewUrl },
    footnote: 'You are getting this because you are a UIUXskills editor.',
  });
}
