/**
 * NavaraViewport streaming wiring (Task C13).
 *
 * Companion to `navaraViewport.test.tsx`, which covers the static half. Same
 * rules apply: the engine and BOTH plugin subpaths are mocked and never
 * imported for real — `@navaramap/three` crashes at module scope under Node
 * (Task B1: NODE_IMPORT_SAFE = false) and jsdom has no WebGL or WASM. The real
 * streaming path is exercised by Task C14's browser smoke.
 *
 * What is asserted here is the WIRING that turns streaming on:
 *
 *  - the FlatCityBuf plugin joins the session's ordered plugin list, so it is
 *    registered BEFORE `view.init()` (the engine rejects `addPlugin` after);
 *  - the live plugin is published to `streamPlugin.ts` and handed out through
 *    `CitySceneHandle.getStreamingPlugin()`, which QUEUES behind `ready`
 *    instead of dereferencing a null ref;
 *  - streaming handles join `streamsRef`, so picking, highlighting, fit and the
 *    triangle readout cover streamed cells;
 *  - rules / LoD / visibility reach the streaming handle (styling is the only
 *    capability that branches — shared contract -> Streaming styling);
 *  - every programmatic camera move is routed through
 *    `suppressSettleThenCommit`, so it neither fetches along its flight path
 *    nor leaves its destination unfetched.
 */
import {
  RESIDENT_SOURCE,
  STREAMED_SOURCE,
} from "../../../src/features/layers/cityLayerSource";
import { createRef, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

const addPlugin = vi.fn();
const init = vi.fn(async () => {});
const dispose = vi.fn();
const setCamera = vi.fn();
const flyTo = vi.fn();

/** The engine's event bus, reduced to what `view.on/off` need. */
const listeners = new Map<string, Set<(...args: never[]) => void>>();
const on = vi.fn((name: string, fn: (...args: never[]) => void) => {
  const set = listeners.get(name) ?? new Set();
  set.add(fn);
  listeners.set(name, set);
});
const off = vi.fn((name: string, fn: (...args: never[]) => void) => {
  listeners.get(name)?.delete(fn);
});
/** Fire an engine event, the only input surface this component has. */
function emitViewEvent(name: string, ...args: unknown[]): void {
  act(() => {
    for (const fn of Array.from(listeners.get(name) ?? [])) {
      (fn as (...a: unknown[]) => void)(...args);
    }
  });
}
/** A mouse event as the engine delivers it: canvas-relative offsets. */
function mouse(x: number, y: number, patch: Record<string, unknown> = {}) {
  return { offsetX: x, offsetY: y, clientX: x + 300, clientY: y, ...patch };
}

/** A deliberately un-settled `view.init()`, released in `afterEach` so one
 *  failing test cannot hang the rest of the file (see the QUEUES case). */
let pendingInitRelease: (() => void) | null = null;

const RAY = { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } };
const getPickRay = vi.fn(() => RAY as unknown);
/** The engine's atmosphere, reduced to the surface the solar wiring touches
 *  (Task C16) — it only has to exist here; `navaraViewportSolar.test.tsx`
 *  drives it for real. */
const atmosphere = {
  date: new Date("2026-06-21T12:00:00.000Z"),
  getSunDirection: vi.fn(() => ({ x: 1, y: 0, z: 0 })),
  on: vi.fn(),
  off: vi.fn(),
};
const viewInstances: Array<Record<string, unknown>> = [];
/** Every `view.addMesh` call, in order, with a flag the handle's `delete()`
 *  sets — the fetch-box diagnostic's only engine surface. */
const addedMeshes: Array<{ config: unknown; deleted: boolean }> = [];

vi.mock("@navaramap/three", () => ({
  // The engine's terrarium DEM decoder — the elevation-heatmap basemap's
  // source names it as a MARKER in `basemaps.ts` (engine-free) and the
  // viewport resolves it here, at the engine seam.
  TERRARIUM_ELEVATION_DECODER: vi.fn(() => ({ decoder: "terrarium" })),
  // The base classes the theme's bloom descriptor is built out of
  // (`bloomEffect.ts`, reached through `NavaraViewport`'s import). Every named
  // import of a mocked module has to exist or the mock refuses to link, so
  // these are here even though nothing in this suite ever enters a themed look
  // — the bloom behaviour itself is covered in `navaraViewportTheme.test.tsx`.
  EffectDesc: class {},
  Effect: class {},
  // The engine's `Color`, which declares NO constructor parameters — the
  // documented forms are `new Color().setHex(...)` / `.setStyle(...)`. Present
  // in every viewport suite's mock because `NavaraViewport` imports it for the
  // geospatial highlight, and a named import of a mocked module that the
  // factory does not export refuses to link.
  // The engine's `ColorMap` — `addBasemap` builds the elevation heatmap's
  // ramp out of it. A named import of a mocked module has to exist to link.
  ColorMap: class {},
  Color: class {
    setHex() {
      return this;
    }
    setStyle() {
      return this;
    }
  },
  default: vi.fn(function (_options: unknown) {
    const view = {
      addPlugin,
      init,
      dispose,
      on,
      off,
      camera: {
        raw: {},
        positionGeographic: { lng: 4.35, lat: 52, height: 500 },
        orientation: { heading: 0, pitch: -60, roll: 0 },
        // The compass overlay subscribes to `movestart`/`move`/`moveend`,
        // which live on the CAMERA rather than the view (Task B1 finding 6).
        on: vi.fn(),
        off: vi.fn(),
      },
      setCamera,
      flyTo,
      atmosphere,
      screenSize: { x: 800, y: 600 },
      pixelRatio: 1,
      pickDepthPosition: vi.fn(() => null as unknown),
      forceUpdate: vi.fn(),
      animation: false,
      // The streaming fetch-box diagnostic draws through this. Every added
      // mesh records its config and its deletion, so a test can assert both
      // what was drawn and that it was taken away again.
      addMesh: vi.fn((config: unknown) => {
        const record = { config, deleted: false };
        addedMeshes.push(record);
        return {
          delete: () => {
            record.deleted = true;
          },
        };
      }),
    };
    viewInstances.push(view);
    return view;
  }),
  getPickRay,
  vector3ToGeodetic: vi.fn((v: { x: number; y: number; z: number }) => ({
    lng: v.x,
    lat: v.y,
    height: v.z,
  })),
  radianToDegree: vi.fn((r: number) => (r * 180) / Math.PI),
}));

const defaultPluginInstance = { addDefaultPhotorealScene: vi.fn() };
vi.mock("@navaramap/three-default-plugin", () => ({
  DefaultPlugin: vi.fn(function () {
    return defaultPluginInstance;
  }),
}));

const cityPluginInstance = { getHandle: vi.fn(), addCityModel: vi.fn() };
vi.mock("@cityjson/navara-cityjson/plugin", () => ({
  CityJSONPlugin: vi.fn(function () {
    return cityPluginInstance;
  }),
}));

/** The live FlatCityBuf plugin, as `NavaraViewport` sees it.
 *  `suppressSettleThenCommit`
 *  is a PASSTHROUGH by default: the camera call still happens, and a test can
 *  assert it was routed through here. */
const flatPluginInstance = {
  openStream: vi.fn(),
  getHandle: vi.fn(),
  remove: vi.fn(),
  dispose: vi.fn(),
  suppressSettleThenCommit: vi.fn(async (fn: () => unknown) => fn()),
};
/** Options the component constructed the plugin with (the viewport-size seam). */
const flatPluginOptions: Array<Record<string, unknown>> = [];
/** Set to make `new CityStreamPlugin()` throw — a build where streaming is
 *  unavailable, which must still leave the static viewer fully usable. */
let flatPluginThrows: string | null = null;
const FlatCityBufPluginMock = vi.fn(function (
  options: Record<string, unknown>,
) {
  if (flatPluginThrows !== null) throw new Error(flatPluginThrows);
  flatPluginOptions.push(options);
  return flatPluginInstance;
});
vi.mock("@cityjson/navara-stream/plugin", () => ({
  CityStreamPlugin: FlatCityBufPluginMock,
}));

const { NavaraViewport } = await import("../../../src/scene/NavaraViewport");
import type { CitySceneHandle } from "../../../src/scene/NavaraViewport";
import {
  useLayerStore,
  type Layer,
} from "../../../src/features/layers/layerStore";
import { useSelectionStore } from "../../../src/features/selection/selectionStore";
import {
  useStreamStore,
  type StreamState,
} from "../../../src/features/streaming/streamStore";
import { getStreamPlugin } from "../../../src/features/streaming/streamPlugin";
import { useQueryRegionStore } from "../../../src/features/streaming/queryRegionStore";
import { useRenderDebugStore } from "../../../src/features/debug/renderDebugStore";
import type { QueryRegion } from "@cityjson/navara-stream";
import type { CityModel } from "../../../src/domain/citymodel/types";
import type { Rule } from "../../../src/features/rules/types";
import type { Selection } from "../../../src/domain/selection/types";
import { cameraForBounds } from "../../../src/scene/geographicCamera";
import type { GeodeticBounds } from "@cityjson/navara-cityjson";

/** What the fake handle answers `geodeticBoundsOf` with: a small box over
 *  Yokohama, heights ALREADY raised by the layer's offset — which is what the
 *  real method returns. */
const STUB_BOUNDS: GeodeticBounds = {
  west: 139.6,
  south: 35.46,
  east: 139.601,
  north: 35.461,
  minHeight: 12,
  maxHeight: 24,
};
import { useWorkspaceStore } from "../../../src/features/workspace/workspaceStore";
import { useGeoLayerStore } from "../../../src/features/geoLayers/geoLayerStore";
import { normalizeColorBy } from "../../../src/features/rules/colorBy";

const CRS_URI = "https://www.opengis.net/def/crs/EPSG/0/7415";

/** A query region as `StreamLayerHandle.onQueryRegion` publishes it: the
 *  source-CRS bbox its `fetch` carried, plus the same rectangle as a lng/lat
 *  ring for the renderer. Four corners is enough here — the densification is
 *  the plugin's `queryRegion.ts` and is tested there. */
const REGION: QueryRegion = {
  layerId: "S1",
  bbox: [85000, 445000, 87000, 446500],
  epsg: 7415,
  frame: null,
  span: 2000,
  heightM: 43.2,
  ring: [
    [4.35, 52.0],
    [4.36, 52.0],
    [4.36, 52.01],
    [4.35, 52.01],
  ],
};

function makeModel(): CityModel {
  return {
    objects: {},
    vertices: [],
    transform: { scale: [1, 1, 1], translate: [0, 0, 0] },
    metadata: { referenceSystem: CRS_URI },
    bbox: [0, 0, 0, 1, 1, 1],
  } as unknown as CityModel;
}

function makeLayer(patch: Partial<Layer> & { id: string }): Layer {
  // Same derivation the store applies, so a fixture is never left with an
  // undefined mode or an undefined catch-all colour.
  const colorBy = normalizeColorBy({
    colorBy: patch.colorBy,
    singleColor: patch.singleColor,
    unmatchedColor: patch.unmatchedColor,
    rules: patch.rules,
  });
  return {
    ...colorBy,
    name: patch.id,
    model: makeModel(),
    modelRef: { type: "url", url: `https://example.test/${patch.id}` },
    visible: true,
    rules: [],
    selectedLod: "2.2",
    availableLods: ["2.2"],
    lodMode: "auto",
    source: RESIDENT_SOURCE,
    ...patch,
  } as Layer;
}

/** A `CityModelHandle` stub, for the mixed static/streaming cases. */
function makeStaticHandle(id: string, triangles = 10) {
  return {
    id,
    setVisible: vi.fn(),
    setLod: vi.fn(),
    setVisibleObjectIds: vi.fn(),
    setStyle: vi.fn(),
    // The real `CityModelHandle` gained this with the scene themes; the
    // viewport pushes the active theme's style on the same beat as LoD.
    setThemeStyle: vi.fn(),
    setAppearance: vi.fn(),
    setTemplateStyle: vi.fn(),
    setModel: vi.fn(),
    setHighlight: vi.fn(),
    resolvePick: vi.fn(() => null as unknown),
    resolveRaycast: vi.fn(() => null as unknown),
    triangleCount: vi.fn(() => triangles),
    heightOffset: vi.fn(() => 0),
    getBoundsGeodetic: vi.fn(() => ({
      west: 4.35,
      south: 52,
      east: 4.36,
      north: 52.01,
      minHeight: 0,
      maxHeight: 20,
    })),
    delete: vi.fn(),
  };
}

/**
 * An `StreamLayerHandle` stub: the `InteractionHandle` members plus the
 * event subscriptions and the per-layer setters the viewport drives.
 * `triangles` is mutable so a test can simulate cells arriving.
 */
function makeFakeStreamHandle(
  options: {
    id?: string;
    triangles?: number;
    pick?: Selection | null;
    queryRegion?: QueryRegion | null;
    resident?: {
      objects: Record<
        string,
        { id: string; bbox: number[]; children: string[] }
      >;
    };
  } = {},
) {
  const commitListeners = new Set<(version: number) => void>();
  const queryRegionListeners = new Set<(r: QueryRegion | null) => void>();
  const handle = {
    id: options.id ?? "S1",
    triangles: options.triangles ?? 0,
    setHighlight: vi.fn(),
    resolvePick: vi.fn(() => options.pick ?? null),
    // A REAL streaming handle answers with its winning cell's key, because its
    // indices are cell-scoped; the router must carry that back into
    // `resolvePick` or the pick resolves to nothing.
    resolveRaycast: vi.fn(() =>
      options.pick
        ? {
            objectIndex: 0,
            surfaceIndex: 0,
            distance: 5,
            cellKey: "4/7/9",
          }
        : null,
    ),
    getBoundsGeodetic: vi.fn(() => ({
      west: 4.36,
      south: 52.01,
      east: 4.37,
      north: 52.02,
      minHeight: 0,
      maxHeight: 30,
    })),
    /** The real handle's index-space -> geodetic converter, which is the ONLY
     *  thing that knows what a streamed bbox means (a metric EPSG for a
     *  projected source, bucket metres for a geographic one). */
    geodeticBoundsOf: vi.fn((_bbox: readonly number[]) => STUB_BOUNDS),
    /** What is resident right now. Zoom-to-selection reads the records' bboxes
     *  from here, because a stream's `layer.model` is a stub. */
    getResidentModel: vi.fn(() => options.resident ?? { objects: {} }),
    triangleCount: vi.fn(() => handle.triangles),
    /** The vertical-datum offset its cells were placed with — what the cursor
     *  readout subtracts to report the source file's own z. */
    heightOffset: vi.fn(() => 43.2),
    setRules: vi.fn(),
    setLod: vi.fn(),
    setVisible: vi.fn(),
    setCameraSync: vi.fn(),
    // Pushed by `syncStreamState` whenever the row's list differs from what the
    // memo last saw — including on a REPLACEMENT handle, whose memo is empty.
    setHiddenTypes: vi.fn(),
    // The real `StreamLayerHandle` gained this with the scene themes: the
    // viewport pushes the active theme's mesh style on the same beat as rules.
    setThemeStyle: vi.fn(),
    setAppearance: vi.fn(),
    setTemplateStyle: vi.fn(),
    delete: vi.fn(),
    onStatus: vi.fn(() => () => undefined),
    onLadder: vi.fn(() => () => undefined),
    onCommit: vi.fn((cb: (version: number) => void) => {
      commitListeners.add(cb);
      return () => {
        commitListeners.delete(cb);
      };
    }),
    /** Fire the handle's commit event, as a cell arrival would. */
    emitCommit(version: number) {
      act(() => {
        for (const cb of Array.from(commitListeners)) cb(version);
      });
    },
    commitListenerCount: () => commitListeners.size,
    /** The region the last dispatched fetch queried — the diagnostic seam.
     *  Mutable so a test can seed a region BEFORE the viewport subscribes,
     *  which is the "switch the toggle on mid-session" case. */
    queryRegion: options.queryRegion ?? null,
    lastQueryRegion: vi.fn(() => handle.queryRegion),
    onQueryRegion: vi.fn((cb: (r: QueryRegion | null) => void) => {
      queryRegionListeners.add(cb);
      return () => {
        queryRegionListeners.delete(cb);
      };
    }),
    /** Announce a new (or cleared) query region, as a settle would. */
    emitQueryRegion(region: QueryRegion | null) {
      handle.queryRegion = region;
      act(() => {
        for (const cb of Array.from(queryRegionListeners)) cb(region);
      });
    },
    queryRegionListenerCount: () => queryRegionListeners.size,
  };
  // The stream handle answers a raycast with the same Selection it would
  // resolve, so a pick routed to it lands in the selection store.
  handle.resolvePick.mockImplementation(() => options.pick ?? null);
  return handle;
}

type FakeStreamHandle = ReturnType<typeof makeFakeStreamHandle>;

/** Add a streaming layer to `layerStore` and register its handle in
 *  `streamStore`, exactly as `openStreamingLayer` does (layer first). */
function registerStreamingLayer(
  layerId: string,
  handle: FakeStreamHandle,
  patch: Partial<Layer> = {},
): void {
  useLayerStore.setState((s) => ({
    layers: [
      ...s.layers,
      makeLayer({ id: layerId, source: STREAMED_SOURCE, ...patch }),
    ],
  }));
  useStreamStore.getState().register(layerId, {
    handle,
    disposers: [],
    grid: { originX: 0, originY: 0, rootCell: 1000, maxLevel: 4 },
    header: { version: "1.0", featuresCount: 1, extent: [0, 0, 0, 1, 1, 1] },
    level: null,
    ladder: [],
    ladderVersion: 0,
    types: [],
    typesVersion: 0,
    status: "idle",
    message: null,
    version: 0,
  } as unknown as StreamState);
}

describe("NavaraViewport streaming wiring", () => {
  beforeEach(() => {
    addPlugin.mockClear();
    init.mockClear();
    init.mockImplementation(async () => {});
    dispose.mockClear();
    setCamera.mockClear();
    flyTo.mockClear();
    on.mockClear();
    off.mockClear();
    listeners.clear();
    getPickRay.mockClear();
    viewInstances.length = 0;
    addedMeshes.length = 0;
    flatPluginOptions.length = 0;
    flatPluginThrows = null;
    FlatCityBufPluginMock.mockClear();
    flatPluginInstance.remove.mockClear();
    flatPluginInstance.suppressSettleThenCommit.mockClear();
    flatPluginInstance.suppressSettleThenCommit.mockImplementation(
      async (fn: () => unknown) => fn(),
    );
    cityPluginInstance.getHandle.mockReset();
    cityPluginInstance.addCityModel.mockReset();
    cityPluginInstance.addCityModel.mockImplementation(
      (_model: unknown, opts: { id: string }) => makeStaticHandle(opts.id),
    );
    useLayerStore.setState({ layers: [] });
    useWorkspaceStore.setState({ activeLayerId: null });
    useStreamStore.setState({ streams: {} });
    useQueryRegionStore.setState({ regions: {} });
    // Geo records outlive the viewport in production, and so would they here:
    // one left behind would change what "an empty workspace" means for every
    // later case.
    useGeoLayerStore.setState({ layers: [] });
    // The fetch-box diagnostic is OFF by default; the cases that need it turn
    // it on explicitly, which is also what proves the gate works.
    useRenderDebugStore.getState().setStreamQueryBoxEnabled(false);
    useSelectionStore.setState({
      mode: "object",
      toolMode: "select",
      selections: [],
      hovered: null,
    });
  });

  afterEach(() => {
    pendingInitRelease?.();
    pendingInitRelease = null;
    cleanup();
    useLayerStore.setState({ layers: [] });
    useWorkspaceStore.setState({ activeLayerId: null });
    useStreamStore.setState({ streams: {} });
    useQueryRegionStore.setState({ regions: {} });
    useGeoLayerStore.setState({ layers: [] });
    useRenderDebugStore.getState().setStreamQueryBoxEnabled(false);
  });

  // -------------------------------------------------------------------------
  // Registration order (Step 4)
  // -------------------------------------------------------------------------

  it("registers the FlatCityBuf plugin BEFORE view.init(), as the engine requires", async () => {
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    expect(addPlugin).toHaveBeenCalledWith(flatPluginInstance);
    const pluginCallOrder = addPlugin.mock.invocationCallOrder[0]!;
    expect(pluginCallOrder).toBeLessThan(init.mock.invocationCallOrder[0]!);
  });

  it("passes [DefaultPlugin, CityJSONPlugin, CityStreamPlugin] to the session, ALL before init", async () => {
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    expect(addPlugin).toHaveBeenCalledTimes(3);
    expect(addPlugin.mock.calls.map((c) => c[0])).toEqual([
      defaultPluginInstance,
      cityPluginInstance,
      flatPluginInstance,
    ]);
    // The engine rejects addPlugin() after init(), so the LAST one still has
    // to precede it. This is the whole reason Task B8 takes an ordered list.
    expect(addPlugin.mock.invocationCallOrder[2]!).toBeLessThan(
      init.mock.invocationCallOrder[0]!,
    );
  });

  it("never calls view.addPlugin after init has resolved", async () => {
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    const afterInit = addPlugin.mock.invocationCallOrder.filter(
      (o) => o > init.mock.invocationCallOrder[0]!,
    );
    expect(afterInit).toEqual([]);
  });

  it("measures the viewport from the container it owns, not from the plugin", async () => {
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    const options = flatPluginOptions[0]!;
    expect(typeof options.getViewportSize).toBe("function");
    // jsdom lays nothing out, so the numbers are 0 — what matters is that the
    // seam exists and answers with the container's own dimensions.
    expect((options.getViewportSize as () => unknown)()).toEqual({
      width: 0,
      height: 0,
    });
  });

  // -------------------------------------------------------------------------
  // Publication + the open-before-ready race (Steps 4/5)
  // -------------------------------------------------------------------------

  it("publishes the live plugin for the app's open paths, and retracts it on unmount", async () => {
    const { unmount } = render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(getStreamPlugin()).toBe(flatPluginInstance));
    unmount();
    expect(getStreamPlugin()).toBeNull();
  });

  it("resolves the handle's `ready` promise only after view.init() settles", async () => {
    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);
    await waitFor(() => expect(ref.current).not.toBeNull());
    await expect(ref.current!.ready).resolves.toBeUndefined();
    expect(init).toHaveBeenCalled();
  });

  it("QUEUES a getStreamingPlugin() call made before the session resolves", async () => {
    // init never settles until we let it, mirroring a share link that opens a
    // stream during the first render. Registered for release in `afterEach`
    // too: the module-level engine slot serialises MOUNTS across the whole
    // file, so an init left pending by a failing assertion would hang every
    // test after this one rather than failing just this one.
    let resolveInit!: () => void;
    init.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          resolveInit = r;
          pendingInitRelease = r;
        }),
    );
    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);

    let settled = false;
    const pending = ref.current!.getStreamingPlugin().then((p) => {
      settled = true;
      return p;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await waitFor(() => expect(init).toHaveBeenCalled());
    await act(async () => {
      resolveInit();
      await Promise.resolve();
    });
    await expect(pending).resolves.toBe(flatPluginInstance);
  });

  it("answers a getStreamingPlugin() call made before StrictMode's remount", async () => {
    // The share link's path in a dev build: the handle is attached before the
    // engine effect runs, the call queues behind that mount's gate, and
    // StrictMode's simulated unmount rejects the gate and re-arms it. The call
    // must follow the live gate, not fail with "unmounted".
    let pending: Promise<unknown> | null = null;
    const capture = (handle: CitySceneHandle | null) => {
      if (handle && !pending) pending = handle.getStreamingPlugin();
    };
    render(
      <StrictMode>
        <NavaraViewport ref={capture} onTriangleCount={() => {}} />
      </StrictMode>,
    );
    expect(pending).not.toBeNull();
    await expect(pending).resolves.toBe(flatPluginInstance);
  });

  it("still rejects getStreamingPlugin() when the viewport really unmounts", async () => {
    let release!: () => void;
    init.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          release = r;
          pendingInitRelease = r;
        }),
    );
    const ref = createRef<CitySceneHandle>();
    const { unmount } = render(
      <NavaraViewport ref={ref} onTriangleCount={() => {}} />,
    );
    await waitFor(() => expect(init).toHaveBeenCalled());
    const pending = ref.current!.getStreamingPlugin();
    unmount();
    await expect(pending).rejects.toThrow(/unmounted before the 3D engine/);
    release();
  });

  it("rejects getStreamingPlugin() if the engine never comes up, instead of hanging", async () => {
    init.mockRejectedValueOnce(new Error("wasm boom"));
    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);
    await expect(ref.current!.getStreamingPlugin()).rejects.toThrow(
      "wasm boom",
    );
  });

  it("rejects getStreamingPlugin() when the plugin itself could not be built", async () => {
    // A build without streaming support: the static viewer must still come up,
    // and the failure must reach the caller that asked for a .fcb.
    flatPluginThrows = "no WebAssembly";
    const ref = createRef<CitySceneHandle>();
    const { queryByRole } = render(
      <NavaraViewport ref={ref} onTriangleCount={() => {}} />,
    );
    await waitFor(() => expect(ref.current).not.toBeNull());
    await expect(ref.current!.ready).resolves.toBeUndefined();
    expect(queryByRole("alert")).toBeNull();
    await expect(ref.current!.getStreamingPlugin()).rejects.toThrow(
      /no WebAssembly/,
    );
  });

  // -------------------------------------------------------------------------
  // Programmatic camera suppression (Step 5b)
  // -------------------------------------------------------------------------

  it("wraps a programmatic camera move in the streaming plugin's suppressSettleThenCommit", async () => {
    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    await ref.current!.ready;

    ref.current!.setCameraState({
      lng: 4.35,
      lat: 52,
      height: 500,
      heading: 0,
      pitch: -60,
      roll: 0,
    });
    expect(flatPluginInstance.suppressSettleThenCommit).toHaveBeenCalledTimes(
      1,
    );
    // The camera really moved — suppression must not swallow the call itself.
    expect(setCamera).toHaveBeenCalledTimes(1);
  });

  it("routes fitAll, fitLayer and alignView through suppressSettleThenCommit too", async () => {
    useLayerStore.setState({ layers: [makeLayer({ id: "a" })] });
    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);
    await waitFor(() =>
      expect(cityPluginInstance.addCityModel).toHaveBeenCalledTimes(1),
    );
    // The automatic fit for the newly added layer already went through it.
    await waitFor(() => expect(setCamera).toHaveBeenCalled());
    flatPluginInstance.suppressSettleThenCommit.mockClear();

    act(() => ref.current!.fitAll());
    act(() => ref.current!.fitLayer("a"));
    act(() => ref.current!.alignView("top"));
    expect(flatPluginInstance.suppressSettleThenCommit).toHaveBeenCalledTimes(
      3,
    );
    expect(flyTo).toHaveBeenCalledTimes(2); // fitAll + fitLayer
    expect(setCamera).toHaveBeenCalledTimes(2); // auto-fit + alignView
  });

  it("reports a camera move that throws inside the suppression window instead of leaving an unhandled rejection", async () => {
    // The plugin runs the move inside its own promise, so a throwing
    // `setCamera` surfaces as the rejection of a promise the fire-and-forget
    // caller never awaits. Without the `.catch` this is an unhandled rejection
    // with no stack pointing at the viewport (Task C13 fold-in).
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const boom = new Error("camera is not ready");
    setCamera.mockImplementationOnce(() => {
      throw boom;
    });

    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    await ref.current!.ready;

    expect(() =>
      ref.current!.setCameraState({
        lng: 4.35,
        lat: 52,
        height: 500,
        heading: 0,
        pitch: -60,
        roll: 0,
      }),
    ).not.toThrow();

    await waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining("settle-suppression window"),
        boom,
      ),
    );
    consoleError.mockRestore();
  });

  it("moves the camera directly when no streaming plugin is present, without awaiting anything", async () => {
    // Simulates a static-only build: the ref never gets a plugin.
    flatPluginThrows = "not configured";
    useLayerStore.setState({ layers: [makeLayer({ id: "a" })] });
    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);
    await waitFor(() =>
      expect(cityPluginInstance.addCityModel).toHaveBeenCalledTimes(1),
    );
    act(() => ref.current!.alignView("top"));
    expect(setCamera).toHaveBeenCalled();
    expect(flatPluginInstance.suppressSettleThenCommit).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // The interaction registry (Step 6)
  // -------------------------------------------------------------------------

  it("counts a streaming layer's triangles, so an FCB-only workspace is not reported as 0", async () => {
    const onTriangleCount = vi.fn();
    const streamHandle = makeFakeStreamHandle({ triangles: 1234 });
    registerStreamingLayer("S1", streamHandle);
    render(<NavaraViewport onTriangleCount={onTriangleCount} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    await waitFor(() => expect(onTriangleCount).toHaveBeenLastCalledWith(1234));
  });

  it("re-counts and re-highlights when the stream commits new cells", async () => {
    const onTriangleCount = vi.fn();
    const streamHandle = makeFakeStreamHandle({ triangles: 10 });
    registerStreamingLayer("S1", streamHandle);
    render(<NavaraViewport onTriangleCount={onTriangleCount} />);
    await waitFor(() => expect(onTriangleCount).toHaveBeenLastCalledWith(10));
    streamHandle.setHighlight.mockClear();

    streamHandle.triangles = 99;
    streamHandle.emitCommit(1);
    await waitFor(() => expect(onTriangleCount).toHaveBeenLastCalledWith(99));
    // A cell that arrives while something is selected must not render
    // unhighlighted: the viewport re-pushes the current selection.
    expect(streamHandle.setHighlight).toHaveBeenCalled();
  });

  it("keeps the commit subscription alive across an unrelated layer change", async () => {
    // A re-run of the reconciliation effect unsubscribes the previous run's
    // listeners; if it only re-subscribes handles it considers NEW, the
    // triangle readout goes deaf after the first rule edit.
    const onTriangleCount = vi.fn();
    const streamHandle = makeFakeStreamHandle({ triangles: 10 });
    registerStreamingLayer("S1", streamHandle);
    render(<NavaraViewport onTriangleCount={onTriangleCount} />);
    await waitFor(() => expect(onTriangleCount).toHaveBeenLastCalledWith(10));

    act(() => {
      useLayerStore.setState((s) => ({
        layers: [...s.layers, makeLayer({ id: "static" })],
      }));
    });
    await waitFor(() =>
      expect(cityPluginInstance.addCityModel).toHaveBeenCalled(),
    );

    streamHandle.triangles = 77;
    streamHandle.emitCommit(2);
    // 77 streamed + 10 from the static layer.
    await waitFor(() => expect(onTriangleCount).toHaveBeenLastCalledWith(87));
    // Exactly one listener, not one per effect run.
    expect(streamHandle.commitListenerCount()).toBe(1);
  });

  // -------------------------------------------------------------------------
  // A REPLACEMENT handle (ruling R-E′): a family toggle reopens the stream under
  // the same layer id, so the reconciler sees a new handle where an old one was.
  // -------------------------------------------------------------------------

  /** Re-register `layerId` with a fresh handle, exactly as
   *  `reopenStreamingLayer` does: same row, new handle, higher generation. */
  function replaceStreamHandle(
    layerId: string,
    handle: FakeStreamHandle,
    generation: number,
  ): void {
    useStreamStore.getState().unregister(layerId);
    useStreamStore.getState().register(layerId, {
      handle,
      disposers: [],
      grid: { originX: 0, originY: 0, rootCell: 1000, maxLevel: 4 },
      header: { version: "1.0", featuresCount: 1, extent: [0, 0, 0, 1, 1, 1] },
      level: null,
      ladder: [],
      ladderVersion: 0,
      types: [],
      typesVersion: 0,
      status: "idle",
      message: null,
      version: 0,
      generation,
    } as unknown as StreamState);
  }

  it("re-seeds rules, LoD, visibility and hidden types on a REPLACEMENT handle", async () => {
    const first = makeFakeStreamHandle({ triangles: 10 });
    registerStreamingLayer("S1", first, { hiddenTypes: ["Bridge"] });
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(first.setRules).toHaveBeenCalled());

    const second = makeFakeStreamHandle({ triangles: 20 });
    act(() => replaceStreamHandle("S1", second, 1));

    // The memo is keyed on the HANDLE, so a replacement is seeded from scratch:
    // a reopened stream that inherited nothing would bake its first cells
    // unstyled and render the types the user had hidden.
    await waitFor(() => expect(second.setRules).toHaveBeenCalled());
    expect(second.setLod).toHaveBeenCalled();
    expect(second.setVisible).toHaveBeenCalled();
    expect(second.setHiddenTypes).toHaveBeenCalledWith(["Bridge"]);
    // And the new handle drives the readout, with exactly one subscription.
    expect(second.commitListenerCount()).toBe(1);
    second.triangles = 55;
    second.emitCommit(1);
  });

  it("does NOT fit the camera when the sole layer's handle is replaced", async () => {
    const first = makeFakeStreamHandle({ triangles: 10 });
    registerStreamingLayer("S1", first);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    // The first open of an empty workspace earns its one fit.
    await waitFor(() => expect(first.onCommit).toHaveBeenCalled());
    const fitsAfterOpen = flyTo.mock.calls.length + setCamera.mock.calls.length;
    expect(fitsAfterOpen).toBeGreaterThan(0);

    const second = makeFakeStreamHandle({ triangles: 20 });
    act(() => replaceStreamHandle("S1", second, 1));
    await waitFor(() => expect(second.onCommit).toHaveBeenCalled());

    // A reopen must leave the camera exactly where the user put it.
    expect(flyTo.mock.calls.length + setCamera.mock.calls.length).toBe(
      fitsAfterOpen,
    );
  });

  it("routes a pick to the streaming handle, not only to static layers", async () => {
    const streamHandle = makeFakeStreamHandle({
      pick: {
        kind: "surface",
        layerId: "S1",
        objectId: "B4",
        surfaceIndex: 2,
      },
    });
    registerStreamingLayer("S1", streamHandle);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() =>
      expect(on.mock.calls.some((c) => c[0] === "click")).toBe(true),
    );
    emitViewEvent("pointerdown", mouse(100, 100));
    emitViewEvent("click", mouse(100, 100));
    await waitFor(() =>
      expect(useSelectionStore.getState().selections[0]?.objectId).toBe("B4"),
    );
    // The full round trip: the router raycast the streaming handle and handed
    // the winning hit back WITH its cell key, which is the only thing that
    // makes the cell-scoped indices interpretable.
    expect(streamHandle.resolveRaycast).toHaveBeenCalled();
    expect(streamHandle.resolvePick).toHaveBeenLastCalledWith({
      layerId: "S1",
      properties: {
        layerId: "S1",
        objectIndex: 0,
        surfaceIndex: 0,
        cellKey: "4/7/9",
      },
    });
  });

  it("frames a streaming layer with fitAll, so an FCB-only workspace can be fitted", async () => {
    const streamHandle = makeFakeStreamHandle({ triangles: 10 });
    registerStreamingLayer("S1", streamHandle);
    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);
    // Wait for the handle to be IN the interaction registry, not merely for
    // `init()` to have been called. `init` resolving is several microtasks
    // short of the reconciliation effect that registers a streaming handle,
    // so waiting on it raced the thing this test is about: any change to the
    // work between the two — even synchronous work — flipped it.
    // `onCommit` is subscribed by that effect, so it IS the registration.
    await waitFor(() => expect(streamHandle.onCommit).toHaveBeenCalled());
    flyTo.mockClear();
    act(() => ref.current!.fitAll());
    expect(streamHandle.getBoundsGeodetic).toHaveBeenCalled();
    expect(flyTo).toHaveBeenCalledTimes(1);
  });

  it("frames a selected object of a streaming layer through the HANDLE, not the layer's CRS", async () => {
    // A resident record's bbox is in the layer's INDEX space, which for a
    // geographic (EPSG:6697) stream is bucket metres — not degrees, and not the
    // CRS `layer.model.metadata.referenceSystem` names. Reprojecting it through
    // that CRS read metres as degrees; worse, proj4 has no definition for 6697,
    // so zoom-to-selection was a SILENT no-op for exactly the layers this
    // milestone is about. The handle owns the transform, so it answers.
    const streamHandle = makeFakeStreamHandle({
      triangles: 10,
      resident: {
        objects: {
          b1: { id: "b1", bbox: [120, -80, 0, 160, -40, 18], children: [] },
        },
      },
    });
    registerStreamingLayer("S1", streamHandle, {
      // A geographic source's provenance CRS, as `openStreamingLayer` copies it
      // out of the stream header.
      model: {
        ...makeModel(),
        metadata: {
          referenceSystem: "https://www.opengis.net/def/crs/EPSG/0/6697",
        },
      } as unknown as CityModel,
    });
    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);
    await waitFor(() => expect(streamHandle.onCommit).toHaveBeenCalled());
    flyTo.mockClear();

    act(() => ref.current!.fitObjects("S1", ["b1"]));

    expect(streamHandle.geodeticBoundsOf).toHaveBeenCalledWith([
      120, -80, 0, 160, -40, 18,
    ]);
    // Framed off exactly the bounds the handle reported — Yokohama, not a
    // point 120 m east of the null island a 6697 reprojection would have found.
    expect(flyTo).toHaveBeenCalledTimes(1);
    expect(flyTo).toHaveBeenCalledWith(cameraForBounds(STUB_BOUNDS));
  });

  it("does not double-count the geoid offset when framing a selected object", async () => {
    // `geodeticBoundsOf` already raises its heights by the layer's offset — the
    // bounds it returns are where the geometry is DRAWN. Adding the offset
    // again on top put the camera a geoid undulation too high (43 m over Delft,
    // 37 m over Yokohama) for every zoom-to-selection.
    const expected = cameraForBounds(STUB_BOUNDS);
    const streamHandle = makeFakeStreamHandle({
      triangles: 10,
      resident: {
        objects: {
          b1: { id: "b1", bbox: [120, -80, 0, 160, -40, 18], children: [] },
        },
      },
    });
    registerStreamingLayer("S1", streamHandle);
    const ref = createRef<CitySceneHandle>();
    render(<NavaraViewport ref={ref} onTriangleCount={() => {}} />);
    await waitFor(() => expect(streamHandle.onCommit).toHaveBeenCalled());
    flyTo.mockClear();

    act(() => ref.current!.fitObjects("S1", ["b1"]));

    // Exactly the framing of the bounds the handle reported — the stub's
    // `heightOffset()` of 43.2 is nowhere in it.
    const target = flyTo.mock.calls[0]![0] as { height: number };
    expect(target.height).toBeCloseTo(expected.height, 9);
  });

  it("fits a newly opened streaming layer once, and does not re-fit on an unrelated change", async () => {
    // A streaming layer only fetches cells once the camera is close enough for
    // the cover to fit the budget, so without this a `.fcb` opened as the FIRST
    // layer sits on a whole-globe camera reporting "Zoom in to load features"
    // with nothing on screen to aim at (found by Task C14's browser smoke).
    const streamHandle = makeFakeStreamHandle({ triangles: 10 });
    registerStreamingLayer("S1", streamHandle);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(setCamera).toHaveBeenCalledTimes(1));
    expect(flyTo).not.toHaveBeenCalled();
    expect(streamHandle.getBoundsGeodetic).toHaveBeenCalled();
    // Through `suppressSettleThenCommit`, so the fit does not fetch along its
    // flight path AND does not leave its destination empty — without the
    // trailing commit the user has to nudge the camera before a single cell
    // arrives (M7.5 smoke).
    expect(flatPluginInstance.suppressSettleThenCommit).toHaveBeenCalledTimes(
      1,
    );

    // A visibility toggle must not yank the camera back.
    act(() =>
      useLayerStore.setState((s) => ({
        layers: s.layers.map((l) => ({ ...l, visible: false })),
      })),
    );
    await waitFor(() => expect(streamHandle.setVisible).toHaveBeenCalled());
    expect(setCamera).toHaveBeenCalledTimes(1);
  });

  // Task 6 (M12.1), streaming half. "Only the first layer of an empty
  // workspace fits" is a rule about LAYERS, not about formats: a `.fcb` opened
  // beside a CityJSON model the user is already looking at must not fly the
  // camera off to its header extent either.
  it("does not fit when a streaming layer joins a workspace that already has a static layer", async () => {
    useLayerStore.setState({ layers: [makeLayer({ id: "a" })] });
    render(<NavaraViewport onTriangleCount={() => {}} />);
    // The static layer's own fit — the one the workspace was entitled to.
    await waitFor(() => expect(setCamera).toHaveBeenCalledTimes(1));

    const streamHandle = makeFakeStreamHandle({ triangles: 10 });
    act(() => registerStreamingLayer("S1", streamHandle));

    // The stream really did register (`onCommit` is subscribed by exactly the
    // effect under test), and the camera still stayed put.
    await waitFor(() => expect(streamHandle.onCommit).toHaveBeenCalled());
    expect(setCamera).toHaveBeenCalledTimes(1);
    // Nothing flew, so nothing went through the settle bracket either — the
    // one call is the static layer's own fit from before the stream landed.
    expect(flatPluginInstance.suppressSettleThenCommit).toHaveBeenCalledTimes(
      1,
    );
  });

  // DELETED (Task 22, M12.2): "fits the first stream of a scene even when geo
  // rows outlived the last one". It pinned the geo term's ABSENCE from the
  // stream predicate, on the grounds that a geo row could only ever be a
  // leftover from a scene that had already been closed — the viewport used to
  // unmount the moment the last CITY layer went (App mounted it on
  // `hasLayers`), so a mounted geo-only workspace was unreachable. It is
  // reachable now: `hasWorkspace` puts a geo-only workspace in the viewer, the
  // user frames it, and a `.fcb` opened next must not fly away from it. The
  // case the deleted test defended cannot arise any more, and the case it
  // broke is the one below.
  it("does not fit when a stream joins a geo-only workspace", async () => {
    // The engine mock here has no `addSource`, so the pair build fails and is
    // caught by `geoLayerSync` (it logs and carries on). Irrelevant to the
    // fit — what is under test is the STORE row — but the log is muted so the
    // suite stays readable.
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      useGeoLayerStore.getState().addGeoLayer({
        name: "overlay",
        kind: "raster-xyz",
        config: { urlTemplate: "https://tile.example/{z}/{x}/{y}.png" },
      });
      const streamHandle = makeFakeStreamHandle({ triangles: 10 });
      registerStreamingLayer("S1", streamHandle);
      render(<NavaraViewport onTriangleCount={() => {}} />);

      // The stream really did register — `onCommit` is subscribed by exactly
      // the effect under test — and the camera stayed on the view the user
      // arranged around their overlay.
      await waitFor(() => expect(streamHandle.onCommit).toHaveBeenCalled());
      expect(flyTo).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("does not fit when a stream joins a static row whose handle has not registered yet", async () => {
    // The registry-based predicate this replaced read "no live handles and no
    // streams" as "empty workspace" — but a static layer that has not reached
    // `liveRef` yet (its add is still in flight, or the engine refused it) is
    // a ROW the user can already see in the layer list, and a workspace with a
    // row in it is not empty. Here the city plugin refuses the add, so
    // `liveRef` stays empty for good and the two predicates disagree for as
    // long as the test runs.
    cityPluginInstance.addCityModel.mockImplementation(() => {
      throw new Error("no reference system");
    });
    useLayerStore.setState({ layers: [makeLayer({ id: "a" })] });
    const onTriangleCount = vi.fn();
    render(
      <NavaraViewport
        onTriangleCount={onTriangleCount}
        onLayerError={() => {}}
      />,
    );
    // The sync effect's own footprint: it runs to the end of every pass, past
    // the `engineReady` gate. The static layer earned no fit (it never became
    // a handle), which is what leaves the camera untouched below.
    await waitFor(() => expect(onTriangleCount).toHaveBeenCalled());
    expect(flyTo).not.toHaveBeenCalled();

    const streamHandle = makeFakeStreamHandle({ triangles: 10 });
    act(() => registerStreamingLayer("S1", streamHandle));

    await waitFor(() => expect(streamHandle.onCommit).toHaveBeenCalled());
    expect(flyTo).not.toHaveBeenCalled();
  });

  it("pushes the selection to a streaming handle, hidden or not", async () => {
    const streamHandle = makeFakeStreamHandle();
    registerStreamingLayer("S1", streamHandle, { visible: false });
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    streamHandle.setHighlight.mockClear();

    const sel: Selection = { kind: "object", layerId: "S1", objectId: "B1" };
    act(() => useSelectionStore.setState({ selections: [sel] }));
    await waitFor(() =>
      expect(streamHandle.setHighlight).toHaveBeenCalledWith([sel], undefined),
    );
  });

  // -------------------------------------------------------------------------
  // Per-stream rules / LoD / visibility (Step 8)
  // -------------------------------------------------------------------------

  it("pushes rules to the streaming handle as DATA, never a style evaluator", async () => {
    const rules: Rule[] = [
      {
        id: "r1",
        name: "all roofs",
        color: "#4ec84e",
        conditions: [],
        logic: "AND",
        enabled: true,
      },
    ];
    const streamHandle = makeFakeStreamHandle();
    registerStreamingLayer("S1", streamHandle);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    streamHandle.setRules.mockClear();

    act(() => {
      useLayerStore.setState((s) => ({
        layers: s.layers.map((l) =>
          // The MODE is what makes rules paint now; the array alone is inert.
          l.id === "S1" ? { ...l, rules, colorBy: "rules" as const } : l,
        ),
      }));
    });
    await waitFor(() =>
      expect(streamHandle.setRules).toHaveBeenLastCalledWith(
        expect.anything(),
        true,
        null,
      ),
    );
    const calls = streamHandle.setRules.mock.calls;
    const [pushed] = calls[calls.length - 1]! as [ReadonlyArray<Rule>, boolean];
    // The user's rule, then the trailing unmatched catch-all — the EFFECTIVE
    // list, still plain data, still never a compiled evaluator.
    expect(pushed[0]).toBe(rules[0]);
    expect(pushed).toHaveLength(2);
    expect(pushed[1]!.color).toMatch(/^#[0-9a-f]{6}$/i);
    // An unrelated store change must not re-push: every push re-bakes every
    // resident cell in the worker.
    streamHandle.setRules.mockClear();
    act(() => useSelectionStore.setState({ hovered: null }));
    act(() => {
      useLayerStore.setState((s) => ({
        layers: s.layers.map((l) =>
          l.id === "S1" ? { ...l, visible: false } : l,
        ),
      }));
    });
    await waitFor(() =>
      expect(streamHandle.setVisible).toHaveBeenCalledWith(false),
    );
    expect(streamHandle.setRules).not.toHaveBeenCalled();
  });

  it("pushes the LoD selection to the streaming handle when it changes", async () => {
    const streamHandle = makeFakeStreamHandle();
    registerStreamingLayer("S1", streamHandle);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());
    streamHandle.setLod.mockClear();

    act(() => {
      useLayerStore.getState().setLodMode("S1", "manual");
      useLayerStore.getState().setLayerLod("S1", "1.2");
    });
    await waitFor(() =>
      expect(streamHandle.setLod).toHaveBeenLastCalledWith("manual", "1.2"),
    );
    streamHandle.setLod.mockClear();
    // Unchanged LoD, unrelated edit: no re-push.
    act(() => {
      useLayerStore.setState((s) => ({
        layers: s.layers.map((l) => (l.id === "S1" ? { ...l, name: "x" } : l)),
      }));
    });
    await waitFor(() => expect(streamHandle.setLod).not.toHaveBeenCalled());
  });

  // -------------------------------------------------------------------------
  // The streaming fetch-box diagnostic
  // -------------------------------------------------------------------------

  it("draws NOTHING and subscribes to nothing while the diagnostic is off", async () => {
    const streamHandle = makeFakeStreamHandle({ queryRegion: REGION });
    registerStreamingLayer("S1", streamHandle);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());

    expect(addedMeshes).toEqual([]);
    expect(streamHandle.queryRegionListenerCount()).toBe(0);
    expect(useQueryRegionStore.getState().regions).toEqual({});
  });

  it("draws the region already known when the diagnostic is switched on mid-session", async () => {
    const streamHandle = makeFakeStreamHandle({ queryRegion: REGION });
    registerStreamingLayer("S1", streamHandle);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());

    act(() => useRenderDebugStore.getState().setStreamQueryBoxEnabled(true));

    // The CURRENT box, not a blank overlay waiting for the next camera move.
    await waitFor(() => expect(addedMeshes).toHaveLength(1));
    const config = addedMeshes[0]!.config as {
      smoothLines: {
        closed: boolean;
        tension: number;
        points: Array<{ lng: number; lat: number; height: number }>;
      };
    };
    expect(config.smoothLines.closed).toBe(true);
    // Straight edges, not a spline bulging out at every corner.
    expect(config.smoothLines.tension).toBe(0);
    expect(config.smoothLines.points).toHaveLength(REGION.ring.length);
    expect(config.smoothLines.points[0]).toEqual({
      lng: REGION.ring[0]![0],
      lat: REGION.ring[0]![1],
      // The layer's own ground plane, lifted clear of the terrain it
      // z-fights with.
      height: REGION.heightM + 2,
    });
    expect(useQueryRegionStore.getState().regions.S1).toBe(REGION);
  });

  it("replaces the outline on every new query region the handle announces", async () => {
    const streamHandle = makeFakeStreamHandle({ queryRegion: REGION });
    registerStreamingLayer("S1", streamHandle);
    useRenderDebugStore.getState().setStreamQueryBoxEnabled(true);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(addedMeshes).toHaveLength(1));

    const moved: QueryRegion = { ...REGION, bbox: [100, 200, 400, 600] };
    streamHandle.emitQueryRegion(moved);

    await waitFor(() => expect(addedMeshes).toHaveLength(2));
    // The previous box is GONE, not stacked under the new one — otherwise a
    // pan leaves a trail of every viewport the user has visited.
    expect(addedMeshes[0]!.deleted).toBe(true);
    expect(addedMeshes[1]!.deleted).toBe(false);
    expect(useQueryRegionStore.getState().regions.S1).toBe(moved);
  });

  it("takes the outline and the readout away when the handle reports no region", async () => {
    const streamHandle = makeFakeStreamHandle({ queryRegion: REGION });
    registerStreamingLayer("S1", streamHandle);
    useRenderDebugStore.getState().setStreamQueryBoxEnabled(true);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(addedMeshes).toHaveLength(1));

    // What `StreamLayerHandle.delete()` announces.
    streamHandle.emitQueryRegion(null);

    await waitFor(() => expect(addedMeshes[0]!.deleted).toBe(true));
    expect(addedMeshes).toHaveLength(1);
    expect(useQueryRegionStore.getState().regions).toEqual({});
  });

  it("removes the outline, unsubscribes and clears the readout when the toggle goes off", async () => {
    const streamHandle = makeFakeStreamHandle({ queryRegion: REGION });
    registerStreamingLayer("S1", streamHandle);
    useRenderDebugStore.getState().setStreamQueryBoxEnabled(true);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(addedMeshes).toHaveLength(1));
    expect(streamHandle.queryRegionListenerCount()).toBe(1);

    act(() => useRenderDebugStore.getState().setStreamQueryBoxEnabled(false));

    await waitFor(() => expect(addedMeshes[0]!.deleted).toBe(true));
    expect(streamHandle.queryRegionListenerCount()).toBe(0);
    expect(useQueryRegionStore.getState().regions).toEqual({});
  });

  it("removes the outline when the streaming layer leaves the store", async () => {
    const streamHandle = makeFakeStreamHandle({ queryRegion: REGION });
    registerStreamingLayer("S1", streamHandle);
    useRenderDebugStore.getState().setStreamQueryBoxEnabled(true);
    render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(addedMeshes).toHaveLength(1));

    act(() => useLayerStore.getState().removeLayer("S1"));

    await waitFor(() => expect(addedMeshes[0]!.deleted).toBe(true));
    expect(useQueryRegionStore.getState().regions).toEqual({});
  });

  // -------------------------------------------------------------------------
  // Teardown (Step 7 + the C12 carry-forward)
  // -------------------------------------------------------------------------

  it("removes a streaming layer's plugin state when the layer leaves the store", async () => {
    const streamHandle = makeFakeStreamHandle({ triangles: 50 });
    registerStreamingLayer("S1", streamHandle);
    const onTriangleCount = vi.fn();
    render(<NavaraViewport onTriangleCount={onTriangleCount} />);
    await waitFor(() => expect(onTriangleCount).toHaveBeenLastCalledWith(50));

    act(() => useLayerStore.getState().removeLayer("S1"));

    await waitFor(() =>
      expect(flatPluginInstance.remove).toHaveBeenCalledWith("S1"),
    );
    expect(useStreamStore.getState().get("S1")).toBeUndefined();
    // Dropped from the interaction registry too, or fit/pick/triangles would
    // keep reading a deleted handle.
    await waitFor(() => expect(onTriangleCount).toHaveBeenLastCalledWith(0));
  });

  it("clears the streams map when the engine goes away", async () => {
    const streamHandle = makeFakeStreamHandle({ triangles: 50 });
    registerStreamingLayer("S1", streamHandle);
    const { unmount } = render(<NavaraViewport onTriangleCount={() => {}} />);
    await waitFor(() => expect(init).toHaveBeenCalled());

    unmount();
    // The plugin dies with the view, so its handles do too: leaving the store
    // entry behind would leave the UI showing a dead handle.
    expect(useStreamStore.getState().get("S1")).toBeUndefined();
    expect(getStreamPlugin()).toBeNull();
  });
});
