/**
 * Serializable intermediate model passed from the plugin main thread to the UI.
 * The UI converts this model to DTCG files; keeping conversion out of the main
 * thread lets diffing and zip export reuse the same code.
 */

export type VariableModeValue =
  | { kind: "color"; r: number; g: number; b: number; a: number }
  | { kind: "float"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  /** EASING variable reduced to cubic bezier control points */
  | { kind: "cubicBezier"; points: [number, number, number, number] }
  | { kind: "alias"; id: string };

export type VariableResolvedType = "COLOR" | "FLOAT" | "STRING" | "BOOLEAN" | "EASING" | "TIMING";

export interface VariableData {
  id: string;
  /** Figma variable name, slash-separated groups, e.g. "bg/primary" */
  name: string;
  description: string;
  resolvedType: VariableResolvedType;
  scopes: string[];
  codeSyntax: Record<string, string>;
  valuesByMode: Record<string, VariableModeValue>;
}

export interface ModeData {
  modeId: string;
  name: string;
}

export interface CollectionData {
  id: string;
  name: string;
  defaultModeId: string;
  modes: ModeData[];
  variables: VariableData[];
}

/**
 * Lookup for alias targets: variable id -> owning collection + name.
 * Includes remote (library) variables referenced by local aliases.
 */
export interface AliasTarget {
  collectionId: string;
  collectionName: string;
  name: string;
  remote: boolean;
}

export interface TextStyleData {
  id: string;
  name: string;
  description: string;
  fontFamily: string;
  /** Figma font style string, e.g. "Bold Italic" */
  fontStyle: string;
  fontSize: number;
  letterSpacing: { unit: "PIXELS" | "PERCENT"; value: number };
  lineHeight: { unit: "PIXELS" | "PERCENT" | "AUTO"; value?: number };
  boundVariables: Partial<Record<"fontFamily" | "fontSize" | "letterSpacing" | "lineHeight" | "fontStyle", string>>;
}

export interface ShadowEffectData {
  type: "DROP_SHADOW" | "INNER_SHADOW";
  color: { r: number; g: number; b: number; a: number };
  offset: { x: number; y: number };
  radius: number;
  spread: number;
  /** Variable ids bound to the shadow's fields */
  boundVariables: Partial<Record<"color" | "offsetX" | "offsetY" | "radius" | "spread", string>>;
}

export interface EffectStyleData {
  id: string;
  name: string;
  description: string;
  shadows: ShadowEffectData[];
  /** Effect types present on the style that we cannot represent (e.g. blurs) */
  skippedEffectTypes: string[];
}

export interface GradientStopData {
  position: number;
  color: { r: number; g: number; b: number; a: number };
}

export type PaintData =
  | { kind: "solid"; color: { r: number; g: number; b: number; a: number }; boundColorVariableId?: string }
  | { kind: "gradient"; gradientType: string; stops: GradientStopData[] };

export interface PaintStyleData {
  id: string;
  name: string;
  description: string;
  /** First representable paint of the style; null when none (e.g. image fill) */
  paint: PaintData | null;
  skippedPaintTypes: string[];
}

export interface StylesData {
  text: TextStyleData[];
  effect: EffectStyleData[];
  paint: PaintStyleData[];
}

/** A layer inside a component that has an effect style applied. */
export interface ComponentEffectUsage {
  /** Layer names from the component root down to the layer; [] for the root itself */
  layerPath: string[];
  styleId: string;
}

export interface ComponentVariantData {
  /** Variant property values, e.g. { Type: "Filled", State: "Hover" }; {} for a plain component */
  properties: Record<string, string>;
  isDefault: boolean;
  effects: ComponentEffectUsage[];
}

/** A component set (or a standalone component, with a single variant). */
export interface ComponentData {
  id: string;
  /** Component (set) name, slash-separated groups */
  name: string;
  variants: ComponentVariantData[];
}

/** Effect style referenced by a component, local or from a library. */
export interface EffectStyleRef {
  name: string;
  remote: boolean;
}

/**
 * A warning split into a fixed message and the variable, style or token it is
 * about, so the UI can list each message once with all affected items.
 */
export interface Warning {
  message: string;
  item: string;
}

export interface ExportData {
  fileName: string;
  collections: CollectionData[];
  aliasTargets: Record<string, AliasTarget>;
  styles: StylesData;
  /** Components that use effect styles; components without any are left out */
  components: ComponentData[];
  /** Effect styles used by those components, by style id */
  componentEffectStyles: Record<string, EffectStyleRef>;
  /** Warnings gathered while reading the Figma document */
  warnings: Warning[];
}

/** GitLab connection + push settings, persisted via figma.clientStorage */
export interface GitLabSettings {
  instanceUrl: string;
  /** Numeric id or full path like "group/project" */
  projectId: string;
  targetBranch: string;
  /** Repo directory the token files live in, e.g. "tokens" */
  basePath: string;
  flow: "commit" | "mr";
  /**
   * Name of the branch the merge request flow creates; `{timestamp}` is
   * replaced by the push time. Empty means DEFAULT_MR_BRANCH_TEMPLATE.
   */
  mrBranchTemplate: string;
  commitMessageTemplate: string;
}

/** Merge request branch name used while the setting is left empty. */
export const DEFAULT_MR_BRANCH_TEMPLATE = "figma-tokens/{timestamp}";

export const DEFAULT_SETTINGS: GitLabSettings = {
  instanceUrl: "",
  projectId: "",
  targetBranch: "main",
  basePath: "tokens",
  flow: "commit",
  mrBranchTemplate: "",
  commitMessageTemplate: "chore(tokens): sync design tokens from Figma"
};

/* ---- main <-> UI message protocol ---- */

export type UiToMainMessage =
  | { type: "init" }
  | { type: "export" }
  | { type: "save-settings"; settings: GitLabSettings }
  | { type: "save-pat"; pat: string }
  | { type: "notify"; message: string; error?: boolean };

export type MainToUiMessage =
  | { type: "settings"; settings: GitLabSettings; pat: string; mainBuildTime: string }
  | { type: "export-result"; data: ExportData }
  | { type: "export-error"; message: string };
