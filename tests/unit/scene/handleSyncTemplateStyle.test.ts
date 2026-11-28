import {
  RESIDENT_SOURCE,
  STREAMED_SOURCE,
} from "../../../src/features/layers/cityLayerSource";
import { describe, it, expect, vi } from "vitest";
import {
  syncLayers,
  syncStreamState,
  type LiveLayer,
  type StreamInteractionHandle,
  type StreamSyncMemo,
} from "../../../src/scene/handleSync";
import type { Layer } from "../../../src/features/layers/layerStore";
import type { CityModel } from "../../../src/domain/citymodel/types";
import {
  SINGLE_COLOR_HEX,
  UNMATCHED_COLOR_HEX,
} from "../../../src/scene/cityColors";

const model: CityModel = {
  sourceEncoding: "cityjsonseq",
  metadata: {},
  bbox: null,
  objects: {},
  vertexCount: 0,
};

function fakeHandle(id: string) {
  return {
    id,
    setVisible: vi.fn(),
    setLod: vi.fn(),
    setStyle: vi.fn(),
    setHighlight: vi.fn(),
    resolvePick: vi.fn(),
    resolveRaycast: vi.fn(),
    getBoundsGeodetic: vi.fn(),
    triangleCount: () => 0,
    heightOffset: () => 0,
    setHiddenTypes: vi.fn(),
    setVisibleObjectIds: vi.fn(),
    setThemeStyle: vi.fn(),
    setAppearance: vi.fn(),
    setTemplateStyle: vi.fn(),
    setModel: vi.fn(),
    batchIdMap: () => [],
    delete: vi.fn(),
  };
}

function layer(patch: Partial<Layer> & { id: string }): Layer {
  return {
    name: patch.id,
    model,
    modelRef: { type: "url", url: "https://host/x.jsonl" },
    visible: true,
    rules: [],
    // Defaults, like every other field of this fixture: a layer with no
    // rules colours by surface type. A case that needs a mode sets one.
    colorBy: "surface",
    singleColor: SINGLE_COLOR_HEX,
    unmatchedColor: UNMATCHED_COLOR_HEX,
    selectedLod: null,
    availableLods: [],
    lodMode: "auto",
    cameraSync: true,
    source: RESIDENT_SOURCE,
    hiddenTypes: [],
    visibleObjectIds: null,
    availableObjectTypes: [],
    appearanceThemes: [],
    selectedAppearance: null,
    templateStyle: "surface",
    derivedFrom: null,
    ...patch,
  };
}

describe("syncLayers templateStyle", () => {
  it("seeds a new handle's style through add, then pushes each change once", () => {
    const handle = fakeHandle("L1");
    const add = vi.fn(() => handle as never);
    const live = new Map<string, LiveLayer>();
    const registry = { get: () => undefined, add };
    syncLayers(registry, [layer({ id: "L1" })], live, () => {});
    expect(add).toHaveBeenCalledTimes(1);
    expect(handle.setTemplateStyle).not.toHaveBeenCalled();
    syncLayers(
      registry,
      [layer({ id: "L1", templateStyle: "instance" })],
      live,
      () => {},
    );
    syncLayers(
      registry,
      [layer({ id: "L1", templateStyle: "instance" })],
      live,
      () => {},
    );
    expect(handle.setTemplateStyle).toHaveBeenCalledTimes(1);
    expect(handle.setTemplateStyle).toHaveBeenCalledWith("instance");
    // An absent field is the default.
    syncLayers(
      registry,
      [layer({ id: "L1", templateStyle: undefined })],
      live,
      () => {},
    );
    expect(handle.setTemplateStyle).toHaveBeenLastCalledWith("surface");
  });
});

describe("syncStreamState templateStyle", () => {
  it("pushes the style, and again only when it changes", () => {
    const setTemplateStyle = vi.fn();
    const handle = {
      id: "S1",
      setRules: vi.fn(),
      setLod: vi.fn(),
      setVisible: vi.fn(),
      setCameraSync: vi.fn(),
      setThemeStyle: vi.fn(),
      setHiddenTypes: vi.fn(),
      setAppearance: vi.fn(),
      setTemplateStyle,
      onCommit: () => () => {},
      lastQueryRegion: () => null,
      onQueryRegion: () => () => {},
      setHighlight: vi.fn(),
      resolvePick: vi.fn(),
      resolveRaycast: vi.fn(),
      getBoundsGeodetic: vi.fn(),
      triangleCount: () => 0,
      heightOffset: () => 0,
    } as unknown as StreamInteractionHandle;
    const memos = new Map<string, StreamSyncMemo>();
    const l = layer({ id: "S1", source: STREAMED_SOURCE });
    syncStreamState(l, handle, memos);
    expect(setTemplateStyle).toHaveBeenCalledWith("surface");
    syncStreamState(l, handle, memos);
    expect(setTemplateStyle).toHaveBeenCalledTimes(1);
    syncStreamState(
      layer({ id: "S1", source: STREAMED_SOURCE, templateStyle: "instance" }),
      handle,
      memos,
    );
    expect(setTemplateStyle).toHaveBeenLastCalledWith("instance");
  });
});
