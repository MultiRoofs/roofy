import { describe, it, expect, afterEach } from "vitest";
import { useLayerStore } from "../../../../src/features/layers/layerStore";
import type { CityModel } from "../../../../src/domain/citymodel/types";

const model: CityModel = {
  sourceEncoding: "cityjsonseq",
  metadata: {},
  bbox: null,
  objects: {},
  vertexCount: 0,
};

afterEach(() => {
  useLayerStore.setState({ layers: [] });
});

function add(extra: Record<string, unknown> = {}): string {
  return useLayerStore.getState().addLayer({
    name: "L",
    model,
    modelRef: { type: "url", url: "https://host/x.jsonl" },
    visible: true,
    rules: [],
    ...extra,
  });
}
const find = (id: string) =>
  useLayerStore.getState().layers.find((l) => l.id === id)!;

describe("layerStore templateStyle", () => {
  it("styles templates per surface unless told otherwise", () => {
    expect(find(add()).templateStyle).toBe("surface");
    expect(find(add({ templateStyle: "instance" })).templateStyle).toBe(
      "instance",
    );
    // A saved value this build does not know is the default.
    expect(find(add({ templateStyle: "per-tree" })).templateStyle).toBe(
      "surface",
    );
  });

  it("sets one layer's style and leaves the others alone", () => {
    const a = add();
    const b = add();
    useLayerStore.getState().setTemplateStyle(a, "instance");
    expect(find(a).templateStyle).toBe("instance");
    expect(find(b).templateStyle).toBe("surface");
    const before = useLayerStore.getState().layers;
    // The same value again is not a change.
    useLayerStore.getState().setTemplateStyle(a, "instance");
    expect(useLayerStore.getState().layers).toBe(before);
  });
});
