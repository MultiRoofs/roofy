import type { TemplateStyle } from "@cityjson/navara-core";

/** A saved or shared template style, validated: "instance" or the default
 *  "surface". */
export function normalizeTemplateStyle(raw: unknown): TemplateStyle {
  return raw === "instance" ? "instance" : "surface";
}

/** The field a snapshot or share link carries: written only for "instance",
 *  so a per-surface layer saves exactly as it did before the choice existed. */
export function templateStyleField(style: TemplateStyle | undefined): {
  readonly templateStyle?: "instance";
} {
  return style === "instance" ? { templateStyle: "instance" } : {};
}
