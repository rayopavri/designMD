/**
 * Business profile: what a scraped site's business is and sells, so people
 * and AI agents can search the library by kind of business ("DESIGN.md files
 * for a dental clinic", "fintech SaaS") rather than only by look.
 *
 * Extracted from the page copy in the same Gemini call as the brand tokens
 * (no extra request), stored on bundles.business_profile, indexed by search
 * and shown on /library/[slug]/raw and llms.txt. No SDK imports here (the
 * Gemini schema is in gemini.ts), so client components can use it. `type` and `industry` are
 * fixed lists so they can be used as filters; the rest is free text.
 */
export const BUSINESS_TYPES = [
  'saas',
  'marketplace',
  'online-store',
  'consumer-app',
  'agency-studio',
  'personal-portfolio',
  'media-publication',
  'open-source-project',
  'physical-product',
  'service-business',
  'nonprofit',
  'education-provider',
  'event',
  'community',
  'government',
  'other',
] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export const INDUSTRIES = [
  'software-development',
  'ai-ml',
  'design-creative',
  'marketing-advertising',
  'finance-payments',
  'crypto-web3',
  'ecommerce-retail',
  'fashion-beauty',
  'food-beverage',
  'travel-hospitality',
  'real-estate-architecture',
  'automotive-mobility',
  'health-wellness',
  'education-learning',
  'media-entertainment',
  'music-audio',
  'gaming',
  'sports-fitness',
  'productivity-collaboration',
  'communication-social',
  'security-privacy',
  'data-infrastructure',
  'hr-recruiting',
  'legal',
  'energy-climate',
  'manufacturing-industrial',
  'logistics',
  'nonprofit-social-impact',
  'government-public',
  'other',
] as const;
export type Industry = (typeof INDUSTRIES)[number];

export const PRICING_MODELS = [
  'free',
  'freemium',
  'subscription',
  'usage-based',
  'one-time-purchase',
  'quote-based',
  'not-shown',
] as const;
export type PricingModel = (typeof PRICING_MODELS)[number];

export interface BusinessProfile {
  type: BusinessType;
  industry: Industry;
  /** One short phrase naming exactly what the business does. */
  niche: string;
  /** Products or services the site names, as it names them. */
  offerings: string[];
  /** Capabilities or selling points the copy states. Not design traits. */
  features: string[];
  pricingModel: PricingModel;
  /** Lowercase search terms someone would use to find a business like this. */
  keywords: string[];
}

export const BUSINESS_PROFILE_PROMPT = `BUSINESS PROFILE (business) — what the business is and sells, so people and AI agents
can find this design by kind of business. Fill it from the words on the page (and the other
page when it is pricing, product or sign-up), not from the visuals.
- type: the form of the business. physical-product = cars, devices, consumer goods brands;
  service-business = clinics, law firms, restaurants, consultancies, local services;
  personal-portfolio = one person's work; agency-studio = a team selling design, development
  or marketing work.
- industry: the sector of what it sells or does: a shoe shop is fashion-beauty, a recipe app
  is food-beverage. ecommerce-retail is for general stores and commerce platforms. Pick the
  closest; "other" only when none fits.
- niche: one short phrase naming exactly what it does. Examples: "payments infrastructure
  for internet businesses", "ramen restaurant in Berlin", "portfolio of a creative developer".
- offerings: up to 6 products or services the site names, as it names them ("Stripe
  Billing", "Brand identity design").
- features: up to 8 capabilities or selling points the copy states ("Recurring invoices",
  "SOC 2 compliant", "Free delivery over €50"). Not design traits.
- pricingModel: from the prices or plans shown; "not-shown" when there are none.
- keywords: up to 10 lowercase search terms someone would type to find a business like this
  ("payment processing", "checkout", "subscriptions"). No brand names, no design words.
Never invent offerings or features the copy does not state: use an empty list instead.`;

const TYPE_SET = new Set<string>(BUSINESS_TYPES);
const INDUSTRY_SET = new Set<string>(INDUSTRIES);
const PRICING_SET = new Set<string>(PRICING_MODELS);

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

function cleanList(value: unknown, maxItems: number, maxLen: number, lower = false): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    let text = cleanText(item, maxLen);
    if (lower) text = text.toLowerCase();
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Validates a model's business object. Unknown enum values fall back to
 * "other" / "not-shown"; a profile with no niche and nothing else useful is
 * dropped (null) rather than stored half-empty.
 */
export function sanitizeBusinessProfile(raw: unknown): BusinessProfile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const type = typeof o.type === 'string' && TYPE_SET.has(o.type) ? (o.type as BusinessType) : 'other';
  const industry =
    typeof o.industry === 'string' && INDUSTRY_SET.has(o.industry) ? (o.industry as Industry) : 'other';
  const pricingModel =
    typeof o.pricingModel === 'string' && PRICING_SET.has(o.pricingModel)
      ? (o.pricingModel as PricingModel)
      : 'not-shown';
  const profile: BusinessProfile = {
    type,
    industry,
    niche: cleanText(o.niche, 120),
    offerings: cleanList(o.offerings, 6, 60),
    features: cleanList(o.features, 8, 80),
    pricingModel,
    keywords: cleanList(o.keywords, 10, 40, true),
  };
  const empty =
    !profile.niche &&
    profile.offerings.length === 0 &&
    profile.features.length === 0 &&
    profile.keywords.length === 0 &&
    type === 'other' &&
    industry === 'other';
  return empty ? null : profile;
}

/** "service-business" → "service business". */
export function humanizeSlug(slug: string): string {
  return slug.replace(/-/g, ' ');
}

/** Everything in the profile as one string, for full-text search. */
export function businessSearchText(p: BusinessProfile | null | undefined): string {
  if (!p) return '';
  return [
    humanizeSlug(p.type),
    humanizeSlug(p.industry),
    p.niche,
    ...p.offerings,
    ...p.features,
    ...p.keywords,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Markdown lines for /raw and similar plain-text views. Empty when there is no profile. */
export function businessProfileMarkdown(p: BusinessProfile | null | undefined): string[] {
  if (!p) return [];
  const lines = [
    `- Business type: ${humanizeSlug(p.type)}`,
    `- Industry: ${humanizeSlug(p.industry)}`,
  ];
  if (p.niche) lines.push(`- What it does: ${p.niche}`);
  if (p.offerings.length) lines.push(`- Offerings: ${p.offerings.join(', ')}`);
  if (p.features.length) lines.push(`- Features: ${p.features.join('; ')}`);
  if (p.pricingModel !== 'not-shown') lines.push(`- Pricing: ${humanizeSlug(p.pricingModel)}`);
  if (p.keywords.length) lines.push(`- Keywords: ${p.keywords.join(', ')}`);
  return lines;
}
