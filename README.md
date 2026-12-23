# DTCG Design Tokens

Figma plugin that exports the variables and styles of a Figma file as [W3C DTCG design tokens](https://www.designtokens.org/tr/drafts/format/) (specification version **2025.10**) and pushes them to a self-hosted GitLab instance from the browser.

Everything runs inside Figma: the plugin main thread reads the document through the Plugin API, and the plugin UI talks to the GitLab REST API with `fetch`. No backend, and no Figma Enterprise plan (the REST Variables API is not used).

## Setup

```bash
npm install
npm run build
```

In Figma: **Plugins → Development → Import plugin from manifest…** and pick `manifest.json`.

During development, `npm run watch` rebuilds both bundles on change.

## Configuration

On the plugin's **Settings** tab:

| Field | Notes |
| --- | --- |
| GitLab instance URL | e.g. `https://gitlab.example.com` — any host, since the manifest allows all domains |
| Project | numeric project id, or the full path such as `design-system/tokens` |
| Personal access token | fine-grained token with the permissions below, or a legacy token with the `api` scope; stored in `figma.clientStorage`, which is local to your Figma client |
| Token directory | repo directory the files live in, default `tokens` |

### Token permissions

A [fine-grained personal access token](https://docs.gitlab.com/auth/tokens/fine_grained_access_tokens/) (GitLab 19.2+) is the least-privileged option. Scope it to the token project only, on the **Group and project** tab, and grant:

| Category | Resource | Permission | Used for |
| --- | --- | --- | --- |
| Project | Project | Read | **Test connection** |
| Repository | Repository | Read | comparing against the target branch (tree listing, file reads) |
| Repository | Branch | Read | listing branches to pick from, checking the target branch |
| Repository | Commit | Create | the push commit |
| Repository | Branch | Create | merge request flow only: the new branch (`figma-tokens/<timestamp>` by default) |
| Repository | Merge Request | Create | merge request flow only: opening the merge request |

The plugin uses the REST API only, so **Code** (Git over HTTP) is not needed. Legacy personal, project and group access tokens need the `api` scope; `read_api` and `write_repository` are not enough.

GitLab also checks your own role in the project: Developer is enough for the merge request flow, while committing straight to a protected branch requires Maintainer or being listed under *Allowed to push*.

**Test connection** verifies the URL, project and token before you try to push.

The per-push options live on the **Push** tab, next to the diff they affect, in the order you choose them:

| Field | Notes |
| --- | --- |
| 1. Push method | create a new branch and open a merge request, or commit straight to a branch. Committing straight to the default branch, a protected branch, or `main`/`master` shows a warning |
| 2. Branch | the merge request target, or the branch to commit to; picked from the project's branches (typed by hand when they cannot be loaded or the repo is empty). A summary below spells out what the push will do. Changing it clears the current comparison |
| New branch name | merge request flow only: the branch created for each push. Left empty, it is `figma-tokens/{timestamp}`, shown as the field's placeholder. `{timestamp}` is replaced by the push time (UTC, e.g. `2026-12-22T15-04-05-123`). A fixed name without it works once: the push stops if the branch already exists or equals the target branch |
| Commit message | message for the commit, also the merge request title |

All of them are remembered between sessions, like the settings above.

## Output

One file per collection (per mode when a collection has several), plus a resolver document:

```
tokens/
├── resolver.json
├── primitives.tokens.json
├── semantic-colors/
│   ├── light.tokens.json
│   └── dark.tokens.json
└── styles.tokens.json
```

The DTCG format module has no concept of modes, so modes are expressed with the companion [resolver module](https://www.designtokens.org/tr/drafts/resolver/): single-mode collections become `sets`, multi-mode collections become `modifiers` with one context per mode, and `resolutionOrder` lists alias-free collections first so references resolve onto already-merged tokens.

```json
{
  "$schema": "https://www.designtokens.org/schemas/2025.10/resolver.json",
  "version": "2025.10",
  "sets": { "primitives": { "sources": [{ "$ref": "primitives.tokens.json" }] } },
  "modifiers": {
    "semantic-colors": {
      "contexts": {
        "light": [{ "$ref": "semantic-colors/light.tokens.json" }],
        "dark": [{ "$ref": "semantic-colors/dark.tokens.json" }]
      },
      "default": "light"
    }
  },
  "resolutionOrder": [{ "$ref": "#/sets/primitives" }, { "$ref": "#/modifiers/semantic-colors" }]
}
```

Every generated file is validated against the official DTCG 2025.10 JSON schemas in the test suite (`schemas/` holds copies downloaded from designtokens.org).

## Conversion rules

| Figma | DTCG |
| --- | --- |
| Collection | Root group named after the collection slug; a resolver set or modifier |
| Mode | Resolver modifier context (one file per mode) |
| `bg/primary` | Nested groups `bg` → `primary` |
| COLOR | `color` — `{ colorSpace: "srgb", components, alpha, hex }` (hex kept as a fallback) |
| FLOAT with a size/spacing scope | `dimension` in `px` |
| FLOAT with the font-weight scope | `fontWeight` |
| Other FLOAT | `number` |
| TIMING | `duration` in `ms` |
| EASING | `cubicBezier` |
| STRING with the font-family scope | `fontFamily` |
| Other STRING | untyped `$value` string |
| BOOLEAN | see limitations below |
| Variable alias | reference such as `{primitives.blue.500}`, across collections too |
| Variable description | `$description` |
| `codeSyntax` and scopes | `$extensions["io.github.gvlekke.figma-dtcg-design-tokens"]` |
| Text style | `typography` composite |
| Effect style | `shadow` (an array for multi-shadow styles, `inset: true` for inner shadows) |
| Paint style, solid | `color` |
| Paint style, gradient | `gradient` with stops |
| Variables bound inside a style (text, solid paint, shadow fields) | references to the corresponding tokens |
| Effect style on a component or one of its layers | `shadow` reference in `component-styles.tokens.json`, see below |
| Grid styles, image paints, blur effects | skipped, reported as warnings |

### Effect styles on components

Figma variables cannot hold a shadow, so the plugin reads effect styles from the components themselves, on every page, and writes them to `component-styles.tokens.json`:

```json
{
  "component-styles": {
    "Menu": {
      "elevation": { "$type": "shadow", "$value": "{styles.shadow.elevation.2}" },
      "Panel": { "elevation": { "$type": "shadow", "$value": "{styles.shadow.elevation.4}" } }
    },
    "Button": {
      "elevation": { "$type": "shadow", "$value": "{styles.shadow.elevation.2}" },
      "state-hover": { "elevation": { "$type": "shadow", "$value": "{styles.shadow.elevation.4}" } }
    }
  }
}
```

- The component (set) name is the group; slashes in it become nested groups.
- An effect style on an inner layer adds the layer names from the component root to that layer. Nested instances are not entered: their shadows belong to the instanced component.
- For component sets the default variant is exported, plus every variant whose effect style differs from it, under a group named after the differing variant properties (`state-hover`). A variant that drops the default's effect style gets a transparent zero shadow with `$extensions["io.github.gvlekke.figma-dtcg-design-tokens"].effectStyle: "none"`, so a transform can emit `box-shadow: none`.
- Components without effect styles are left out. Effect styles from a library are emitted as references with a warning, like library variables.

The **Tokens** tab lists every conversion warning, and **Download .zip** gets you the same files without touching GitLab.

## Pushing

The **Push** tab compares the export against the target branch before anything is written: it fetches the current files and reports added, changed and removed tokens per file. For each changed token it lists the fields that differ (`$value.hex`, `$description`, …): short values are shown inline as old → new, longer ones (typography, shadows) expand to show the old and new JSON. Added and removed tokens show their `$value`, inline or expandable by the same rule. Push is blocked when nothing changed.

Switching tabs keeps each tab's state, including expanded sections and the last comparison. The comparison is cleared when the export is re-read or the branch or token location changes.

All files go in a single atomic commit (`POST /repository/commits` with a `create`/`update`/`delete` action per file). In merge request mode the plugin creates the new branch (`figma-tokens/<timestamp>` unless you set another name), commits there, and opens a merge request that summarises the diff.

Only files this plugin generates (`*.tokens.json` and `resolver.json`) are ever updated or deleted, so anything else in the token directory — a README, a build config — is left alone. Generated files that the Figma file no longer produces are deleted, which keeps renamed collections from leaving orphans behind.

## Limitations

- **Booleans.** DTCG has no boolean type, and its schema rejects untyped boolean values. Boolean variables are exported as the strings `"true"` / `"false"` with `$extensions["io.github.gvlekke.figma-dtcg-design-tokens"].originalType: "boolean"`, and each one raises a warning.
- **Auto line height.** DTCG requires a numeric `lineHeight`, while Figma's auto (like CSS `normal`) depends on the font. Auto line heights, and line-height variables of 0 or less such as `-1`, are exported as `1.2` with `$extensions["io.github.gvlekke.figma-dtcg-design-tokens"].lineHeight: "auto"`, so a transform can emit `line-height: normal` instead.
- **Strings.** DTCG has no generic string type either. String variables are exported untyped, which the spec permits, except those with the font-family scope, which become `fontFamily` tokens.
- **Percentage letter spacing.** DTCG `dimension` allows only `px` and `rem`, so percentage letter spacing is resolved against the style's own font size.
- **Spring and "back" easings.** These have no cubic-bezier form and are skipped with a warning. Bezier presets and custom beziers convert fine.
- **Library variables.** Aliases pointing at another file's library variables are emitted as references, but the target tokens are not part of this export. Each one raises a warning.
- **CORS.** GitLab's API returns `Access-Control-Allow-Origin: *`, so a personal access token works from the browser. If your instance sits behind a reverse proxy that strips those headers, **Test connection** fails with a network error — that is fixed in the proxy configuration, not in the plugin.

## Consuming the tokens

Style Dictionary 5.5 reads these files, resolves cross-file references, and handles DTCG colors, dimensions, shadows and cubic beziers. Two things it does not do yet:

- it does not read resolver documents, so list the token files per mode explicitly;
- it has no transform for DTCG 2025.10 `duration` objects or for gradients.

`examples/style-dictionary.mjs` is a working config that covers both, verified against Style Dictionary 5.5.1.

## Tests

```bash
npm test        # conversion, resolver, diff, push planning, DTCG schema validation
npm run typecheck
```

## Figma Community images

`docs/community/` holds the listing images: `cover.png` and the carousel slides, all 1920×1080. Regenerate them after UI changes:

```bash
npm run build
npm run community-assets   # needs Google Chrome installed
```

The script loads the built UI in headless Chrome with the test fixture and a mocked GitLab API, screenshots the Tokens and Push tabs, and composes the slides.

## License

[Apache License 2.0](LICENSE). You may use, modify and redistribute this project, including commercially, as long as you keep the copyright notice, the license text and the `NOTICE` file, and state the changes you made.
