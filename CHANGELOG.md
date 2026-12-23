# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2026-12-23

### Added

- The Push tab shows what changed in each changed token: the differing fields with old → new values inline when they are short, and expandable old and new JSON when they are longer. Added and removed tokens show their `$value` the same way. Files with few changed tokens open their token list automatically.
- The branch on the Push tab is picked from the project's branches, loaded from GitLab (with a Reload button). It falls back to a text field when branches cannot be loaded or the repository is empty, and warns when the saved branch no longer exists.
- The name of the branch the merge request flow creates can be set on the Push tab (left empty, it is `figma-tokens/{timestamp}`, shown as placeholder); `{timestamp}` is replaced by the push time. The push stops with a clear message when the name already exists or equals the target branch.
- The Push tab warns when "Commit directly to a branch" targets the project's default branch, a protected branch, or a branch named `main` or `master`: the tokens land there without review.
- Figma Community listing images in `docs/community/` (cover and four 1920×1080 slides), and `npm run community-assets` to regenerate them from the built plugin.

### Changed

- The Push tab asks first how to push (new branch and merge request, or commit directly to a branch) and then which branch, with a question that matches the chosen method and a summary of what the push will do, e.g. which branch the merge request targets.
- Switching tabs no longer resets them: expanded sections, scroll position and the last comparison on the Push tab are kept. Re-reading from Figma keeps the Tokens tab visible until the new export arrives.

### Fixed

- The Tokens tab says "1 variable" and "1 conversion warning" instead of "1 variables" and "1 conversion warnings".

## [0.2.0] - 2026-12-09

### Changed

- The token hint in Settings, the 401 and 403 error messages and the README now cover GitLab fine-grained personal access tokens, and the README lists the exact permissions the plugin needs.
- **Breaking:** the `$extensions` namespace is now `io.github.gvlekke.figma-dtcg-design-tokens` (was `io.github.figma-dtcg-design-tokens`). Transforms that read `codeSyntax`, `scopes`, `originalType` or `gradientType` from the old key need to be updated. The Style Dictionary example has been updated.
- Text styles with auto line height now export `lineHeight: 1.2` with `$extensions[…].lineHeight: "auto"` instead of omitting `lineHeight`, so typography tokens always carry the value DTCG requires. Transforms can use the marker to emit `line-height: normal`.
- Line-height variables (`LINE_HEIGHT` scope) with a value of 0 or less, such as `-1`, are treated as auto: exported as `1.2` with the same `"auto"` marker, instead of the literal value.
- The plugin manifest uses the Figma-assigned plugin ID.
- Conversion warnings are grouped by kind: each kind is listed once and expands to the affected variables, styles or tokens, without duplicates across modes. A kind with a single item is shown inline.
- Warnings for variable values without a DTCG equivalent now name the mode and include the raw value.
- String variables with the font-family scope (and aliases to them) are now exported as `$type: "fontFamily"` tokens instead of untyped strings, so tools that dispatch on `$type` recognise them as font families.

### Added

- Effect styles applied to components are exported to a new `component-styles.tokens.json`, as `shadow` tokens that reference the effect style token, e.g. `component-styles.Menu.elevation` → `{styles.shadow.elevation.2}`. Effect styles on inner layers get the layer name in the path (`Menu.Panel.elevation`). For component sets, the default variant is exported and other variants only where their effect style differs (`Button.state-hover.elevation`). A variant without the default's effect style gets a transparent zero shadow marked `$extensions[…].effectStyle: "none"`. Nested instances are not entered. The file is added to `resolver.json` after `styles`. You no longer need string variables naming the shadow style.
- `AGENTS.md` with project structure, commands, workflow and conventions for AI coding agents, and a `CLAUDE.md` that imports it.
- Color variables that alias another color with an opacity override are exported as a literal color with the combined alpha. Aliases into another collection resolve in that collection's default mode, with a warning when it has multiple modes.
- The plugin shows its version and the build times of its UI and main code in a footer, so you can check which build Figma has loaded after rebuilding.

### Fixed

- `resolver.json` is updated on push when it changes, for example when `component-styles.tokens.json` is added. Before, files were compared only by their tokens, so `resolver.json` (which has none) stayed unchanged once it existed in the repo. Changes to group-level `$description` or `$extensions` are now pushed too.
- Variables bound inside effect styles (shadow color, X/Y offset, blur and spread) are now exported as references such as `{primitives.shadow.blur.md}` in the `shadow` tokens of `styles.tokens.json`, instead of the resolved literal values.
- A target branch that does not exist in the project is now reported when comparing, with the branch name, instead of showing every file as new and then failing the push with GitLab's "invalid reference name" error.

## [0.1.0] - 2026-08-14

### Added

- Initial release: export Figma variables and styles as W3C DTCG design tokens, download them as a .zip, or push them to a GitLab repository in a single commit or merge request.
