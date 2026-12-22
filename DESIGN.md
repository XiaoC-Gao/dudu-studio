# Design system · 滴嘟创作屋

## Direction

**Paper studio, candy ink.** A warm cream paper desk with soft ink outlines, hand-cut panels, coral/mint/butter accents, and a small cloud-cat mascot named 滴嘟. It should feel like a beloved stationery shop that happens to have a very capable AI engine behind it. Cute is carried by shape, texture, copy and micro-motion, not by emoji or rainbow noise.

## Palette

- Paper: `#fbf6ed`
- Paper deep: `#f3eadb`
- Ink: `#3f3548`
- Ink soft: `#746779`
- Coral: `#ef6f7d`
- Coral deep: `#a93849`
- Mint: `#77c9b5`
- Mint deep: `#1f6d5f`
- Butter: `#f5c85f`
- Lilac: `#a995df`
- Sky: `#9dd7eb`
- White: `#fffdf7`
- Danger: `#c3414c`

## Type

- Display: self-hosted ZCOOL KuaiLe for Chinese headings and expressive labels.
- UI: self-hosted Nunito for Latin/numerals, with Microsoft YaHei / PingFang SC for Chinese body copy.
- Editor: Noto Serif SC fallback stack, 17px / 1.9 line height.
- Numerals and counters use tabular figures.

## Layout

Desktop uses a 236px studio rail and a warm main canvas. Writer and image views each use a two-surface split: work object on the left, model-side companion on the right. Below 1040px, the rail becomes a top brand bar plus a fixed bottom tab bar; each workbench becomes a single column. The settings dialog becomes a full-height sheet on narrow screens.

## Visual principles

- Paper is the base surface; cards are panels pinned to it, not the page structure.
- Use irregular but restrained corner radii, stitched/dashed rules, tiny doodles and soft offset shadows.
- Color marks task identity: coral for writing, mint for image making, lilac for API.
- Motion is one friendly page reveal, direct button response, and a gentle mascot bob. Respect reduced motion.
- Icons are authored inline SVG with a consistent 1.8px stroke.

## Key states

- API: unconfigured, configured, testing, connected, failed.
- Writer: empty, streaming, complete, stopped, error, adopted, saved.
- Images: empty, uploading, generating, complete, partial, failed.
- Reference assets: uploading, parsed, unsupported, too large, removed.
- Gallery: empty, loading, populated, deleted.

## Accessibility

- All controls have labels or accessible names.
- Focus rings use coral with 3px offset.
- Body text and placeholders meet 4.5:1 contrast.
- Errors are not carried by color alone.
- `prefers-reduced-motion` disables decorative motion.


