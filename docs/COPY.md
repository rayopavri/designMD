# Copy guide

How the site talks about what it makes. Write copy from the product truths below, so the homepage, generate flow, detail page, emails and downloaded README never contradict one another.

## Names

| Thing | Call it | Not |
|---|---|---|
| One library entry, and the file | **DESIGN.md** ("Stripe's DESIGN.md" only with "based on Stripe's website" nearby) | design skill, bundle |
| The file on disk | `design.md`, only in literal paths and install steps | |
| The prompt | companion prompt | |
| The SKILL.md folder in the zip | **Agent Skill** (the only "skill" on the site) | skill, design skill |
| The browse page | **Library** | Design Skills |
| The owner's list | **Your DESIGN.md files** | Your design skills, Your bundles |
| The category, in search and editorial copy | design systems for AI tools | |

Entries are not official brand files. The README says "An AI reconstruction for reference, not an official brand file and not affiliated with the brand"; copy must never suggest otherwise. Say "based on Stripe's website", not "Stripe's files".

## Product truths

| State | What the user needs to know |
|---|---|
| Signed out, free run unused | One free preview without an account. An account is needed to read, copy and download the full files. |
| Signed out, free run used | Sign in to generate again. Never say they can "keep using the generator". |
| Signed in | Full files, saved results, up to 10 generations an hour. |
| URL generation | We measure the page in a browser where we can. Some values are inferred, and the provenance line says how many. Say "measured" only when `provenance.measured` is true. |
| Screenshot generation | Values are estimated from the image. Never say "measured". |
| Some sites | Can block us or fail to load. Don't promise "any website". |
| DESIGN.md ready | The file is usable now. The companion prompt can arrive a minute or two later, and the zip leaves it out until then. |
| Companion failed | The DESIGN.md works on its own. Say which files are available. |
| Score | One number out of 100 from an automated check: an AI section review when available, otherwise a lint-based coverage score. Call it "Score" and never say an AI reviewer checked it. It measures usability, not how closely the file matches the site. |
| Library entry | Show its source site and capture date. It is unofficial. |
| Delete | The owner can't restore it from their account. |

## Voice

Be specific about the output, direct about the action and candid about limits. A little personality is fine when it names a real frustration (the hero's "same purple gradient everyone gets"). Avoid: em dashes in UI copy, "seamless", "leverage", "robust", "unlock", "supercharge", "elevate", "instantly", "ship on-brand UI", "DNA", "magic", rhetorical triplets.
