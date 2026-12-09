import type {
  ComponentData,
  ComponentEffectUsage,
  ComponentVariantData,
  EffectStyleRef,
  Warning
} from "../shared/types";

/**
 * Collects effect styles applied to a component and its layers. Nested
 * instances are not entered: their effects belong to the instanced component,
 * which is exported on its own. An effect style on the instance node itself
 * is kept, since that is set on this component.
 */
function collectEffects(root: ComponentNode): ComponentEffectUsage[] {
  const effects: ComponentEffectUsage[] = [];
  const visit = (node: SceneNode, path: string[]): void => {
    if ("effectStyleId" in node && typeof node.effectStyleId === "string" && node.effectStyleId !== "") {
      effects.push({ layerPath: path, styleId: node.effectStyleId });
    }
    if (node.type === "INSTANCE" || !("children" in node)) return;
    for (const child of node.children) visit(child, [...path, child.name]);
  };
  visit(root, []);
  return effects;
}

function readVariant(
  component: ComponentNode,
  isDefault: boolean,
  setName: string,
  warnings: Warning[]
): ComponentVariantData {
  let properties: Record<string, string> = {};
  try {
    properties = { ...(component.variantProperties ?? {}) };
  } catch {
    // variantProperties throws when the component set has conflicting variants
    warnings.push({
      message: "Component sets with variant errors, variant names unavailable",
      item: `${setName} (${component.name})`
    });
    properties = { variant: component.name };
  }
  return { properties, isDefault, effects: collectEffects(component) };
}

export async function readComponents(warnings: Warning[]): Promise<{
  components: ComponentData[];
  componentEffectStyles: Record<string, EffectStyleRef>;
}> {
  await figma.loadAllPagesAsync();
  const nodes = figma.root.findAllWithCriteria({ types: ["COMPONENT_SET", "COMPONENT"] });

  const components: ComponentData[] = [];
  for (const node of nodes) {
    let data: ComponentData;
    if (node.type === "COMPONENT_SET") {
      const defaultId = node.defaultVariant?.id;
      data = {
        id: node.id,
        name: node.name,
        variants: node.children
          .filter((child): child is ComponentNode => child.type === "COMPONENT")
          .map((child) => readVariant(child, child.id === defaultId, node.name, warnings))
      };
    } else {
      // Variants are handled through their component set
      if (node.parent?.type === "COMPONENT_SET") continue;
      data = {
        id: node.id,
        name: node.name,
        variants: [{ properties: {}, isDefault: true, effects: collectEffects(node) }]
      };
    }
    if (data.variants.some((v) => v.effects.length > 0)) components.push(data);
  }

  const componentEffectStyles: Record<string, EffectStyleRef> = {};
  const styleIds = new Set(components.flatMap((c) => c.variants.flatMap((v) => v.effects.map((e) => e.styleId))));
  for (const id of styleIds) {
    const style = await figma.getStyleByIdAsync(id);
    if (style) {
      componentEffectStyles[id] = { name: style.name, remote: style.remote };
    } else {
      warnings.push({ message: "Components using effect styles that no longer exist, skipped", item: id });
    }
  }

  return { components, componentEffectStyles };
}
