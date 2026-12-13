// SPDX-License-Identifier: FSL-1.1-ALv2

/** /packages/lodash, /packages/@types/node: scoped names keep their slash and a readable "@". */
export function packageHref(name: string): string {
  return `/packages/${name
    .split("/")
    .map((s) => encodeURIComponent(s).replace(/^%40/, "@"))
    .join("/")}`;
}

/** The id of a package's row in a project's advisories. */
export const packageAnchor = (name: string) => `pkg-${name.replace(/[^A-Za-z0-9]+/g, "-")}`;

/** A project's advisories with this package opened, so the fix is in view. */
export const projectPackageHref = (slug: string, name: string) =>
  `/projects/${slug}?package=${encodeURIComponent(name)}#${packageAnchor(name)}`;

/** The inverse, for the catch-all route segments. */
export function packageNameFromSegments(segments: string[]): string {
  return segments.map((s) => decodeURIComponent(s)).join("/");
}
