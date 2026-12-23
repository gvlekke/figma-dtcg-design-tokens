import { useEffect, useState } from "preact/hooks";
import type { ConversionResult } from "../../shared/dtcg/convert";
import {
  formatFieldValue,
  isInlineChange,
  isInlineValue,
  type FieldChange,
  type FileDiff
} from "../../shared/dtcg/diff";
import { DEFAULT_MR_BRANCH_TEMPLATE, type GitLabSettings } from "../../shared/types";
import { GitLabClient, type BranchInfo } from "../gitlab";
import {
  planPush,
  pushTokens,
  TIMESTAMP_PLACEHOLDER,
  type PlannedPush,
  type PushOutcome
} from "../push";
import { notify } from "../figmaBridge";

interface Props {
  hidden: boolean;
  settings: GitLabSettings;
  pat: string;
  conversion: ConversionResult | null;
  onChange: (settings: GitLabSettings) => void;
}

const MAX_LISTED_TOKENS = 200;

function FieldChangeRow({ change }: { change: FieldChange }) {
  if (isInlineChange(change)) {
    return (
      <li>
        <span class="field">{change.field}</span>{" "}
        <span class="diff-before">{formatFieldValue(change.before)}</span> →{" "}
        <span class="diff-after">{formatFieldValue(change.after)}</span>
      </li>
    );
  }
  return (
    <li>
      <details>
        <summary>
          <span class="field">{change.field}</span>{" "}
          <span class="muted">
            {change.before === undefined ? "added" : change.after === undefined ? "removed" : "changed"}
          </span>
        </summary>
        <div class="field-diff">
          {change.before !== undefined && (
            <pre class="diff-before">{formatFieldValue(change.before, true)}</pre>
          )}
          {change.after !== undefined && (
            <pre class="diff-after">{formatFieldValue(change.after, true)}</pre>
          )}
        </div>
      </details>
    </li>
  );
}

/** `$value` of an added (green) or removed (red) token: inline when short, expandable otherwise. */
function TokenValue({ value, kind }: { value: unknown; kind: "added" | "removed" }) {
  const tone = kind === "added" ? "diff-after" : "diff-before";
  if (isInlineValue(value)) {
    return (
      <>
        {" "}
        <span class={tone}>{formatFieldValue(value)}</span>
      </>
    );
  }
  return (
    <details class="token-value">
      <summary class="muted">$value</summary>
      <div class="field-diff">
        <pre class={tone}>{formatFieldValue(value, true)}</pre>
      </div>
    </details>
  );
}

function DiffRow({ diff }: { diff: FileDiff }) {
  const fieldsByPath = new Map(diff.changes.map((change) => [change.path, change.fields]));
  const tokens = [
    ...diff.changed.map((path) => ({ path, kind: "changed" as const })),
    ...diff.added.map((path) => ({ path, kind: "added" as const })),
    ...diff.removed.map((path) => ({ path, kind: "removed" as const }))
  ];
  return (
    <div class="card">
      <div class="row">
        <span class="grow mono">{diff.path}</span>
        {diff.added.length > 0 && <span class="badge added">+{diff.added.length}</span>}
        {diff.changed.length > 0 && <span class="badge changed">~{diff.changed.length}</span>}
        {diff.removed.length > 0 && <span class="badge removed">−{diff.removed.length}</span>}
        {diff.status === "new" && <span class="badge added">new file</span>}
        {diff.status === "replaced" && <span class="badge changed">unparsable, replaced</span>}
      </div>
      {tokens.length === 0 && diff.status === "modified" && (
        <p class="muted">No token values changed; only group metadata or other file content.</p>
      )}
      {tokens.length > 0 && (
        <details open={diff.status === "modified" && tokens.length <= 10}>
          <summary class="muted">{tokens.length} tokens</summary>
          <div>
            <ul class="list mono">
              {tokens.slice(0, MAX_LISTED_TOKENS).map((token) => {
                const fields = fieldsByPath.get(token.path);
                return (
                  <li key={`${token.kind}-${token.path}`}>
                    <span class={`badge ${token.kind}`}>{token.kind}</span> {token.path}
                    {token.kind !== "changed" && token.path in diff.values && (
                      <TokenValue value={diff.values[token.path]} kind={token.kind} />
                    )}
                    {fields && fields.length > 0 && (
                      <ul class="field-list">
                        {fields.map((change) => (
                          <FieldChangeRow change={change} key={change.field} />
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
              {tokens.length > MAX_LISTED_TOKENS && (
                <li class="muted">…and {tokens.length - MAX_LISTED_TOKENS} more</li>
              )}
            </ul>
          </div>
        </details>
      )}
    </div>
  );
}

const MAINLINE_NAMES = ["main", "master"];

/**
 * Why committing straight to this branch deserves a warning, phrased to follow
 * "Pushing directly to", or null when it looks like a working branch.
 */
function mainlineBranchReason(branch: string, branches: BranchInfo[] | null): string | null {
  if (!branch) return null;
  const info = branches?.find((b) => b.name === branch);
  if (info?.default) return "the default branch";
  if (info?.protected) return "a protected branch";
  if (MAINLINE_NAMES.includes(branch.toLowerCase())) return branch;
  return null;
}

const FLOWS:{ value: GitLabSettings["flow"]; title: string; description: string }[] = [
  {
    value: "mr",
    title: "New branch and merge request",
    description: "Commits to a new branch and opens a merge request for review."
  },
  {
    value: "commit",
    title: "Commit directly to a branch",
    description: "Writes the tokens straight onto an existing branch, without review."
  }
];

export function PushPanel({ hidden, settings, pat, conversion, onChange }: Props) {
  const [plan, setPlan] = useState<PlannedPush | null>(null);
  const [busy, setBusy] = useState<"" | "plan" | "push">("");
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<PushOutcome | null>(null);
  const [branches, setBranches] = useState<BranchInfo[] | null>(null);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [branchesKey, setBranchesKey] = useState("");
  const [loadingBranches, setLoadingBranches] = useState(false);

  const message = settings.commitMessageTemplate;
  const branch = settings.targetBranch.trim();
  const ready = Boolean(settings.instanceUrl && settings.projectId && pat && conversion);
  const connectionKey = `${settings.instanceUrl}\n${settings.projectId}\n${pat}`;

  // A comparison is only valid for the export, branch and location it was made against.
  useEffect(() => {
    setPlan(null);
  }, [conversion, settings.targetBranch, settings.basePath, settings.instanceUrl, settings.projectId]);

  const set = <K extends keyof GitLabSettings>(key: K, value: GitLabSettings[K]) => {
    onChange({ ...settings, [key]: value });
    if (key === "targetBranch" || key === "flow") setOutcome(null);
  };

  async function loadBranches() {
    setLoadingBranches(true);
    setBranchError(null);
    setBranchesKey(connectionKey);
    try {
      const list = await new GitLabClient(settings, pat).listBranches();
      setBranches(list);
      const fallback = list.find((b) => b.default)?.name;
      if (!branch && fallback) set("targetBranch", fallback);
    } catch (err) {
      setBranches(null);
      setBranchError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingBranches(false);
    }
  }

  // Load the branch list when the tab is shown, and again after the
  // connection settings changed on the Settings tab.
  useEffect(() => {
    if (!hidden && ready && branchesKey !== connectionKey && !loadingBranches) {
      void loadBranches();
    }
  }, [hidden, ready, connectionKey]);

  async function refreshPlan() {
    if (!conversion) return;
    setBusy("plan");
    setError(null);
    setOutcome(null);
    try {
      const client = new GitLabClient(settings, pat);
      setPlan(await planPush(client, settings, conversion.files));
    } catch (err) {
      setPlan(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  }

  async function push() {
    if (!conversion || !plan) return;
    setBusy("push");
    setError(null);
    try {
      const client = new GitLabClient(settings, pat);
      const result = await pushTokens(client, settings, conversion.files, plan, message.trim());
      setOutcome(result);
      setPlan(null);
      notify(
        result.mergeRequestUrl
          ? `Merge request opened from ${result.branch}`
          : `Tokens committed to ${result.branch}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  }

  const changed = plan?.diffs.filter((diff) => diff.status !== "unchanged") ?? [];
  const isMr = settings.flow === "mr";
  // An empty repo has no branches to pick from: the first commit creates one.
  const branchKnown = !branches || branches.length === 0 || branches.some((b) => b.name === branch);
  const location = settings.basePath ? `${settings.basePath}/` : "the repository root";
  const mainlineReason = isMr ? null : mainlineBranchReason(branch, branches);
  const newBranchPreview = settings.mrBranchTemplate.trim() || DEFAULT_MR_BRANCH_TEMPLATE;

  return (
    <div class="panel" hidden={hidden}>
      {!ready && (
        <div class="banner warning">
          Fill in the GitLab instance, project and access token on the Settings tab first.
        </div>
      )}

      <div class="card">
        <h3>1. How do you want to push?</h3>
        <div class="choices" role="radiogroup">
          {FLOWS.map((flow) => (
            <label class={`choice ${settings.flow === flow.value ? "selected" : ""}`} key={flow.value}>
              <input
                type="radio"
                name="flow"
                value={flow.value}
                checked={settings.flow === flow.value}
                onChange={() => set("flow", flow.value)}
              />
              <span>
                <strong>{flow.title}</strong>
                <span class="hint">{flow.description}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      <div class="card">
        <h3>2. {isMr ? "Which branch should the merge request target?" : "Which branch should receive the commit?"}</h3>
        <div class="row">
          {branches && branches.length > 0 ? (
            <select
              class="grow"
              value={branch}
              onChange={(e) => set("targetBranch", (e.target as HTMLSelectElement).value)}
            >
              {!branchKnown && <option value={branch}>{branch || "Choose a branch"} (not found)</option>}
              {branches.map((b) => (
                <option value={b.name} key={b.name}>
                  {b.name}
                  {b.default ? " (default)" : ""}
                </option>
              ))}
            </select>
          ) : (
            <input
              class="grow"
              placeholder="main"
              value={settings.targetBranch}
              onInput={(e) => set("targetBranch", (e.target as HTMLInputElement).value)}
            />
          )}
          <button
            class="secondary"
            onClick={loadBranches}
            disabled={!ready || loadingBranches}
            title="Reload branches from GitLab"
          >
            {loadingBranches ? "Loading…" : "Reload"}
          </button>
        </div>
        {branchError && <p class="muted">Could not load branches, type the name instead. {branchError}</p>}
        {branches && branches.length === 0 && (
          <p class="muted">The repository has no branches yet; the first commit creates this one.</p>
        )}
        {!branchKnown && (
          <p class="muted">'{branch}' does not exist in this project; choose another branch.</p>
        )}
        {mainlineReason && (
          <div class="banner warning">
            <strong>Pushing directly to {mainlineReason} is risky.</strong> The tokens land on{" "}
            <span class="mono">{branch}</span> without review, and anything that builds or deploys from it
            picks them up straight away. Consider a merge request instead.
          </div>
        )}
        {isMr && (
          <label>
            New branch name
            <span class="hint">
              Created from the target branch for each push. {TIMESTAMP_PLACEHOLDER} is replaced by the
              push time; without it, the push fails if the branch already exists.
            </span>
            <input
              class="mono"
              placeholder={DEFAULT_MR_BRANCH_TEMPLATE}
              value={settings.mrBranchTemplate}
              onInput={(e) => set("mrBranchTemplate", (e.target as HTMLInputElement).value)}
            />
          </label>
        )}
        {branch && (
          <p class="summary">
            {isMr ? (
              <>
                Creates <span class="mono">{newBranchPreview}</span> from{" "}
                <span class="mono">{branch}</span>, commits the tokens to {location} there, and opens a
                merge request into <span class="mono">{branch}</span>.
              </>
            ) : (
              <>
                Commits the tokens to {location} directly on <span class="mono">{branch}</span>.
              </>
            )}
          </p>
        )}
      </div>

      <div class="card">
        <label>
          {isMr ? "Commit message and merge request title" : "Commit message"}
          <input
            value={message}
            onInput={(e) => set("commitMessageTemplate", (e.target as HTMLInputElement).value)}
          />
        </label>
      </div>

      <div class="row">
        <button class="secondary" onClick={refreshPlan} disabled={!ready || !branch || busy !== ""}>
          {busy === "plan" ? "Comparing…" : branch ? `Compare with ${branch}` : "Compare with GitLab"}
        </button>
      </div>

      {error && <div class="banner error">{error}</div>}

      {outcome && (
        <div class="banner success">
          <p>
            {outcome.mergeRequestUrl ? "Merge request created" : "Committed"} on{" "}
            <span class="mono">{outcome.branch}</span>.
          </p>
          <p class="mono">{outcome.mergeRequestUrl ?? outcome.commitUrl}</p>
        </div>
      )}

      {plan && !plan.hasChanges && (
        <div class="banner success">
          The repository already matches these tokens — nothing to push.
        </div>
      )}

      {plan?.hasChanges && (
        <>
          <h2>
            {changed.length} changed {changed.length === 1 ? "file" : "files"}
            {plan.deletions.length > 0 ? `, ${plan.deletions.length} to delete` : ""}
          </h2>
          {changed.map((diff) => (
            <DiffRow diff={diff} key={diff.path} />
          ))}
          {plan.deletions.length > 0 && (
            <div class="card">
              <h3>Files no longer produced by this file</h3>
              <ul class="list mono">
                {plan.deletions.map((path) => (
                  <li key={path}>
                    <span class="badge removed">delete</span> {path}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div class="row">
            <button class="primary" onClick={push} disabled={busy !== "" || message.trim() === ""}>
              {busy === "push"
                ? "Pushing…"
                : isMr
                  ? `Push and open merge request into ${branch}`
                  : `Commit to ${branch}`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
