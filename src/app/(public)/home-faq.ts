/**
 * Homepage FAQ. One list feeds both the visible section (HomeExample) and the
 * FAQPage JSON-LD, so search engines never see answers the page doesn't show.
 * Copy follows docs/COPY.md: no claim that tools load the file on their own
 * except where the zip carries a file the tool reads.
 */
export const HOME_FAQ: { q: string; a: string }[] = [
  {
    q: 'What is a DESIGN.md?',
    a: "A text file, in Google's open DESIGN.md format, that records how a website looks: its colours, type, spacing, components and the rules for using them. Each one here comes with a companion prompt that tells your AI tool how to use it. They are reconstructions based on public websites, not official brand files.",
  },
  {
    q: 'Which AI tools can use it?',
    a: 'Any tool you can give text to. The download adds setup files that Claude Code, Cursor and Codex pick up from your project folder. In Claude, Lovable or Figma Make, paste the DESIGN.md and companion prompt in before you ask for UI.',
  },
  {
    q: 'Is it free?',
    a: 'Yes. Browsing and previews are free. A free account lets you read, copy and download the full files and generate up to 10 an hour. Without an account you get one preview run.',
  },
  {
    q: 'Can I make one for my own site?',
    a: 'Yes. Paste its address on the Generate page; most sites take about a minute. Some sites block automated visits. If yours does, upload a screenshot instead.',
  },
];
