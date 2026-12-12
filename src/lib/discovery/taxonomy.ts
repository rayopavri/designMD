/**
 * The library's fixed taxonomy, as the discovery classifier may suggest it.
 * Category slugs match the categories table and the extraction schema in
 * src/lib/ai/gemini.ts; design styles match is_valid_design_style() in
 * 0000_init.sql.
 */
export const CATEGORY_SLUGS = [
  'productivity-saas',
  'developer-tools-ides',
  'ai-llm-platforms',
  'database-devops',
  'design-creative-tools',
  'fintech-crypto',
  'e-commerce-retail',
  'media-consumer-tech',
  'automotive',
] as const;
export type CategorySlug = (typeof CATEGORY_SLUGS)[number];

export const DESIGN_STYLES = ['dark-mode', 'minimal', 'bold', 'playful', 'enterprise', 'accessible'] as const;
export type DesignStyle = (typeof DESIGN_STYLES)[number];
