import { describe, it, expect } from "vitest";
import { normalizeLayers } from "../../../src/persistence/types";
import {
  encodeShareState,
  readShareHash,
  type ShareableViewState,
} from "../../../src/persistence/urlShare";
import { templateStyleField } from "../../../src/features/layers/templateStyle";

const base = {
  name: "L",
  modelRef: { type: "url" as const, url: "https://host/x.jsonl" },
  rules: [],
  rulesEnabled: true,
  visible: true,
};

describe("template styling in a saved workspace", () => {
  it("is written only when it is per instance", () => {
    expect(templateStyleField("instance")).toEqual({
      templateStyle: "instance",
    });
    expect(templateStyleField("surface")).toEqual({});
    expect(templateStyleField(undefined)).toEqual({});
  });

  it("restores per instance, and reads an absent or unknown value as per surface", () => {
    const [instance, absent, unknown] = normalizeLayers({
      layers: [
        { ...base, ...templateStyleField("instance") },
        { ...base, ...templateStyleField("surface") },
        { ...base, templateStyle: "per-object" },
      ],
    } as never);
    expect(instance!.templateStyle).toBe("instance");
    expect(absent!.templateStyle).toBe("surface");
    expect(unknown!.templateStyle).toBe("surface");
  });

  it("travels in a share link, and reads an absent value as per surface", () => {
    const state = (templateStyle?: unknown): ShareableViewState =>
      ({
        v: 3,
        layers: [
          {
            name: "delft",
            modelUrl: "https://example.com/model.city.json",
            rules: [],
            rulesEnabled: true,
            visible: true,
            ...(templateStyle === undefined ? {} : { templateStyle }),
          },
        ],
        cam: {
          lng: 4.3571,
          lat: 52.0116,
          height: 800,
          heading: 30,
          pitch: -45,
          roll: 0,
        },
        dt: "2025-06-21T12:00:00.000Z",
        pm: "object",
      }) as ShareableViewState;
    const layerOf = (s: ShareableViewState) => {
      const result = readShareHash(encodeShareState(s));
      if (result.kind !== "ok") throw new Error("not a share link");
      return result.state.layers[0]!;
    };
    expect(layerOf(state("instance")).templateStyle).toBe("instance");
    expect(layerOf(state()).templateStyle).toBe("surface");
    expect(layerOf(state("bogus")).templateStyle).toBe("surface");
  });
});
