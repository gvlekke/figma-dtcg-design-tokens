/**
 * Renders the Figma Community listing images into docs/community/.
 *
 * Loads the built plugin UI (dist/index.html) in headless Chrome, plays the
 * main thread with the test fixture, mocks the GitLab API with an older
 * version of the tokens so the Push tab has a diff to show, screenshots the
 * plugin, and composes 1920×1080 slides around the screenshots.
 *
 * Run `npm run build` first, then `npm run community-assets`.
 * Needs Google Chrome installed (playwright-core drives it, it downloads no browser).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Frame, type Page, type Route } from "playwright-core";
import { convertExport } from "../src/shared/dtcg/convert";
import { makeFixture } from "../src/shared/dtcg/__tests__/fixtures";
import { DEFAULT_SETTINGS, type GitLabSettings } from "../src/shared/types";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "docs/community");
const PLUGIN_ORIGIN = "https://plugin.local";
const GITLAB = "https://gitlab.example.com";
const UI_WIDTH = 480;
const UI_HEIGHT = 640;

const data = makeFixture();
const files = convertExport(data).files;

const settings: GitLabSettings = {
  ...DEFAULT_SETTINGS,
  instanceUrl: GITLAB,
  projectId: "design-system/tokens",
  basePath: "tokens",
  targetBranch: "main",
  flow: "mr"
};

/* ---- the repository as it was before this export ---- */

type Json = Record<string, any>;

function clone(path: string): Json {
  return JSON.parse(JSON.stringify(files.find((file) => file.path === path)!.content));
}

function repoFiles(): Record<string, string> {
  const primitives = clone("primitives.tokens.json");
  primitives.primitives.space.md.$value.value = 12;
  primitives.primitives.blue["500"].$value.hex = "#0052cc";
  primitives.primitives.blue["500"].$value.components = [0, 0.32, 0.8];
  delete primitives.primitives.feature;
  primitives.primitives.space.lg = { $type: "dimension", $value: { value: 24, unit: "px" } };

  const styles = clone("styles.tokens.json");
  styles.styles.typography.heading.xl.$value.fontSize.value = 28;
  styles.styles.typography.heading.xl.$value.lineHeight = 1.2;
  delete styles.styles.shadow.elevation["4"];

  const resolver = clone("resolver.json");
  resolver.resolutionOrder = resolver.resolutionOrder.filter(
    (entry: Json) => !JSON.stringify(entry).includes("component-styles")
  );

  const old: Record<string, Json> = {
    "primitives.tokens.json": primitives,
    "semantic-colors/light.tokens.json": clone("semantic-colors/light.tokens.json"),
    "semantic-colors/dark.tokens.json": clone("semantic-colors/dark.tokens.json"),
    "styles.tokens.json": styles,
    "resolver.json": resolver
  };
  return Object.fromEntries(
    Object.entries(old).map(([path, content]) => [`tokens/${path}`, `${JSON.stringify(content, null, 2)}\n`])
  );
}

const repo = repoFiles();
const branches = [
  { name: "develop", default: false, protected: false },
  { name: "feature/dark-mode", default: false, protected: false },
  { name: "main", default: true, protected: true }
];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS"
};

async function gitlab(route: Route): Promise<void> {
  const request = route.request();
  if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
  const url = new URL(request.url());
  const path = decodeURIComponent(url.pathname.replace(/^\/api\/v4\/projects\/[^/]+/, ""));
  const json = (body: unknown, status = 200) =>
    route.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(body) });

  if (path === "/repository/branches") return json(branches);
  if (path.startsWith("/repository/branches/")) {
    const name = path.slice("/repository/branches/".length);
    return branches.some((b) => b.name === name) ? json({ name }) : json({ message: "404" }, 404);
  }
  if (path === "/repository/tree") {
    return json(Object.keys(repo).map((p) => ({ path: p, type: "blob" })));
  }
  const raw = path.match(/^\/repository\/files\/(.+)\/raw$/);
  if (raw) {
    const content = repo[raw[1]];
    return content === undefined
      ? json({ message: "404 File Not Found" }, 404)
      : route.fulfill({ status: 200, headers: CORS, body: content });
  }
  if (path === "") return json({ id: 1, path_with_namespace: "design-system/tokens", default_branch: "main" });
  return json({ message: `unmocked ${path}` }, 404);
}

/* ---- the plugin window: the built UI in an iframe, with this page as Figma's main thread ---- */

function hostPage(): string {
  const now = new Date().toISOString();
  return `<!doctype html><html><body style="margin:0">
<iframe id="ui" src="${PLUGIN_ORIGIN}/ui.html" style="border:0;width:${UI_WIDTH}px;height:${UI_HEIGHT}px;display:block"></iframe>
<script>
  const ui = document.getElementById("ui");
  const send = (pluginMessage) => ui.contentWindow.postMessage({ pluginMessage }, "*");
  window.addEventListener("message", (event) => {
    const message = event.data && event.data.pluginMessage;
    if (!message) return;
    if (message.type === "init") send({ type: "settings", settings: ${JSON.stringify(settings)}, pat: "glpat-example", mainBuildTime: "${now}" });
    if (message.type === "export") send({ type: "export-result", data: ${JSON.stringify(data)} });
  });
</script></body></html>`;
}

async function shoot(page: Page): Promise<string> {
  const buffer = await page.locator("#ui").screenshot();
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

async function scrollTo(frame: Frame, selector: string): Promise<void> {
  await frame.locator(selector).first().evaluate((el) => el.scrollIntoView({ block: "start" }));
}

async function capturePlugin(page: Page): Promise<Record<string, string>> {
  await page.route(`${PLUGIN_ORIGIN}/**`, (route) => {
    const isUi = route.request().url().endsWith("/ui.html");
    return route.fulfill({
      contentType: "text/html",
      body: isUi ? readFileSync(join(root, "dist/index.html"), "utf8") : hostPage()
    });
  });
  await page.route(`${GITLAB}/**`, gitlab);
  await page.goto(`${PLUGIN_ORIGIN}/host.html`);
  const frame = page.frameLocator("#ui");
  const ui = page.frame({ url: /ui\.html$/ })!;
  // The build-time footer is for debugging, not for the listing.
  await ui.addStyleTag({ content: ".build-info { display: none; }" });

  const shots: Record<string, string> = {};

  // Tokens tab, with the warnings expanded
  await frame.getByText("Files", { exact: true }).waitFor();
  await frame.locator("details.banner summary").click();
  shots.tokens = await shoot(page);

  // Push tab: method and branch, before comparing
  await frame.getByRole("tab", { name: "Push" }).click();
  await frame.locator("select").waitFor();
  shots.setup = await shoot(page);

  // The comparison, scrolled to the diff, with a long value expanded
  await frame.getByRole("button", { name: /Compare with/ }).click();
  await frame.locator("h2").waitFor();
  await frame.locator("details.token-value summary").first().click();
  await scrollTo(ui, "h2");
  shots.diff = await shoot(page);

  // Committing straight to the default branch
  await frame.getByText("Commit directly to a branch").click();
  await frame.locator(".panel:not([hidden]) .card .banner.warning").waitFor();
  await ui.locator(".panel:not([hidden])").evaluate((panel) => panel.scrollTo(0, 0));
  shots.direct = await shoot(page);
  return shots;
}

/* ---- 1920×1080 slides ---- */

const BRAND = "#0d99ff";

function slide(body: string): string {
  return `<!doctype html><html><head><style>
  * { box-sizing: border-box; }
  body { margin: 0; width: 1920px; height: 1080px; overflow: hidden;
    font-family: "Inter", -apple-system, "SF Pro Display", system-ui, sans-serif; color: #f4f7fb;
    background: radial-gradient(1200px 800px at 85% 20%, #16365c 0%, transparent 60%),
                radial-gradient(900px 700px at 10% 100%, #10314f 0%, transparent 55%), #0b1522; }
  .wrap { display: flex; align-items: center; height: 100%; padding: 0 140px; gap: 120px; }
  .text { flex: 1; }
  .eyebrow { font: 600 26px/1 ui-monospace, "SF Mono", Menlo, monospace; color: ${BRAND}; letter-spacing: 0.02em; margin-bottom: 36px; }
  h1 { font-size: 88px; line-height: 1.05; margin: 0 0 36px; letter-spacing: -0.03em; font-weight: 700; }
  h2 { font-size: 72px; line-height: 1.08; margin: 0 0 36px; letter-spacing: -0.025em; font-weight: 700; }
  p { font-size: 32px; line-height: 1.45; margin: 0; color: #b6c4d6; max-width: 820px; }
  ul { margin: 40px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 20px; }
  li { font-size: 28px; color: #d5deea; padding-left: 64px; position: relative; }
  li::before { content: "{ }"; position: absolute; left: 0; top: 2px; font: 600 22px ui-monospace, Menlo, monospace; color: ${BRAND}; }
  .shot { flex: 0 0 auto; border-radius: 22px; overflow: hidden; background: #fff;
    box-shadow: 0 40px 120px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.08); }
  .shot img { display: block; height: 880px; }
  .chips { display: flex; gap: 16px; margin-top: 48px; flex-wrap: wrap; }
  .chip { font: 500 24px ui-monospace, Menlo, monospace; padding: 10px 20px; border-radius: 999px;
    border: 1px solid rgba(255,255,255,0.18); color: #d5deea; }
</style></head><body>${body}</body></html>`;
}

function slides(shots: Record<string, string>): Record<string, string> {
  const shot = (src: string) => `<div class="shot"><img src="${src}"></div>`;
  return {
    cover: slide(`<div class="wrap">
      <div class="text">
        <div class="eyebrow">W3C DTCG 2025.10</div>
        <h1>Figma variables and styles as design tokens</h1>
        <p>Export to standard DTCG token files and push them to your GitLab repository, as a commit or a merge request.</p>
        <div class="chips"><span class="chip">*.tokens.json</span><span class="chip">resolver.json</span><span class="chip">GitLab</span></div>
      </div>${shot(shots.tokens)}</div>`),
    "1-tokens": slide(`<div class="wrap">
      <div class="text">
        <div class="eyebrow">Tokens</div>
        <h2>Every variable and style, in valid DTCG</h2>
        <p>Collections and modes become token files, tied together by a resolver.</p>
        <ul><li>Colors, dimensions, typography, shadows, gradients</li><li>Aliases kept as references</li><li>Warnings grouped by kind</li><li>Download as .zip</li></ul>
      </div>${shot(shots.tokens)}</div>`),
    "2-push-method": slide(`<div class="wrap">
      <div class="text">
        <div class="eyebrow">Push</div>
        <h2>Choose how the tokens reach your repo</h2>
        <p>Open a merge request for review, or commit straight to a branch. Pick the branch from your project, and name the new branch yourself.</p>
      </div>${shot(shots.setup)}</div>`),
    "3-diff": slide(`<div class="wrap">
      <div class="text">
        <div class="eyebrow">Compare</div>
        <h2>See exactly what changes before you push</h2>
        <p>Added, changed and removed tokens per file, with old and new values.</p>
        <ul><li>Short values inline: old → new</li><li>Typography and shadows expand to full JSON</li><li>One atomic commit</li></ul>
      </div>${shot(shots.diff)}</div>`),
    "4-safe-push": slide(`<div class="wrap">
      <div class="text">
        <div class="eyebrow">Safety</div>
        <h2>A warning before writing to main</h2>
        <p>Committing straight to the default or a protected branch is flagged, so tokens don't skip review by accident.</p>
      </div>${shot(shots.direct)}</div>`)
  };
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const pluginPage = await browser.newPage({
      viewport: { width: UI_WIDTH, height: UI_HEIGHT },
      deviceScaleFactor: 2
    });
    const shots = await capturePlugin(pluginPage);

    const slidePage = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    for (const [name, html] of Object.entries(slides(shots))) {
      await slidePage.setContent(html, { waitUntil: "load" });
      writeFileSync(join(outDir, `${name}.png`), await slidePage.screenshot());
      console.log(`docs/community/${name}.png`);
    }
  } finally {
    await browser.close();
  }
}

await main();
