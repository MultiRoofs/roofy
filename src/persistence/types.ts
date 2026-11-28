import { normalizeSelectedLods } from "../features/layers/selectedLods";
import { normalizeTemplateStyle } from "../features/layers/templateStyle";
import {
  normalizeTablePresentation,
  type TablePresentation,
} from "../features/query/tablePresentation";
import {
  normalizeAttributeOrders,
  type AttributeOrders,
} from "../features/attributes/attributeOrder";
/**
 * Persistence layer interfaces.
 *
 * These define the contracts for saving and restoring workspace state.
 * v1 uses LocalStorage; the interfaces allow future server-backed or
 * Tauri-native implementations without changing feature-level code.
 */

import {
  isSupportedCityModelEncoding,
  type AppearanceTheme,
  type CityModelEncoding,
  type TemplateStyle,
} from "@cityjson/navara-core";
import type { Rule } from "../features/rules/types";
import {
  normalizeColorBy,
  type ColorBy,
  type LayerStyleExpression,
} from "../features/rules/colorBy";
import type { PickMode } from "../domain/selection/types";
import type { ViewMode } from "../features/viewMode/viewModeStore";
import type { SceneTheme } from "../features/sceneTheme/sceneThemeStore";
import type {
  GeoLayer,
  GeoLayerInput,
  GeoLayerKind,
} from "../features/geoLayers/geoLayerStore";
import {
  normalizeGeoLayerStyle,
  type GeoLayerStyle,
} from "../features/geoLayers/geoLayerStyle";

// ---------------------------------------------------------------------------
// Model reference — how a snapshot refers to the loaded city model
// ---------------------------------------------------------------------------

export interface UrlModelRef {
  readonly type: "url";
  readonly url: string;
  /**
   * The format the layer was opened as — detected, or the user's correction.
   *
   * Restored as the format, so a CityJSONSeq served as `.json` that the user
   * corrected once does not come back as a failed CityJSON parse. OPTIONAL,
   * and the snapshot version stays: a reference saved without it restores by
   * detection, which is what it was opened by. Validated by
   * {@link normalizeModelRef}.
   */
  readonly encoding?: CityModelEncoding;
}

export interface FileModelRef {
  readonly type: "file";
  readonly fileName: string;
  /** As {@link UrlModelRef.encoding}; carried into the re-link. */
  readonly encoding?: CityModelEncoding;
}

export type CityModelReference = UrlModelRef | FileModelRef;

/**
 * A saved reference, validated: `null` when it is no reference at all, and
 * without its `encoding` when that names no format this build knows (a
 * hand-edited document, or one written by a build with a format this one
 * lacks — the restore then detects, rather than refusing the layer).
 */
export function normalizeModelRef(value: unknown): CityModelReference | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as {
    type?: unknown;
    url?: unknown;
    fileName?: unknown;
    encoding?: unknown;
  };
  const encoding =
    typeof raw.encoding === "string" &&
    isSupportedCityModelEncoding(raw.encoding)
      ? { encoding: raw.encoding }
      : {};
  if (raw.type === "url" && typeof raw.url === "string" && raw.url !== "") {
    return { type: "url", url: raw.url, ...encoding };
  }
  if (raw.type === "file" && typeof raw.fileName === "string") {
    return { type: "file", fileName: raw.fileName, ...encoding };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Per-layer snapshot data
// ---------------------------------------------------------------------------

/**
 * How a streaming layer's `.fcb` source was opened, captured alongside
 * `modelRef` so a restore can tell it apart from a plain (non-streaming)
 * layer sharing the same `CityModelReference` shape. A `"file"` source
 * cannot be reopened on restore — there is no persisted Blob — see
 * `normalizeLayers`'s `unavailable` flag below.
 */
export type StreamSourceSnapshot =
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "file"; readonly fileName: string };

/**
 * Which object families a streamed CityParquet layer had open, and which one its
 * table panel was showing (ruling S4, snapshot v5).
 *
 * The KEYS the family store uses (`LayerFamily.key`, disambiguated), which are
 * the manifest's own asset keys for every package seen so far. They are not
 * trusted on the way back in: a repackaged source may no longer have them, so the
 * restore validates them against the families it actually resolved and falls back
 * to the R-D default rather than opening nothing.
 */
export interface LayerFamiliesSnapshot {
  readonly enabled: ReadonlyArray<string>;
  /** The family the table panel was on, or `null` for "whichever opens". */
  readonly active: string | null;
}

/**
 * A saved family choice, validated — or `undefined` when there is nothing
 * usable in it.
 *
 * Validated rather than cast for the reason every other normaliser here is: this
 * value comes from localStorage or a URL hash, so a hand-edited document must
 * read as "no choice" (the default) and never as a set of keys that are not
 * strings.
 */
export function normalizeFamiliesSnapshot(
  value: unknown,
): LayerFamiliesSnapshot | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as { enabled?: unknown; active?: unknown };
  if (!Array.isArray(raw.enabled)) return undefined;
  const enabled = raw.enabled.filter(
    (key): key is string => typeof key === "string" && key !== "",
  );
  if (enabled.length !== raw.enabled.length) return undefined;
  if (enabled.length === 0) return undefined;
  const active =
    typeof raw.active === "string" && raw.active !== "" ? raw.active : null;
  return { enabled, active };
}

export interface LayerSnapshot {
  readonly name: string;
  readonly modelRef: CityModelReference;
  /**
   * The USER's rules, never the effective list — the catch-alls that carry the
   * single and unmatched colours are derived from {@link colorBy} and would be
   * the same fact written twice.
   */
  readonly rules: ReadonlyArray<Rule>;
  /**
   * Written as `colorBy === "rules"` since 12.3, and read back ONLY when
   * {@link colorBy} is absent — which is exactly what an older document is.
   * Kept required so a v4 document written by this build is still readable by
   * one that predates the mode.
   */
  readonly rulesEnabled: boolean;
  /**
   * What the layer's roofs are coloured by, and the two colours the modes that
   * need them use.
   *
   * OPTIONAL, and the version stays "4", on exactly the terms `appearance` and
   * `style` set: absent means the derived default (`rulesEnabled &&
   * rules.length > 0 ? "rules" : "surface"`), which is the rendering an older
   * document was saved from. Both colours are written even when they equal the
   * current defaults — a saved workspace should keep the colours it was saved
   * with if a future build retunes `cityColors`. Validated on the way back in
   * by `normalizeLayers` (enum, `#rrggbb`).
   */
  readonly colorBy?: ColorBy;
  readonly singleColor?: string;
  readonly unmatchedColor?: string;
  /** The colour expression "Color by expression" draws with. Written only
   *  when the layer has one (in any mode: it is kept while another is
   *  active); absent reads as none. Optional, so the version stays. */
  readonly styleExpression?: LayerStyleExpression;
  readonly visible: boolean;
  readonly selectedLod?: string | null;
  readonly selectedLods?: readonly string[];
  /** Defaults to "auto" on restore (via `normalizeLayers`) when absent from
   *  a saved snapshot. */
  readonly lodMode?: "auto" | "manual";
  /** First-level object groups hidden in this layer, defaulted to `[]` on
   *  restore (via `normalizeLayers`) when absent. The layer's
   *  `availableObjectTypes` is NOT saved: it is derived from the model on
   *  load, and rediscovered cell by cell for a streaming layer. */
  readonly hiddenTypes?: readonly string[];
  readonly attributeOrders?: AttributeOrders;
  readonly tablePresentation?: TablePresentation;
  /** The appearance theme drawn (texture or material), `null` for plain
   *  colours. Absent in older snapshots — restore then picks the model's
   *  load default, exactly like a fresh load. Additive; version stays "3". */
  readonly appearance?: AppearanceTheme | null;
  /** How placed implicit-geometry templates are coloured. Written only when
   *  "instance"; absent reads as "surface". Optional, so the version stays. */
  readonly templateStyle?: TemplateStyle;
  /** Present only for a streaming layer. */
  readonly stream?: StreamSourceSnapshot;
  /**
   * v5: the object families this layer had open and the one its table showed.
   *
   * Present only for a streamed CityParquet package. Absent means the R-D
   * default — Building alone, or every family when the package has no building
   * table — which is what every build before v5 did.
   */
  readonly families?: LayerFamiliesSnapshot;
}

// ---------------------------------------------------------------------------
// Layer-snapshot normalisation
// ---------------------------------------------------------------------------

/**
 * Loosely-typed shape `normalizeLayers` accepts: "whatever was actually
 * saved to localStorage or decoded from a share hash", which may be missing
 * optional fields such as `lodMode`/`stream`. An index signature (not
 * `unknown`/`never`) keeps every already-known field (`name`, `modelRef`,
 * `rules`, ...) passed through untouched via the spread in `normalizeLayers`,
 * while still accepting arbitrary extra/missing keys from a saved document.
 */
export interface RawLayerSnapshot {
  readonly [key: string]: unknown;
  readonly lodMode?: "auto" | "manual";
  readonly hiddenTypes?: readonly string[];
  readonly attributeOrders?: AttributeOrders;
  readonly tablePresentation?: TablePresentation;
  readonly stream?: StreamSourceSnapshot;
  readonly families?: LayerFamiliesSnapshot;
}

export interface RawLayersDocument {
  readonly version?: number;
  readonly layers?: ReadonlyArray<RawLayerSnapshot>;
}

export interface NormalizedLayerSnapshot extends RawLayerSnapshot {
  /** Validated by `normalizeModelRef`; absent when the saved entry had none
   *  usable, and such an entry is skipped by the restore. */
  readonly modelRef?: CityModelReference;
  readonly selectedLods?: readonly string[];
  /** Validated by `normalizeLayers`; `undefined` when the document said nothing
   *  usable, which restores at the R-D default. */
  readonly families?: LayerFamiliesSnapshot;
  readonly lodMode: "auto" | "manual";
  readonly hiddenTypes: readonly string[];
  readonly attributeOrders?: AttributeOrders;
  readonly tablePresentation?: TablePresentation;
  /** Defaulted and VALIDATED by `normalizeLayers`, so nothing downstream ever
   *  sees an absent mode, an unknown one or a colour that is not `#rrggbb`.
   *  See {@link LayerSnapshot.colorBy} for where the default comes from. */
  readonly colorBy: ColorBy;
  readonly singleColor: string;
  readonly unmatchedColor: string;
  readonly styleExpression: LayerStyleExpression | null;
  /** Validated by `normalizeLayers`: absent or unknown reads as "surface". */
  readonly templateStyle: TemplateStyle;
  /** True when this layer streamed from a local `File`/`Blob` — that byte
   *  source cannot survive a reload, so the layer must be presented as an
   *  explicit "needs re-selection" placeholder rather than silently
   *  dropped (see App.tsx's restore path). Omitted (not `false`) when not
   *  applicable, matching this codebase's convention of leaving
   *  not-applicable optional booleans absent rather than explicit `false`. */
  readonly unavailable?: boolean;
}

/**
 * Normalises a raw layers document to the shape the restore path consumes:
 * defaults `lodMode` to `"auto"` and `hiddenTypes` to `[]` when absent, and
 * marks a file-backed streaming layer `unavailable`.
 *
 * This is NOT a version migration — that lives in `migrateSnapshot`, which
 * carries v3 forward and rejects everything older (see
 * {@link UnsupportedSnapshotVersionError}). It is the per-layer "default
 * what's optional, flag what cannot survive a reload"
 * pass, which a perfectly current document needs too, because `lodMode`
 * is optional in {@link LayerSnapshot} and a `File`-backed stream source is
 * unreachable after a reload no matter which version wrote it.
 */
export function normalizeLayers(
  raw: RawLayersDocument,
): NormalizedLayerSnapshot[] {
  return (raw.layers ?? []).map((l): NormalizedLayerSnapshot => {
    const lodMode = l.lodMode ?? "auto";
    const hiddenTypes = l.hiddenTypes ?? [];
    const attributeOrders = normalizeAttributeOrders(l.attributeOrders);
    const tablePresentation = normalizeTablePresentation(l.tablePresentation);
    const families = normalizeFamiliesSnapshot(l.families);
    const modelRef = normalizeModelRef(l.modelRef) ?? undefined;
    // The same validator the share hash and the store use, so one document
    // cannot restore differently depending on which door it came through.
    const colorBy = normalizeColorBy({
      colorBy: l.colorBy,
      singleColor: l.singleColor,
      unmatchedColor: l.unmatchedColor,
      rules: l.rules,
      rulesEnabled: l.rulesEnabled,
      styleExpression: l.styleExpression,
    });
    const templateStyle = normalizeTemplateStyle(l.templateStyle);
    return l.stream?.kind === "file"
      ? {
          ...l,
          modelRef,
          selectedLods: normalizeSelectedLods(l.selectedLods),
          lodMode,
          hiddenTypes,
          attributeOrders,
          tablePresentation,
          families,
          ...colorBy,
          templateStyle,
          unavailable: true,
        }
      : {
          ...l,
          modelRef,
          selectedLods: normalizeSelectedLods(l.selectedLods),
          lodMode,
          hiddenTypes,
          attributeOrders,
          tablePresentation,
          families,
          ...colorBy,
          templateStyle,
        };
  });
}

// ---------------------------------------------------------------------------
// Geospatial layers (GeoJSON / XYZ raster / 3D Tiles)
// ---------------------------------------------------------------------------

/**
 * One geospatial layer as it is written to a snapshot.
 *
 * Deliberately NOT the store's `GeoLayer`: the id is regenerated on restore
 * (it identifies a live record, not a saved one) and — the rule this type
 * exists to enforce — an inline GeoJSON `data` document is NEVER written. A
 * city-sized extract is megabytes; localStorage holds a few, so persisting it
 * would fail the whole save. `geoLayerSnapshot` is the only sanctioned way to
 * build one.
 */
export interface GeoLayerSnapshot {
  readonly name: string;
  readonly kind: GeoLayerKind;
  readonly visible: boolean;
  readonly opacity: number;
  /**
   * How the layer is drawn — a user choice like the name and the opacity, and
   * persisted for the same reason.
   *
   * OPTIONAL here although it is REQUIRED on the store's record, and the
   * snapshot version stayed `"3"` because of it: the field is purely additive,
   * so a v3 document written before styles existed is still a valid v3
   * document and restores at `DEFAULT_GEO_LAYER_STYLE` — the values that
   * were hardcoded when it was saved, which is exactly the rendering it was
   * saved from. `normalizeGeoLayers` is what makes that true, so no reader
   * downstream ever sees the absence.
   */
  readonly style?: GeoLayerStyle;
  /** The store's config MINUS any inline document. A GeoJSON layer loaded
   *  from a file therefore saves as `{}` and restores as a re-linkable row —
   *  the same treatment a file-backed city model gets (see `normalizeLayers`'
   *  `unavailable` flag). */
  readonly config: Record<string, unknown>;
}

/** Write one store record down, dropping what cannot survive the trip. */
export function geoLayerSnapshot(layer: GeoLayer): GeoLayerSnapshot {
  const base = {
    name: layer.name,
    kind: layer.kind,
    visible: layer.visible,
    opacity: layer.opacity,
    // Copied rather than aliased, like `config` below: a snapshot is a value
    // document that outlives the store record it was read from.
    style: { ...layer.style },
  };
  if (layer.kind !== "geojson") return { ...base, config: { ...layer.config } };
  // The URL costs nothing and restores completely; the document is dropped.
  const { url } = layer.config;
  return { ...base, config: url === undefined ? {} : { url } };
}

const GEO_LAYER_KINDS: readonly string[] = [
  "geojson",
  "raster-xyz",
  "3d-tiles",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * Turn saved geo layers back into `addGeoLayer` inputs, dropping anything a
 * hand-edited (or truncated) document made unusable.
 *
 * The counterpart of {@link normalizeLayers}, and validating for the same
 * reason: these values reach the ENGINE. A missing `urlTemplate` would become
 * a raster source with no URL, which is a tile request per frame for nothing;
 * an unknown `kind` has no description builder at all. A GeoJSON layer with
 * neither data nor a URL is NOT dropped, though — that is the re-linkable row,
 * and losing it would lose the user's settings with it.
 */
export function normalizeGeoLayers(
  raw: ReadonlyArray<unknown> | undefined,
): GeoLayerInput[] {
  const out: GeoLayerInput[] = [];
  for (const entry of raw ?? []) {
    if (!isRecord(entry)) continue;
    const { name, kind, config } = entry;
    if (typeof name !== "string" || typeof kind !== "string") continue;
    if (!GEO_LAYER_KINDS.includes(kind)) continue;
    if (!isRecord(config)) continue;

    const visible = entry.visible === undefined ? true : entry.visible === true;
    const opacity = optionalNumber(entry.opacity) ?? 1;
    // TOTAL and per-field, so an absent style (a v3 document saved before
    // styles existed) and a hand-edited one both come back complete, and the
    // one bad field costs only itself. Applied here rather than left to the
    // store's own normalisation so this function's output is already the whole
    // truth about a restored layer.
    const style = normalizeGeoLayerStyle(entry.style);

    if (kind === "raster-xyz") {
      const urlTemplate = config.urlTemplate;
      if (typeof urlTemplate !== "string" || urlTemplate === "") continue;
      out.push({
        name,
        kind,
        visible,
        opacity,
        style,
        config: {
          urlTemplate,
          // Written only when present, so an absent bound stays absent all the
          // way to the engine description rather than becoming an explicit
          // `undefined` the source has to interpret.
          ...(optionalNumber(config.minZoom) === undefined
            ? {}
            : { minZoom: config.minZoom as number }),
          ...(optionalNumber(config.maxZoom) === undefined
            ? {}
            : { maxZoom: config.maxZoom as number }),
          ...(typeof config.tms === "boolean" ? { tms: config.tms } : {}),
        },
      });
      continue;
    }
    if (kind === "3d-tiles") {
      const url = config.url;
      if (typeof url !== "string" || url === "") continue;
      out.push({ name, kind, visible, opacity, style, config: { url } });
      continue;
    }
    const url = typeof config.url === "string" ? config.url : undefined;
    out.push({
      name,
      kind: "geojson",
      visible,
      opacity,
      style,
      config: url === undefined ? {} : { url },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// View state — camera, datetime, and display settings
// ---------------------------------------------------------------------------

/**
 * The saved camera, in GEOGRAPHIC terms (snapshot v3): the camera's own
 * geodetic position plus its orientation in degrees, exactly the six scalars
 * the viewport's `getCameraState`/`setCameraState` exchange.
 *
 * Structurally identical to the scene layer's `GeographicCameraState`
 * (`src/scene/geographicCamera.ts`) and deliberately declared twice, so
 * persistence never imports the scene and the scene never imports
 * persistence; TypeScript's structural typing lets one flow into the other,
 * and a unit test asserts that assignability so the two cannot drift apart.
 *
 * v1/v2 stored `cameraPosition`/`cameraTarget` — two Three.js scene-space
 * 3-tuples measured from an origin-offset mesh frame that no longer exists.
 * Those coordinates cannot be converted into this shape after the fact,
 * which is why old snapshots are rejected rather than migrated.
 */
export interface GeographicCamera {
  readonly lng: number;
  readonly lat: number;
  /** Metres above the WGS84 ellipsoid. */
  readonly height: number;
  /** Degrees clockwise from north. */
  readonly heading: number;
  /** Degrees; negative looks down. */
  readonly pitch: number;
  /** Degrees. */
  readonly roll: number;
}

export interface ViewState {
  readonly basemap?: import("../features/basemap/basemapStore").BasemapState;
  readonly camera: GeographicCamera;
  readonly datetime: string; // ISO 8601
  /** Optional v4 addition; omitted documents use Europe/Amsterdam. */
  readonly timeZone?: import("../features/solar/solarTimeZone").SolarTimeZone;
  /**
   * The camera policy the workspace was saved in ("2d" | "2.5d" | "3d").
   *
   * OPTIONAL, and absent means the default — exactly like `lodMode` and
   * `hiddenTypes` on a layer. Snapshots written before view modes existed were
   * saved from a free camera, which is what `"3d"` is, so
   * {@link normalizeViewMode} defaults to it and no migration is needed.
   * Type-only import: persistence takes no runtime dependency on the store.
   */
  readonly viewMode?: ViewMode;
  /**
   * The scene theme the workspace was saved in ("photoreal" | "cartoon" |
   * "cyber" | "wireframe").
   *
   * OPTIONAL on exactly the same terms as {@link viewMode} above: absent means
   * the default, so a snapshot written before themes existed restores as
   * photoreal — which is the rendering it was saved from — and no migration is
   * needed. Type-only import, like the mode's.
   */
  readonly sceneTheme?: SceneTheme;
}

/**
 * A saved view mode, defaulted and validated.
 *
 * Validated as well as defaulted because this value drives the CAMERA: a
 * hand-edited or truncated document that yielded an unknown mode would give
 * `viewModePolicy` no entry to look up and leave the controller flags
 * undefined. Unknown reads as "the default", which is always safe.
 */
export function normalizeViewMode(mode: ViewMode | undefined): ViewMode {
  return mode === "2d" || mode === "2.5d" || mode === "3d" ? mode : "3d";
}

/**
 * A saved scene theme, defaulted and validated — the twin of
 * {@link normalizeViewMode}, and validated for the same kind of reason: this
 * value drives the RENDERER, and an unknown theme has no `sceneThemePolicy`
 * entry, so every environment push would dereference `undefined`. Unknown
 * reads as photoreal, which is the one theme that changes nothing.
 */
export function normalizeSceneTheme(theme: SceneTheme | undefined): SceneTheme {
  return theme === "photoreal" ||
    theme === "cartoon" ||
    theme === "cyber" ||
    theme === "wireframe"
    ? theme
    : "photoreal";
}

// ---------------------------------------------------------------------------
// Project snapshot — the full serializable workspace state
// ---------------------------------------------------------------------------

/**
 * Schema version written by `captureSnapshot` and demanded by
 * `restoreSnapshot`. Lives here rather than beside either of them so the two
 * halves of the round trip read the SAME constant.
 *
 * v3 (breaking): `viewState.camera` is a {@link GeographicCamera}, replacing
 * v2's `cameraPosition`/`cameraTarget` scene-space tuples.
 *
 * v4 (additive): {@link ProjectSnapshot.activeLayer}. A v3 document is a v4
 * document with that one field absent, which is why `migrateSnapshot` carries
 * v3 forward rather than rejecting it — and why v1/v2 still cannot be carried
 * forward at all: their cameras are unconvertible, not merely incomplete.
 *
 * v5 (additive): {@link LayerSnapshot.families} — the object families a streamed
 * CityParquet layer had open, and the one its table showed. A v3 or v4 document
 * is a v5 document with that field absent on every layer, and absent means the
 * R-D default, which is the only thing those builds could do.
 */
export const SNAPSHOT_VERSION = "5";

export interface ProjectSnapshot {
  /** Always {@link SNAPSHOT_VERSION} when written. On restore, `"3"` and `"4"`
   *  are carried forward by `migrateSnapshot`; anything else is rejected. */
  readonly version: string;
  readonly savedAt: string; // ISO 8601
  readonly label: string;
  readonly layers?: ReadonlyArray<LayerSnapshot>;
  /**
   * The user's geospatial layers, if any.
   *
   * OPTIONAL, and absent means "none" — the same convention `viewMode` and
   * `hiddenTypes` follow, and the reason no snapshot written before geospatial
   * layers existed needs migrating. Share links deliberately do NOT carry
   * these: a hash is a lightweight subset (camera, datetime, URL-backed city
   * layers), and it stays one.
   */
  readonly geoLayers?: ReadonlyArray<GeoLayerSnapshot>;
  readonly viewState: ViewState;
  readonly pickMode: PickMode;
  /**
   * v4: which layer was active. `index` is the position within
   * `snapshot.layers` when `kind` is "city" and within `snapshot.geoLayers`
   * when `kind` is "geo". Absent = the first layer in unified order.
   *
   * An INDEX rather than an id, for the reason the geo layers regenerate
   * theirs on restore: a saved id names a live store record, not a saved one.
   * The index is into the SNAPSHOT, so a layer that could not be reopened (a
   * file-backed placeholder, a URL that 404s) must not shift it — see
   * App.tsx's restore loops, which keep their added-id arrays aligned with
   * these two lists and never compact them.
   */
  readonly activeLayer?: {
    readonly kind: "city" | "geo";
    readonly index: number;
  };
}

/**
 * Thrown by `restoreSnapshot` for any snapshot `migrateSnapshot` cannot carry
 * forward — in practice v1, v2 and a document with no version at all. There
 * is deliberately no shim for those: v1/v2 stored the camera as Three.js
 * scene coordinates relative to an origin-offset mesh frame that the Navara
 * viewport no longer has, so a "migrated" snapshot could only restore a wrong
 * camera silently. Failing loudly with a re-save instruction is the honest
 * option — and it is why the message below talks about the camera: every
 * version this error is raised for is one the camera change stranded.
 */
export class UnsupportedSnapshotVersionError extends Error {
  constructor(readonly found: string) {
    super(
      `This saved workspace was created by an older version of Roofy (v${found}) and can no longer be restored. Saved cameras changed from scene coordinates to geographic coordinates; please re-save from the current version.`,
    );
    this.name = "UnsupportedSnapshotVersionError";
  }
}

// ---------------------------------------------------------------------------
// Store interface — CRUD for snapshots
// ---------------------------------------------------------------------------

export interface SnapshotSummary {
  readonly id: string;
  readonly savedAt: string;
  readonly label: string;
}

export interface ProjectStateStore {
  save(snapshot: ProjectSnapshot): Promise<string>;
  update?(id: string, snapshot: ProjectSnapshot): Promise<void>;
  load(id: string): Promise<ProjectSnapshot | null>;
  list(): Promise<SnapshotSummary[]>;
  remove(id: string): Promise<void>;
}
