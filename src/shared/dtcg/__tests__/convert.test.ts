import { describe, expect, it } from "vitest";
import { convertExport, fontStyleToWeight } from "../convert";
import { rgbaToDtcgColor } from "../color";
import { nameToPath, slugify, toReference } from "../names";
import { diffTokenFile, flattenTokens, formatFieldValue, isInlineChange } from "../diff";
import { groupWarnings } from "../../warnings";
import { makeFixture } from "./fixtures";

function fileByPath(result: ReturnType<typeof convertExport>, path: string) {
  const file = result.files.find((f) => f.path === path);
  expect(file, `expected file ${path} in ${result.files.map((f) => f.path).join(", ")}`).toBeDefined();
  return file!;
}

function get(node: unknown, path: string[]): any {
  let current: any = node;
  for (const segment of path) {
    expect(current, `missing segment "${segment}"`).toBeTypeOf("object");
    current = current[segment];
  }
  return current;
}

describe("names", () => {
  it("splits slash names into sanitized paths", () => {
    expect(nameToPath("bg/Primary Hover")).toEqual(["bg", "Primary Hover"]);
    expect(nameToPath("weird.{name}/$x")).toEqual(["weird--name-", "x"]);
  });

  it("slugifies collection and mode names", () => {
    expect(slugify("Semantic Colors")).toBe("semantic-colors");
    expect(slugify("  Light ")).toBe("light");
  });

  it("builds references", () => {
    expect(toReference("primitives", "blue/500")).toBe("{primitives.blue.500}");
  });
});

describe("color", () => {
  it("converts rgba floats to DTCG 2025.10 color objects", () => {
    expect(rgbaToDtcgColor(0, 0.4, 0.8, 1)).toEqual({
      colorSpace: "srgb",
      components: [0, 0.4, 0.8],
      alpha: 1,
      hex: "#0066cc"
    });
  });
});

describe("fontStyleToWeight", () => {
  it("maps common style strings", () => {
    expect(fontStyleToWeight("Bold")).toBe(700);
    expect(fontStyleToWeight("SemiBold Italic")).toBe(600);
    expect(fontStyleToWeight("Extra Light")).toBe(200);
    expect(fontStyleToWeight("Regular")).toBe(400);
    expect(fontStyleToWeight("Unknown Style")).toBe(400);
  });
});

describe("convertExport", () => {
  const result = convertExport(makeFixture());

  it("emits one file per single-mode collection, per mode for multi-mode, styles and resolver", () => {
    expect(result.files.map((f) => f.path).sort()).toEqual([
      "component-styles.tokens.json",
      "primitives.tokens.json",
      "resolver.json",
      "semantic-colors/dark.tokens.json",
      "semantic-colors/light.tokens.json",
      "styles.tokens.json"
    ]);
  });

  it("wraps each collection in a root group named after its slug", () => {
    const prim = fileByPath(result, "primitives.tokens.json").content;
    expect(Object.keys(prim)).toEqual(["primitives"]);
  });

  it("converts color variables to DTCG color objects", () => {
    const prim = fileByPath(result, "primitives.tokens.json").content;
    const token = get(prim, ["primitives", "blue", "500"]);
    expect(token.$type).toBe("color");
    expect(token.$value.hex).toBe("#0066cc");
    expect(token.$value.colorSpace).toBe("srgb");
    expect(token.$description).toBe("Brand blue");
    expect(token.$extensions["io.github.gvlekke.figma-dtcg-design-tokens"].codeSyntax.WEB).toBe("var(--blue-500)");
  });

  it("types floats by scope: dimension / number / fontWeight", () => {
    const prim = fileByPath(result, "primitives.tokens.json").content;
    expect(get(prim, ["primitives", "space", "md"])).toMatchObject({
      $type: "dimension",
      $value: { value: 16, unit: "px" }
    });
    expect(get(prim, ["primitives", "opacity", "disabled"])).toMatchObject({
      $type: "number",
      $value: 0.4
    });
    expect(get(prim, ["primitives", "font", "weight", "bold"])).toMatchObject({
      $type: "fontWeight",
      $value: 700
    });
  });

  it("maps motion variables to duration and cubicBezier", () => {
    const prim = fileByPath(result, "primitives.tokens.json").content;
    expect(get(prim, ["primitives", "motion", "duration", "fast"])).toMatchObject({
      $type: "duration",
      $value: { value: 150, unit: "ms" }
    });
    expect(get(prim, ["primitives", "motion", "easing", "standard"])).toMatchObject({
      $type: "cubicBezier",
      $value: [0.42, 0, 0.58, 1]
    });
  });

  it("exports string variables untyped", () => {
    const prim = fileByPath(result, "primitives.tokens.json").content;
    const str = get(prim, ["primitives", "font", "family", "base"]);
    expect(str.$value).toBe("Rijksoverheid Sans");
    expect(str.$type).toBeUndefined();
  });

  it("stringifies boolean variables and records the original type", () => {
    const prim = fileByPath(result, "primitives.tokens.json").content;
    const flag = get(prim, ["primitives", "feature", "rounded"]);
    expect(flag.$value).toBe("true");
    expect(flag.$type).toBeUndefined();
    expect(flag.$extensions["io.github.gvlekke.figma-dtcg-design-tokens"].originalType).toBe("boolean");
    expect(result.warnings.some((w) => w.item === "feature/rounded")).toBe(true);
  });

  it("converts aliases to DTCG references across collections", () => {
    const light = fileByPath(result, "semantic-colors/light.tokens.json").content;
    const token = get(light, ["semantic-colors", "bg", "primary"]);
    expect(token.$type).toBe("color");
    expect(token.$value).toBe("{primitives.blue.500}");
  });

  it("emits literal values for non-alias modes of the same variable", () => {
    const dark = fileByPath(result, "semantic-colors/dark.tokens.json").content;
    const token = get(dark, ["semantic-colors", "bg", "primary"]);
    expect(token.$value.hex).toBe("#0f0f1a");
  });

  it("converts text styles to typography composites with bound-variable references", () => {
    const styles = fileByPath(result, "styles.tokens.json").content;
    const token = get(styles, ["styles", "typography", "heading", "xl"]);
    expect(token.$type).toBe("typography");
    expect(token.$value.fontFamily).toBe("{primitives.font.family.base}");
    expect(token.$value.fontWeight).toBe(700);
    expect(token.$value.fontSize).toEqual({ value: 32, unit: "px" });
    expect(token.$value.letterSpacing).toEqual({ value: -0.64, unit: "px" });
    expect(token.$value.lineHeight).toBe(1.25);
  });

  it("exports auto line height as the numeric fallback with an auto marker", () => {
    const data = makeFixture();
    data.styles.text.push({
      ...data.styles.text[0],
      id: "s-body",
      name: "body/md",
      lineHeight: { unit: "AUTO" },
      boundVariables: {}
    });
    const styles = fileByPath(convertExport(data), "styles.tokens.json").content;
    const token = get(styles, ["styles", "typography", "body", "md"]);
    expect(token.$value.lineHeight).toBe(1.2);
    expect(token.$extensions["io.github.gvlekke.figma-dtcg-design-tokens"].lineHeight).toBe("auto");
    const heading = get(styles, ["styles", "typography", "heading", "xl"]);
    expect(heading.$extensions).toBeUndefined();
  });

  it("types font-family string variables and their aliases as fontFamily", () => {
    const data = makeFixture();
    data.collections[0].variables.push(
      {
        id: "v-font",
        name: "font/family/brand",
        description: "",
        resolvedType: "STRING",
        scopes: ["FONT_FAMILY"],
        codeSyntax: {},
        valuesByMode: { "m-default": { kind: "string", value: "FontName" } }
      },
      {
        id: "v-font-alias",
        name: "font/family/body",
        description: "",
        resolvedType: "STRING",
        scopes: ["FONT_FAMILY"],
        codeSyntax: {},
        valuesByMode: { "m-default": { kind: "alias", id: "v-font" } }
      }
    );
    data.aliasTargets["v-font"] = {
      collectionId: "coll-prim",
      collectionName: "Primitives",
      name: "font/family/brand",
      remote: false
    };
    const prim = fileByPath(convertExport(data), "primitives.tokens.json").content;
    expect(get(prim, ["primitives", "font", "family", "brand"])).toMatchObject({
      $type: "fontFamily",
      $value: "FontName"
    });
    expect(get(prim, ["primitives", "font", "family", "body"])).toMatchObject({
      $type: "fontFamily",
      $value: "{primitives.font.family.brand}"
    });
  });

  it("treats a non-positive line-height variable as auto", () => {
    const data = makeFixture();
    data.collections[0].variables.push({
      id: "v-lh-auto",
      name: "line-height/auto",
      description: "",
      resolvedType: "FLOAT",
      scopes: ["LINE_HEIGHT"],
      codeSyntax: {},
      valuesByMode: { "m-default": { kind: "float", value: -1 } }
    });
    const result = convertExport(data);
    const token = get(fileByPath(result, "primitives.tokens.json").content, ["primitives", "line-height", "auto"]);
    expect(token).toMatchObject({ $type: "number", $value: 1.2 });
    expect(token.$extensions["io.github.gvlekke.figma-dtcg-design-tokens"].lineHeight).toBe("auto");
    expect(result.warnings.some((w) => w.item === "line-height/auto (-1)")).toBe(true);
  });

  it("converts effect styles to shadow arrays with inset for inner shadows", () => {
    const styles = fileByPath(result, "styles.tokens.json").content;
    const token = get(styles, ["styles", "shadow", "elevation", "2"]);
    expect(token.$type).toBe("shadow");
    expect(Array.isArray(token.$value)).toBe(true);
    expect(token.$value[0].offsetY).toEqual({ value: 2, unit: "px" });
    expect(token.$value[0].inset).toBeUndefined();
    expect(token.$value[1].inset).toBe(true);
  });

  it("emits references for variables bound inside effect styles", () => {
    const styles = fileByPath(result, "styles.tokens.json").content;
    const [bound, literal] = get(styles, ["styles", "shadow", "elevation", "2"]).$value;
    expect(bound.color).toBe("{primitives.blue.500}");
    expect(bound.blur).toBe("{primitives.space.md}");
    expect(bound.offsetX).toEqual({ value: 0, unit: "px" });
    expect(literal.color).toMatchObject({ colorSpace: "srgb", alpha: 0.1 });
  });

  it("converts paint styles: bound solid to reference, gradient to stops", () => {
    const styles = fileByPath(result, "styles.tokens.json").content;
    const solid = get(styles, ["styles", "color", "brand", "primary"]);
    expect(solid).toMatchObject({ $type: "color", $value: "{primitives.blue.500}" });
    const gradient = get(styles, ["styles", "color", "brand", "hero-gradient"]);
    expect(gradient.$type).toBe("gradient");
    expect(gradient.$value).toHaveLength(2);
    expect(gradient.$value[1].position).toBe(1);
    expect(gradient.$extensions["io.github.gvlekke.figma-dtcg-design-tokens"].gradientType).toBe("GRADIENT_RADIAL");
  });

  it("builds a resolver with sets, modifiers and resolution order", () => {
    const resolver = fileByPath(result, "resolver.json").content as any;
    expect(resolver.version).toBe("2025.10");
    expect(resolver.sets.primitives.sources).toEqual([{ $ref: "primitives.tokens.json" }]);
    expect(resolver.sets.styles.sources).toEqual([{ $ref: "styles.tokens.json" }]);
    expect(resolver.modifiers["semantic-colors"]).toEqual({
      contexts: {
        light: [{ $ref: "semantic-colors/light.tokens.json" }],
        dark: [{ $ref: "semantic-colors/dark.tokens.json" }]
      },
      default: "light"
    });
    expect(resolver.resolutionOrder).toEqual([
      { $ref: "#/sets/primitives" },
      { $ref: "#/modifiers/semantic-colors" },
      { $ref: "#/sets/styles" },
      { $ref: "#/sets/component-styles" }
    ]);
    expect(resolver.sets["component-styles"].sources).toEqual([{ $ref: "component-styles.tokens.json" }]);
  });

  it("exports effect styles on components and their inner layers as shadow references", () => {
    const tree = fileByPath(result, "component-styles.tokens.json").content;
    expect(get(tree, ["component-styles", "Menu", "elevation"])).toEqual({
      $type: "shadow",
      $value: "{styles.shadow.elevation.2}"
    });
    expect(get(tree, ["component-styles", "Menu", "Panel", "elevation"]).$value).toBe("{styles.shadow.elevation.4}");
  });

  it("exports only variants whose effect style differs from the default variant", () => {
    const button = get(fileByPath(result, "component-styles.tokens.json").content, ["component-styles", "Button"]);
    expect(button.elevation.$value).toBe("{styles.shadow.elevation.2}");
    expect(button["state-hover"].elevation.$value).toBe("{styles.shadow.elevation.4}");
    expect(button["state-pressed"]).toBeUndefined();
    const disabled = button["state-disabled"].elevation;
    expect(disabled.$type).toBe("shadow");
    expect(disabled.$value.color.alpha).toBe(0);
    expect(disabled.$extensions["io.github.gvlekke.figma-dtcg-design-tokens"].effectStyle).toBe("none");
  });

  it("references library effect styles on components with a warning", () => {
    const data = makeFixture();
    data.components = [
      {
        id: "c-card",
        name: "Card",
        variants: [{ properties: {}, isDefault: true, effects: [{ layerPath: [], styleId: "s-remote" }] }]
      }
    ];
    data.componentEffectStyles = { "s-remote": { name: "library/raised", remote: true } };
    const result = convertExport(data);
    const token = get(fileByPath(result, "component-styles.tokens.json").content, ["component-styles", "Card", "elevation"]);
    expect(token.$value).toBe("{styles.shadow.library.raised}");
    expect(result.warnings.some((w) => w.item === "Card/elevation (library/raised)")).toBe(true);
  });

  it("leaves out the component styles file when no component uses an effect style", () => {
    const data = makeFixture();
    data.components = [];
    const result = convertExport(data);
    expect(result.files.some((f) => f.path === "component-styles.tokens.json")).toBe(false);
    const resolver = fileByPath(result, "resolver.json").content as any;
    expect(resolver.sets["component-styles"]).toBeUndefined();
  });

  it("only warns about the unrepresentable boolean variable", () => {
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].message).toContain("Boolean");
  });
});

describe("groupWarnings", () => {
  it("groups by message in first-seen order and drops duplicate items", () => {
    expect(
      groupWarnings([
        { message: "a", item: "x" },
        { message: "b", item: "y" },
        { message: "a", item: "z" },
        { message: "a", item: "x" }
      ])
    ).toEqual([
      { message: "a", items: ["x", "z"] },
      { message: "b", items: ["y"] }
    ]);
  });
});

describe("diffTokenFile", () => {
  const result = convertExport(makeFixture());
  const prim = fileByPath(result, "primitives.tokens.json").content;

  it("marks everything added for a new file", () => {
    const diff = diffTokenFile("primitives.tokens.json", null, prim);
    expect(diff.status).toBe("new");
    expect(diff.added).toContain("primitives.blue.500");
    const current = JSON.parse(JSON.stringify(prim));
    expect(diff.values["primitives.blue.500"]).toEqual(current.primitives.blue["500"].$value);
  });

  it("detects unchanged files regardless of key order", () => {
    const reordered = JSON.stringify(prim); // same content
    const diff = diffTokenFile("primitives.tokens.json", reordered, prim);
    expect(diff.status).toBe("unchanged");
  });

  it("detects added, removed and changed tokens", () => {
    const old = JSON.parse(JSON.stringify(prim));
    delete old.primitives.feature; // removed in repo? no — removed from OLD means added in new
    old.primitives.space.md.$value.value = 20; // changed
    old.primitives.extra = { $type: "number", $value: 1 }; // exists only in repo -> removed
    const diff = diffTokenFile("primitives.tokens.json", JSON.stringify(old), prim);
    expect(diff.status).toBe("modified");
    expect(diff.added).toEqual(["primitives.feature.rounded"]);
    expect(diff.changed).toEqual(["primitives.space.md"]);
    expect(diff.removed).toEqual(["primitives.extra"]);
    const current = JSON.parse(JSON.stringify(prim));
    expect(diff.values).toEqual({
      "primitives.feature.rounded": current.primitives.feature.rounded.$value,
      "primitives.extra": 1
    });
    expect(diff.changes).toEqual([
      {
        path: "primitives.space.md",
        fields: [{ field: "$value.value", before: 20, after: current.primitives.space.md.$value.value }]
      }
    ]);
  });

  it("reports field-level changes inside changed tokens", () => {
    const old = JSON.parse(JSON.stringify(prim));
    old.primitives.blue["500"].$value.hex = "#000000";
    old.primitives.blue["500"].$value.components = [0, 0, 0];
    old.primitives.blue["500"].$description = "old";
    const diff = diffTokenFile("primitives.tokens.json", JSON.stringify(old), prim);
    const fields = diff.changes.find((c) => c.path === "primitives.blue.500")!.fields;
    const byField = Object.fromEntries(fields.map((f) => [f.field, f]));
    // Arrays of numbers are compared whole, not per channel.
    expect(byField["$value.components"].before).toEqual([0, 0, 0]);
    expect(byField["$value.hex"].before).toBe("#000000");
    expect(byField.$description.before).toBe("old");
  });

  it("decides which field changes fit inline", () => {
    expect(isInlineChange({ field: "$value", before: "#000000", after: "#ffffff" })).toBe(true);
    expect(isInlineChange({ field: "$value", after: { fontFamily: "Inter", fontSize: { value: 12, unit: "px" } } })).toBe(false);
    expect(formatFieldValue(undefined)).toBe("(none)");
    expect(formatFieldValue({ a: 1 }, true)).toBe('{\n  "a": 1\n}');
  });

  it("detects changes in files without tokens, such as resolver.json", () => {
    const resolver = fileByPath(result, "resolver.json").content;
    const old = JSON.parse(JSON.stringify(resolver));
    old.resolutionOrder.pop();
    expect(diffTokenFile("resolver.json", JSON.stringify(old), resolver).status).toBe("modified");
    expect(diffTokenFile("resolver.json", JSON.stringify(resolver), resolver).status).toBe("unchanged");
  });

  it("flattens nested groups to dot paths", () => {
    const flat = flattenTokens(prim);
    expect(flat.map((t) => t.path)).toContain("primitives.font.weight.bold");
  });
});
