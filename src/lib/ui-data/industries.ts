/**
 * Friendly names for the business-profile industries (src/lib/ai/business-profile.ts).
 * Cards, the library filter and related skills use these, because the
 * industry comes from each site's own copy and is more accurate than the old
 * nine hand-set categories. Client-safe.
 */
import { INDUSTRIES, type Industry } from '@/lib/ai/business-profile';

export const INDUSTRY_LABELS: Record<Industry, string> = {
  'software-development': 'Software & Dev Tools',
  'ai-ml': 'AI & Machine Learning',
  'design-creative': 'Design & Creative',
  'marketing-advertising': 'Marketing & Advertising',
  'finance-payments': 'Finance & Payments',
  'crypto-web3': 'Crypto & Web3',
  'ecommerce-retail': 'E-commerce & Retail',
  'fashion-beauty': 'Fashion & Beauty',
  'food-beverage': 'Food & Drink',
  'travel-hospitality': 'Travel & Hospitality',
  'real-estate-architecture': 'Real Estate & Architecture',
  'automotive-mobility': 'Automotive & Mobility',
  'health-wellness': 'Health & Wellness',
  'education-learning': 'Education',
  'media-entertainment': 'Media & Entertainment',
  'music-audio': 'Music & Audio',
  gaming: 'Gaming',
  'sports-fitness': 'Sports & Fitness',
  'productivity-collaboration': 'Productivity & Collaboration',
  'communication-social': 'Communication & Social',
  'security-privacy': 'Security & Privacy',
  'data-infrastructure': 'Data & Infrastructure',
  'hr-recruiting': 'HR & Recruiting',
  legal: 'Legal',
  'energy-climate': 'Energy & Climate',
  'manufacturing-industrial': 'Manufacturing & Industrial',
  logistics: 'Logistics',
  'nonprofit-social-impact': 'Nonprofit & Social Impact',
  'government-public': 'Government & Public Sector',
  other: 'Other',
};

const INDUSTRY_SET = new Set<string>(INDUSTRIES);

/** The industry slug to show and filter by, or null when unknown or 'other'. */
export function usableIndustry(slug: string | null | undefined): Industry | null {
  if (!slug || slug === 'other' || !INDUSTRY_SET.has(slug)) return null;
  return slug as Industry;
}

export function industryLabel(slug: Industry): string {
  return INDUSTRY_LABELS[slug];
}

export function industryFromLabel(label: string): Industry | null {
  for (const slug of INDUSTRIES) if (INDUSTRY_LABELS[slug] === label) return slug;
  return null;
}
