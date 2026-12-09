import type {
  AliasTarget,
  CollectionData,
  ComponentVariantData,
  ExportData,
  PaintStyleData,
  StylesData,
  TextStyleData,
  VariableData,
  VariableModeValue,
  Warning
} from "../types";
import { rgbaToDtcgColor } from "./color";
import { nameToPath, slugify, toReference } from "./names";
import { buildResolver } from "./resolver";

export const FIGMA_EXTENSION_KEY = "io.github.gvlekke.figma-dtcg-design-tokens";
export const STYLES_ROOT_GROUP = "styles";
export const STYLES_FILE = "styles.tokens.json";
export const COMPONENT_STYLES_ROOT_GROUP = "component-styles";
export const COMPONENT_STYLES_FILE = "component-styles.tokens.json";
/** Token name for the effect style of a component or one of its layers. */
export const COMPONENT_EFFECT_TOKEN = "elevation";
export const RESOLVER_FILE = "resolver.json";

/**
 * Number emitted for Figma "auto" line height. DTCG requires a numeric
 * lineHeight, but auto (like CSS `normal`) depends on font metrics, so the
 * token also carries `lineHeight: "auto"` in its extension for transforms
 * that can emit `normal` instead.
 */
export const AUTO_LINE_HEIGHT_FALLBACK = 1.2;

export interface TokenFile {
  /** Path relative to the configured base path, e.g. "colors/light.tokens.json" */
  path: string;
  content: Record<string, unknown>;
}

export interface ConversionResult {
  files: TokenFile[];
  warnings: Warning[];
}

type TokenNode = Record<string, unknown>;

/** Scopes whose FLOAT variables represent lengths (exported as dimension). */
const DIMENSION_SCOPES = new Set([
  "WIDTH_HEIGHT",
  "GAP",
  "CORNER_RADIUS",
  "STROKE_FLOAT",
  "PARAGRAPH_SPACING",
  "PARAGRAPH_INDENT",
  "FONT_SIZE",
  "LETTER_SPACING",
  "EFFECT_FLOAT"
]);

const FONT_WEIGHT_PATTERNS: Array<[RegExp, number]> = [
  [/extra\s*light|ultra\s*light/i, 200],
  [/extra\s*bold|ultra\s*bold/i, 800],
  [/semi\s*bold|demi\s*bold/i, 600],
  [/thin|hairline/i, 100],
  [/light/i, 300],
  [/medium/i, 500],
  [/black|heavy/i, 900],
  [/bold/i, 700],
  [/regular|normal|book/i, 400]
];

export function fontStyleToWeight(style: string): number {
  for (const [pattern, weight] of FONT_WEIGHT_PATTERNS) {
    if (pattern.test(style)) return weight;
  }
  return 400;
}

function px(value: number): { value: number; unit: "px" } {
  return { value, unit: "px" };
}

function round(n: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function insertToken(
  root: TokenNode,
  path: string[],
  token: TokenNode,
  warnings: Warning[]
): void {
  let node = root;
  for (const segment of path.slice(0, -1)) {
    const existing = node[segment];
    if (existing !== undefined && (typeof existing !== "object" || existing === null || "$value" in existing)) {
      warnings.push({
        message: "Name collisions where a group clashes with an existing token, skipped",
        item: path.join("/")
      });
      return;
    }
    if (existing === undefined) node[segment] = {};
    node = node[segment] as TokenNode;
  }
  const leaf = path[path.length - 1];
  if (node[leaf] !== undefined) {
    warnings.push({ message: "Name collisions where the token already exists, skipped", item: path.join("/") });
    return;
  }
  node[leaf] = token;
}

function aliasToReference(
  id: string,
  aliasTargets: Record<string, AliasTarget>,
  warnings: Warning[]
): string {
  const target = aliasTargets[id];
  if (!target) {
    warnings.push({ message: "Unresolved alias targets, placeholder references emitted", item: id });
    return `{unresolved.${id}}`;
  }
  return toReference(slugify(target.collectionName), target.name);
}

function variableToToken(
  variable: VariableData,
  value: VariableModeValue,
  aliasTargets: Record<string, AliasTarget>,
  warnings: Warning[]
): TokenNode {
  const token: TokenNode = {};
  let booleanAsString = false;
  let autoLineHeight = false;

  if (value.kind === "alias") {
    token.$value = aliasToReference(value.id, aliasTargets, warnings);
    switch (variable.resolvedType) {
      case "COLOR":
        token.$type = "color";
        break;
      case "FLOAT":
        token.$type = floatType(variable);
        break;
      case "TIMING":
        token.$type = "duration";
        break;
      case "EASING":
        token.$type = "cubicBezier";
        break;
      case "STRING":
        if (isFontFamily(variable)) token.$type = "fontFamily";
        break;
      // Other STRING/BOOLEAN have no DTCG type; the reference carries the value
    }
  } else {
    switch (value.kind) {
      case "color":
        token.$type = "color";
        token.$value = rgbaToDtcgColor(value.r, value.g, value.b, value.a);
        break;
      case "cubicBezier":
        token.$type = "cubicBezier";
        token.$value = value.points.map((point) => round(point));
        break;
      case "float": {
        if (variable.resolvedType === "TIMING") {
          token.$type = "duration";
          token.$value = { value: round(value.value), unit: "ms" };
          break;
        }
        // Figma has no "auto" variable value; a non-positive line height is
        // treated as the auto sentinel (e.g. -1) rather than exported literally.
        if (variable.scopes.includes("LINE_HEIGHT") && value.value <= 0) {
          token.$type = "number";
          token.$value = AUTO_LINE_HEIGHT_FALLBACK;
          autoLineHeight = true;
          warnings.push({
            message: `Line-height variables of 0 or less, treated as auto and exported as ${AUTO_LINE_HEIGHT_FALLBACK}`,
            item: `${variable.name} (${value.value})`
          });
          break;
        }
        const type = floatType(variable);
        token.$type = type;
        token.$value = type === "dimension" ? px(round(value.value)) : round(value.value);
        break;
      }
      case "string":
        if (isFontFamily(variable)) token.$type = "fontFamily";
        token.$value = value.value;
        break;
      case "boolean":
        // DTCG has no boolean value type and rejects untyped boolean values,
        // so the value is stringified and the original type kept as an extension.
        token.$value = String(value.value);
        booleanAsString = true;
        warnings.push({
          message: 'Boolean variables, exported as the strings "true" / "false" because DTCG has no boolean type',
          item: variable.name
        });
        break;
    }
  }

  if (variable.description) token.$description = variable.description;

  const extensions: Record<string, unknown> = {};
  if (booleanAsString) extensions.originalType = "boolean";
  if (autoLineHeight) extensions.lineHeight = "auto";
  const codeSyntaxEntries = Object.keys(variable.codeSyntax);
  if (codeSyntaxEntries.length > 0) extensions.codeSyntax = variable.codeSyntax;
  const meaningfulScopes = variable.scopes.filter((s) => s !== "ALL_SCOPES");
  if (meaningfulScopes.length > 0) extensions.scopes = meaningfulScopes;
  if (Object.keys(extensions).length > 0) {
    token.$extensions = { [FIGMA_EXTENSION_KEY]: extensions };
  }

  return token;
}

/** STRING variables with the font-family scope map to DTCG `fontFamily`. */
function isFontFamily(variable: VariableData): boolean {
  return variable.scopes.includes("FONT_FAMILY");
}

function floatType(variable: VariableData): "dimension" | "number" | "fontWeight" {
  if (variable.scopes.includes("FONT_WEIGHT")) return "fontWeight";
  if (variable.scopes.some((s) => DIMENSION_SCOPES.has(s))) return "dimension";
  return "number";
}

function collectionTree(
  collection: CollectionData,
  modeId: string,
  aliasTargets: Record<string, AliasTarget>,
  warnings: Warning[]
): TokenNode {
  const rootGroup = slugify(collection.name);
  const tree: TokenNode = {};
  for (const variable of collection.variables) {
    const value = variable.valuesByMode[modeId];
    if (value === undefined) {
      const modeName = collection.modes.find((m) => m.modeId === modeId)?.name ?? modeId;
      warnings.push({
        message: "Variables without a value for a mode, skipped in that mode's file",
        item: `${variable.name} (mode "${modeName}")`
      });
      continue;
    }
    insertToken(tree, nameToPath(variable.name), variableToToken(variable, value, aliasTargets, warnings), warnings);
  }
  return { [rootGroup]: tree };
}

function boundOrLiteral(
  boundVariableId: string | undefined,
  literal: unknown,
  aliasTargets: Record<string, AliasTarget>,
  warnings: Warning[]
): unknown {
  if (!boundVariableId) return literal;
  const target = aliasTargets[boundVariableId];
  if (!target) {
    warnings.push({ message: "Styles bound to unknown variables, literal values used", item: boundVariableId });
    return literal;
  }
  return toReference(slugify(target.collectionName), target.name);
}

function textStyleToToken(
  style: TextStyleData,
  aliasTargets: Record<string, AliasTarget>,
  warnings: Warning[]
): TokenNode {
  const value: TokenNode = {
    fontFamily: boundOrLiteral(style.boundVariables.fontFamily, style.fontFamily, aliasTargets, warnings),
    fontWeight: fontStyleToWeight(style.fontStyle),
    fontSize: boundOrLiteral(style.boundVariables.fontSize, px(style.fontSize), aliasTargets, warnings),
    // DTCG dimension only allows px/rem, so percent letter spacing is resolved
    // against the style's own font size.
    letterSpacing: boundOrLiteral(
      style.boundVariables.letterSpacing,
      style.letterSpacing.unit === "PERCENT"
        ? px(round((style.letterSpacing.value / 100) * style.fontSize))
        : px(round(style.letterSpacing.value)),
      aliasTargets,
      warnings
    )
  };

  const { unit, value: lineHeight } = style.lineHeight;
  const autoLineHeight = unit === "AUTO" || lineHeight === undefined || lineHeight <= 0;
  if (autoLineHeight) {
    value.lineHeight = AUTO_LINE_HEIGHT_FALLBACK;
  } else if (unit === "PERCENT") {
    value.lineHeight = round(lineHeight / 100);
  } else {
    value.lineHeight = style.fontSize > 0 ? round(lineHeight / style.fontSize) : 1;
  }
  if (style.boundVariables.lineHeight) {
    value.lineHeight = boundOrLiteral(style.boundVariables.lineHeight, value.lineHeight, aliasTargets, warnings);
  }

  const token: TokenNode = { $type: "typography", $value: value };
  if (style.description) token.$description = style.description;
  // A bound variable carries its own auto marker, so only literal auto is flagged here.
  if (autoLineHeight && !style.boundVariables.lineHeight) {
    token.$extensions = { [FIGMA_EXTENSION_KEY]: { lineHeight: "auto" } };
  }
  return token;
}

function paintStyleToToken(
  style: PaintStyleData,
  aliasTargets: Record<string, AliasTarget>,
  warnings: Warning[]
): TokenNode | null {
  if (!style.paint) {
    warnings.push({ message: "Paint styles without an exportable paint, skipped", item: style.name });
    return null;
  }
  const token: TokenNode = {};
  if (style.paint.kind === "solid") {
    token.$type = "color";
    token.$value = boundOrLiteral(
      style.paint.boundColorVariableId,
      rgbaToDtcgColor(style.paint.color.r, style.paint.color.g, style.paint.color.b, style.paint.color.a),
      aliasTargets,
      warnings
    );
  } else {
    token.$type = "gradient";
    token.$value = style.paint.stops.map((stop) => ({
      color: rgbaToDtcgColor(stop.color.r, stop.color.g, stop.color.b, stop.color.a),
      position: round(stop.position)
    }));
    if (style.paint.gradientType !== "GRADIENT_LINEAR") {
      token.$extensions = { [FIGMA_EXTENSION_KEY]: { gradientType: style.paint.gradientType } };
    }
  }
  if (style.description) token.$description = style.description;
  return token;
}

function stylesTree(
  styles: StylesData,
  aliasTargets: Record<string, AliasTarget>,
  warnings: Warning[]
): TokenNode | null {
  const typography: TokenNode = {};
  const shadow: TokenNode = {};
  const color: TokenNode = {};

  for (const style of styles.text) {
    insertToken(typography, nameToPath(style.name), textStyleToToken(style, aliasTargets, warnings), warnings);
  }

  for (const style of styles.effect) {
    if (style.shadows.length === 0) {
      if (style.skippedEffectTypes.length > 0) {
        warnings.push({ message: "Effect styles without shadow effects, skipped", item: style.name });
      }
      continue;
    }
    const shadows = style.shadows.map((s) => ({
      color: boundOrLiteral(
        s.boundVariables.color,
        rgbaToDtcgColor(s.color.r, s.color.g, s.color.b, s.color.a),
        aliasTargets,
        warnings
      ),
      offsetX: boundOrLiteral(s.boundVariables.offsetX, px(round(s.offset.x)), aliasTargets, warnings),
      offsetY: boundOrLiteral(s.boundVariables.offsetY, px(round(s.offset.y)), aliasTargets, warnings),
      blur: boundOrLiteral(s.boundVariables.radius, px(round(s.radius)), aliasTargets, warnings),
      spread: boundOrLiteral(s.boundVariables.spread, px(round(s.spread)), aliasTargets, warnings),
      ...(s.type === "INNER_SHADOW" ? { inset: true } : {})
    }));
    const token: TokenNode = {
      $type: "shadow",
      $value: shadows.length === 1 ? shadows[0] : shadows
    };
    if (style.description) token.$description = style.description;
    insertToken(shadow, nameToPath(style.name), token, warnings);
  }

  for (const style of styles.paint) {
    const token = paintStyleToToken(style, aliasTargets, warnings);
    if (token) insertToken(color, nameToPath(style.name), token, warnings);
  }

  const groups: TokenNode = {};
  if (Object.keys(typography).length > 0) groups.typography = typography;
  if (Object.keys(shadow).length > 0) groups.shadow = shadow;
  if (Object.keys(color).length > 0) groups.color = color;
  if (Object.keys(groups).length === 0) return null;
  return { [STYLES_ROOT_GROUP]: groups };
}

/**
 * Stand-in for "no effect style" on a variant whose default has one: DTCG has
 * no "none" shadow, so a fully transparent zero shadow is emitted and the
 * meaning kept in the extension.
 */
function noShadowToken(): TokenNode {
  return {
    $type: "shadow",
    $value: {
      color: rgbaToDtcgColor(0, 0, 0, 0),
      offsetX: px(0),
      offsetY: px(0),
      blur: px(0),
      spread: px(0)
    },
    $extensions: { [FIGMA_EXTENSION_KEY]: { effectStyle: "none" } }
  };
}

/** Effect styles per layer, keyed by the layer path. */
function effectsByLayer(
  variant: ComponentVariantData,
  item: string,
  warnings: Warning[]
): Map<string, { layerPath: string[]; styleId: string }> {
  const map = new Map<string, { layerPath: string[]; styleId: string }>();
  for (const effect of variant.effects) {
    const key = effect.layerPath.join("\u0000");
    if (map.has(key)) {
      warnings.push({
        message: "Component layers with the same name path, only the first one's effect style exported",
        item: [item, ...effect.layerPath].join(" > ")
      });
      continue;
    }
    map.set(key, effect);
  }
  return map;
}

/** Variant path segment from the properties that differ from the default, e.g. "state-hover". */
function variantSegment(variant: ComponentVariantData, defaults: ComponentVariantData): string {
  return Object.entries(variant.properties)
    .filter(([key, value]) => defaults.properties[key] !== value)
    .map(([key, value]) => `${slugify(key)}-${slugify(value)}`)
    .join("-");
}

function componentStylesTree(data: ExportData, warnings: Warning[]): TokenNode | null {
  const tree: TokenNode = {};
  const exportedShadowStyles = new Set(data.styles.effect.filter((s) => s.shadows.length > 0).map((s) => s.id));

  const reference = (styleId: string, item: string): string | null => {
    const style = data.componentEffectStyles[styleId];
    if (!style) return null; // reported while reading
    if (style.remote) {
      warnings.push({
        message: "Components using library effect styles, references emitted to tokens outside this export",
        item: `${item} (${style.name})`
      });
    } else if (!exportedShadowStyles.has(styleId)) {
      warnings.push({ message: "Components using effect styles without shadow effects, skipped", item: `${item} (${style.name})` });
      return null;
    }
    return toReference(STYLES_ROOT_GROUP, `shadow/${style.name}`);
  };

  for (const component of data.components) {
    const defaults = component.variants.find((v) => v.isDefault) ?? component.variants[0];
    if (!defaults) continue;
    const defaultEffects = effectsByLayer(defaults, component.name, warnings);
    const basePath = nameToPath(component.name);
    const layerPath = (path: string[]) => path.flatMap(nameToPath);

    for (const effect of defaultEffects.values()) {
      const path = [...basePath, ...layerPath(effect.layerPath), COMPONENT_EFFECT_TOKEN];
      const ref = reference(effect.styleId, path.join("/"));
      if (ref) insertToken(tree, path, { $type: "shadow", $value: ref }, warnings);
    }

    // Other variants: only layers whose effect style differs from the default variant
    for (const variant of component.variants) {
      if (variant === defaults) continue;
      const segment = variantSegment(variant, defaults);
      if (!segment) continue;
      const effects = effectsByLayer(variant, `${component.name} (${segment})`, warnings);
      const keys = new Set([...defaultEffects.keys(), ...effects.keys()]);
      for (const key of keys) {
        const own = effects.get(key);
        const base = defaultEffects.get(key);
        if (own?.styleId === base?.styleId) continue;
        const path = [...basePath, segment, ...layerPath((own ?? base)!.layerPath), COMPONENT_EFFECT_TOKEN];
        if (!own) {
          insertToken(tree, path, noShadowToken(), warnings);
          continue;
        }
        const ref = reference(own.styleId, path.join("/"));
        if (ref) insertToken(tree, path, { $type: "shadow", $value: ref }, warnings);
      }
    }
  }

  if (Object.keys(tree).length === 0) return null;
  return { [COMPONENT_STYLES_ROOT_GROUP]: tree };
}

export function collectionHasAliases(collection: CollectionData): boolean {
  return collection.variables.some((v) =>
    Object.values(v.valuesByMode).some((value) => value.kind === "alias")
  );
}

/** Convert the full export to DTCG token files + resolver.json (paths relative to base path). */
export function convertExport(data: ExportData): ConversionResult {
  const warnings: Warning[] = [];
  const files: TokenFile[] = [];

  for (const collection of data.collections) {
    const slug = slugify(collection.name);
    if (collection.modes.length <= 1) {
      const modeId = collection.modes[0]?.modeId ?? collection.defaultModeId;
      files.push({
        path: `${slug}.tokens.json`,
        content: collectionTree(collection, modeId, data.aliasTargets, warnings)
      });
    } else {
      for (const mode of collection.modes) {
        files.push({
          path: `${slug}/${slugify(mode.name)}.tokens.json`,
          content: collectionTree(collection, mode.modeId, data.aliasTargets, warnings)
        });
      }
    }
  }

  const styles = stylesTree(data.styles, data.aliasTargets, warnings);
  if (styles) {
    files.push({ path: STYLES_FILE, content: styles });
  }

  const componentStyles = componentStylesTree(data, warnings);
  if (componentStyles) {
    files.push({ path: COMPONENT_STYLES_FILE, content: componentStyles });
  }

  files.push({
    path: RESOLVER_FILE,
    content: buildResolver(data, styles !== null, componentStyles !== null)
  });

  return { files, warnings };
}
