import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  appendReservedStatusRows,
  appendWcagRows,
  AUTHOR_TASK_INSTRUCTION,
  accessibilityLines,
  buildAuthorUserPrompt,
  buildYamlFrontMatter,
  pageLanguageInstruction,
  SYSTEM_PROMPT,
} from './generate-design-md';
import type { AuthorFacts } from '@/lib/generator/measure-analysis';
import { load as yamlLoad } from 'js-yaml';
import { sanitizeExtractedBrand, type ExtractedBrand } from './gemini';

const BODY = [
  '## Components',
  '',
  'Buttons and cards.',
  '',
  "## Do's and Don'ts",
  '',
  "| Do | Don't |",
  '| --- | --- |',
  '| Use `{colors.primary}` for CTAs | Use it for body text |',
  '',
  '## Content Style',
  '',
  'Short labels.',
  '',
].join('\n');

function dosSection(markdown: string): string {
  return markdown.slice(markdown.indexOf("## Do's"), markdown.indexOf('## Content Style'));
}

function brand(overrides: Partial<ExtractedBrand> = {}): ExtractedBrand {
  return {
    name: 'Acme',
    tagline: null,
    shortDescription: 'Acme makes things.',
    overview: 'Calm and precise.',
    brandTone: 'calm, precise',
    colors: [{ name: 'primary', hex: '#1B4DFF', rationale: 'CTAs' }],
    typography: [],
    rounded: [],
    spacing: [],
    components: [],
    elevation: [{ name: 'sm', value: '0 1px 2px rgba(0,0,0,0.1)' }],
    layoutNotes: '',
    elevationNotes: 'Subtle.',
    shapesNotes: '',
    dos: [],
    donts: [],
    designStyles: [],
    category: null,
    ...overrides,
  };
}

describe('appendWcagRows', () => {
  it('escapes backslashes as well as pipes, so the text stays in its cell', () => {
    assert.ok(appendWcagRows(BODY, ['a\\|b']).includes('WCAG: a\\\\\\|b |'));
  });

  it('adds rows inside the table, before the next section', () => {
    const out = appendWcagRows(BODY, ['white on #FFFF00 fails WCAG AA']);
    const section = dosSection(out);
    assert.match(section, /\| ⚠️ WCAG: white on #FFFF00 fails WCAG AA \|/);
    assert.ok(out.indexOf('⚠️ WCAG') < out.indexOf('## Content Style'));
  });

  it('works when the table is the last thing in the file', () => {
    const md = "## Do's and Don'ts\n\n| Do | Don't |\n| --- | --- |\n| a | b |\n";
    assert.match(appendWcagRows(md, ['x fails']), /\| ⚠️ WCAG: x fails \|/);
  });

  it('accepts the "Dos and Donts" and "Do\'s & Don\'ts" heading spellings', () => {
    for (const heading of ['## Dos and Donts', "## Do's & Don'ts"]) {
      const md = `${heading}\n\n| Do | Don't |\n| --- | --- |\n| a | b |\n`;
      assert.match(appendWcagRows(md, ['x fails']), /\| ⚠️ WCAG: x fails \|/);
    }
  });

  it('leaves the file unchanged when there is no table', () => {
    const md = "## Do's and Don'ts\n\nNo table here.\n";
    assert.equal(appendWcagRows(md, ['x fails']), md);
  });
});

describe('appendReservedStatusRows', () => {
  const colors = [{ name: 'primary' }, { name: 'error' }, { name: 'success' }, { name: 'error-container' }];

  it('reserves each base status color that the table does not already reserve', () => {
    const section = dosSection(appendReservedStatusRows(BODY, colors));
    assert.match(section, /Reserve `\{colors\.error\}` for errors and failed states only/);
    assert.match(section, /Reserve `\{colors\.success\}` for success and completed states only/);
    assert.doesNotMatch(section, /colors\.error-container/);
    assert.doesNotMatch(section, /Reserve `\{colors\.primary\}`/);
  });

  it('does not duplicate a reservation the author already wrote', () => {
    const md = BODY.replace(
      '| Use `{colors.primary}` for CTAs | Use it for body text |',
      '| Reserve `{colors.error}` for form errors | Use `{colors.error}` decoratively |',
    );
    const section = dosSection(appendReservedStatusRows(md, [{ name: 'error' }]));
    assert.equal(section.match(/colors\.error/g)?.length, 2);
  });

  it('is not fooled by a reservation of a longer token like error-container', () => {
    const md = BODY.replace(
      '| Use `{colors.primary}` for CTAs | Use it for body text |',
      '| Reserve `{colors.error-container}` for banners only | Use it for text |',
    );
    assert.match(dosSection(appendReservedStatusRows(md, [{ name: 'error' }])), /Reserve `\{colors\.error\}`/);
  });

  it('adds one row per token even when a color name repeats', () => {
    const section = dosSection(appendReservedStatusRows(BODY, [{ name: 'error' }, { name: 'error' }]));
    assert.equal(section.match(/Reserve `\{colors\.error\}`/g)?.length, 1);
  });

  it('judges an existing reservation per cell, not per line', () => {
    const md = BODY.replace(
      '| Use `{colors.primary}` for CTAs | Use it for body text |',
      '| Use `{colors.error}` for banners | Reserve `{colors.warning}` for warnings |',
    );
    assert.match(dosSection(appendReservedStatusRows(md, [{ name: 'error' }])), /Reserve `\{colors\.error\}`/);
    const already = BODY.replace(
      '| Use `{colors.primary}` for CTAs | Use it for body text |',
      '| Use `{colors.error}` only for validation errors | Use it decoratively |',
    );
    assert.equal(appendReservedStatusRows(already, [{ name: 'error' }]), already);
  });

  it('skips status colors whose role was only inferred', () => {
    assert.equal(appendReservedStatusRows(BODY, [{ name: 'error', confidence: 'inferred' }]), BODY);
  });

  it('is a no-op without status colors', () => {
    assert.equal(appendReservedStatusRows(BODY, [{ name: 'primary' }]), BODY);
  });
});

describe('new extraction fields', () => {
  it('keeps component usage out of the YAML front-matter', () => {
    const yaml = buildYamlFrontMatter(
      brand({
        components: [
          { name: 'card', backgroundColor: '{colors.primary}', usage: 'For browsable items.' },
        ],
      }),
    );
    assert.match(yaml, /card:/);
    assert.doesNotMatch(yaml, /usage|browsable/);
  });

  it('trims boundaries, usage and audience, and drops empty or null ones', () => {
    const cleaned = sanitizeExtractedBrand(
      brand({
        audience: '  Finance teams on desktop.  ',
        primaryJob: '   ',
        colors: [
          { name: 'primary', hex: '#1b4dff', rationale: 'CTAs', boundary: '  Never a background. ' },
          { name: 'surface', hex: '#FFFFFF', rationale: 'Page', boundary: null as unknown as string },
        ],
        components: [{ name: 'card', usage: '' }],
      }),
    );
    assert.equal(cleaned.audience, 'Finance teams on desktop.');
    assert.equal('primaryJob' in cleaned, false);
    assert.equal(cleaned.colors[0].boundary, 'Never a background.');
    assert.equal('boundary' in cleaned.colors[1], false);
    assert.equal('usage' in cleaned.components[0], false);
  });
});

describe('inferred token markers', () => {
  it('marks only inferred tokens and leaves the parsed YAML unchanged', () => {
    const b = brand({
      colors: [
        { name: 'primary', hex: '#1B4DFF', rationale: 'CTAs', confidence: 'observed' },
        { name: 'accent', hex: '#FF6600', rationale: 'Badges', confidence: 'inferred' },
      ],
      typography: [
        { name: 'display-lg', fontFamily: 'Inter', fontSize: '48px', rationale: 'Hero', confidence: 'inferred' },
        { name: 'body-md', fontFamily: 'Inter', fontSize: '16px', rationale: 'Body', confidence: 'observed' },
      ],
    });
    const yaml = buildYamlFrontMatter(b);
    assert.match(yaml, /^ {2}accent: .*# inferred$/m);
    assert.match(yaml, /^ {2}display-lg: # inferred$/m);
    assert.doesNotMatch(yaml, /primary: .*# inferred/);
    assert.doesNotMatch(yaml, /body-md: # inferred/);
    // Nested fields are never marked.
    assert.doesNotMatch(yaml, /fontFamily: .*# inferred/);
    const unmarked = yaml.replace(/ # inferred$/gm, '');
    assert.deepEqual(yamlLoad(yaml), yamlLoad(unmarked));
  });
});

describe('pageLanguageInstruction', () => {
  it('says nothing for English or unknown pages', () => {
    assert.equal(pageLanguageInstruction('en-US'), '');
    assert.equal(pageLanguageInstruction(null), '');
    assert.equal(pageLanguageInstruction('not a tag!'), '');
  });

  it('names the language and asks for untranslated examples', () => {
    const text = pageLanguageInstruction('fr');
    assert.match(text, /French \(fr\)/);
    assert.match(text, /Do not translate/);
    assert.match(text, /## Overview/);
  });
});

function section(prompt: string, heading: string): string {
  const start = prompt.indexOf(`\n${heading}`);
  assert.ok(start >= 0, `missing ${heading}`);
  const next = prompt.indexOf('\n## ', start + heading.length + 1);
  return prompt.slice(start, next === -1 ? undefined : next);
}

const FACTS: AuthorFacts = {
  copy: null,
  accessibility: {
    contrast: [],
    failing: 0,
    focusVisible: null,
    outlineRemoved: 0,
    smallTargets: null,
    reducedMotion: null,
    lang: null,
    landmarks: [],
    h1Count: null,
    headingSkips: null,
    altCoverage: null,
    labelCoverage: null,
  },
  motion: null,
  breakpoints: [],
  fluidType: false,
  typeScale: null,
  spacingBase: null,
  libraries: { uiKit: [], animation: [], icons: [], siteBuilder: [] },
  brandAssets: null,
  absent: [],
};

describe('author system prompt', () => {
  it('asks for a signature moment only when the inputs show one', () => {
    const overview = section(SYSTEM_PROMPT, '## Overview');
    assert.match(overview, /signature moment/i);
    assert.match(overview, /only when the brand context or measured facts clearly show/);
    assert.match(overview, /omit the sentence; do not invent a signature moment/);
    assert.match(overview, /no token names or values/);
  });

  it('quotes role-labelled copy only when it was observed', () => {
    const content = section(SYSTEM_PROMPT, '## Content Style');
    assert.match(content, /only when measured `copy\.quotes` are given/);
    assert.match(content, /up to 4 short lines/);
    assert.match(content, /Include a heading from/);
    assert.match(content, /never from\s+`copy\.quotes\.nav`/);
    assert.match(content, /error, empty state or confirmation/);
    assert.match(content, /Never write example copy that was not observed/);
  });

  it('adds the colour-alone rule and a deviation only on a measured fact', () => {
    const a11y = section(SYSTEM_PROMPT, '## Accessibility');
    assert.match(a11y, /Never rely on colour alone to signal state/);
    assert.match(a11y, /Only if a measured fact explicitly\s+shows/);
    assert.match(a11y, /never infer this/);
  });
});

describe('buildAuthorUserPrompt', () => {
  const input = {
    brand: brand(),
    url: 'https://acme.test',
    scrapedMarkdown: 'Acme page text. '.repeat(50),
    measuredFacts: FACTS,
  };

  it('ends with the task instruction, after every data block', () => {
    const prompt = buildAuthorUserPrompt(input, 'version: alpha\n');
    assert.ok(prompt.endsWith(AUTHOR_TASK_INSTRUCTION));
    const task = prompt.lastIndexOf(AUTHOR_TASK_INSTRUCTION);
    for (const block of ['```yaml', '```json', 'Measured on the live page', 'Source page (scraped markdown']) {
      const at = prompt.indexOf(block);
      assert.ok(at >= 0 && at < task, `${block} should precede the task`);
    }
    assert.match(AUTHOR_TASK_INSTRUCTION, /Start with `## Overview`/);
  });

  it('ends with the task instruction without measured facts too', () => {
    const prompt = buildAuthorUserPrompt({ ...input, measuredFacts: null }, 'version: alpha\n');
    assert.ok(prompt.endsWith(AUTHOR_TASK_INSTRUCTION));
  });

  it('tells the author to label quoted copy by role when measured copy exists', () => {
    const prompt = buildAuthorUserPrompt(input, '');
    assert.match(prompt, /up to 4 of `copy\.quotes` exactly as written \(fewer if fewer are given; never pad\), including a/);
    assert.match(prompt, /for lines from `copy\.quotes\.ctas`, never nav items/);
    // No minimum count: a floor would push the model to invent copy.
    assert.doesNotMatch(prompt, /2–4 of `copy\.quotes`/);
  });
});

describe('accessibilityLines touch targets', () => {
  it('recommends 44×44px for primary touch actions without duplicating it', () => {
    for (const small of [0, 3]) {
      const lines = accessibilityLines({ ...FACTS, accessibility: { ...FACTS.accessibility, smallTargets: { small, total: 40 } } });
      const touch = lines.filter((l) => l.startsWith('Touch targets'));
      assert.equal(touch.length, 1);
      assert.equal(touch[0].match(/44×44px/g)?.length, 1);
    }
  });

  it('says nothing about targets when they were not measured', () => {
    assert.ok(!accessibilityLines(FACTS).some((l) => /44×44/.test(l)));
  });
});
