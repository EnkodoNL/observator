// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "vitest";
import type { ProjectSummary } from "@/lib/data/views";
import type { BuildRecord, IssueRecord, ProjectRecord, Severity } from "@/lib/pb/types";
import { isChecked, summarize } from "./status";
import { atLeast } from "./severity";
import { triage, waitsUpstream } from "./triage";

const NOW = new Date();

function issue(kind: IssueRecord["kind"], severity: Severity, data: object, status = "open"): IssueRecord {
  return { kind, severity, data, status } as unknown as IssueRecord;
}

const vuln = (pkg: string, version: string, osvId: string, severity: Severity, fixedIn = "4.17.21") =>
  issue("vuln", severity, { package: pkg, version, osvId, fixedIn });

function item(name: string, issues: IssueRecord[], { built = true, lastBuildAt = NOW } = {}): ProjectSummary {
  return {
    project: { name, slug: name.toLowerCase() } as ProjectRecord,
    latest: built ? ({ runtimes: [] } as unknown as BuildRecord) : null,
    summary: summarize(built, issues),
    lastBuildAt: built ? lastBuildAt : null,
  };
}

describe("triage", () => {
  it("is empty when nothing needs doing", () => {
    expect(triage([item("Web", []), item("New", [], { built: false })])).toEqual([]);
  });

  it("groups a package across projects and counts each advisory once", () => {
    const shared = [
      vuln("lodash", "4.17.20", "GHSA-1", "critical"),
      vuln("lodash", "4.17.20", "GHSA-2", "high"),
    ];
    const [cause, ...rest] = triage([
      item("Web", shared),
      item("Api", shared),
      item("Worker", [vuln("lodash", "4.17.19", "GHSA-1", "high")]),
    ]);
    expect(rest).toEqual([]);
    expect(cause).toMatchObject({
      kind: "package",
      package: "lodash",
      severity: "critical",
      advisories: 2,
      versions: ["4.17.19", "4.17.20"],
      fixedIn: "4.17.21",
      href: "/packages/lodash",
    });
    expect(cause.projects.map((p) => p.name)).toEqual(["Api", "Web", "Worker"]);
  });

  it("takes the version that closes every advisory that has a fix", () => {
    const [cause] = triage([
      item("Web", [
        vuln("qs", "6.0.0", "A", "high", "6.10.0"),
        vuln("qs", "6.0.0", "B", "low", "6.5.0"),
        vuln("qs", "6.0.0", "C", "low", ""),
      ]),
    ]);
    expect(cause).toMatchObject({ kind: "package", fixedIn: "6.10.0" });
  });

  it("links a package in one project straight to its fix there", () => {
    const [cause] = triage([item("Web", [vuln("@scope/qs", "6.0.0", "A", "high")])]);
    expect(cause.href).toBe("/projects/web?package=%40scope%2Fqs#pkg--scope-qs");
  });

  it("asks to leave a line past its end of life, not to patch within it", () => {
    const security = issue("runtime_security", "high", {
      runtime: "node",
      line: "18",
      running: "18.17.0",
      target: "18.20.8",
      securityReleases: ["18.20.8"],
    });
    const eol = (phase: "soon" | "eol") =>
      issue("runtime_eol", "high", {
        runtime: "node",
        line: "18",
        running: "18.17.0",
        end: "2025-04-30",
        phase,
      });
    expect(triage([item("Web", [security, eol("eol")])])).toMatchObject([
      { kind: "runtime_eol", missesSecurity: true, href: "/projects/web" },
    ]);
    // Not there yet: patching still helps.
    expect(triage([item("Web", [security, eol("soon")])]).map((c) => c.kind)).toEqual([
      "runtime_security",
      "runtime_eol",
    ]);
  });

  it("leaves ignored advisories out", () => {
    expect(triage([item("Web", [issue("vuln", "critical", {}, "ignored")])])).toEqual([]);
  });

  it("puts critical first, then runtime security fixes, then severity and reach", () => {
    const runtime = issue("runtime_security", "moderate", {
      runtime: "node",
      running: "22.11.0",
      target: "22.23.4",
      securityReleases: ["22.23.4"],
    });
    const causes = triage([
      item("Web", [runtime, vuln("lodash", "4.17.20", "A", "high"), vuln("qs", "6.0.0", "B", "high")]),
      item("Api", [vuln("minimist", "1.2.5", "C", "critical"), vuln("qs", "6.0.0", "B", "high")]),
    ]);
    expect(causes.map((c) => (c.kind === "package" ? c.package : c.kind))).toEqual([
      "minimist",
      "runtime_security",
      "qs",
      "lodash",
    ]);
  });

  it("links a runtime across projects to its version on the Runtimes page", () => {
    const runtime = () =>
      issue("runtime_security", "high", {
        runtime: "node",
        running: "22.11.0",
        target: "22.23.4",
        securityReleases: ["22.23.4"],
      });
    const [cause] = triage([item("Web", [runtime()]), item("Api", [runtime()])]);
    expect(cause).toMatchObject({ kind: "runtime_security", href: "/runtimes#node-22.11.0", waiting: false });
  });

  it("keeps a fix that waits on an app's next release apart", () => {
    const node = (upstream?: string) =>
      issue("runtime_security", "high", {
        runtime: "node",
        running: "22.11.0",
        target: "22.23.4",
        securityReleases: ["22.23.4"],
        image: { name: "ghcr.io/acme/web-app", embedded: true, ...(upstream ? { upstream } : {}) },
      });
    const causes = triage([item("Stats", [node("3.5.0")]), item("Web", [node()])]);
    expect(causes.map((c) => [c.projects[0].name, waitsUpstream(c)])).toEqual([
      ["Web", false],
      ["Stats", true],
    ]);
  });

  it("ranks a newer patch by its severity, not as a security release", () => {
    const patch = issue("runtime_security", "moderate", {
      runtime: "mariadb",
      running: "11.8.1",
      target: "11.8.2",
      securityReleases: [],
    });
    const causes = triage([item("Db", [patch]), item("Web", [vuln("qs", "6.0.0", "A", "high")])]);
    expect(causes.map((c) => (c.kind === "package" ? c.package : c.kind))).toEqual([
      "qs",
      "runtime_security",
    ]);
    expect(causes[1]).toMatchObject({ kind: "runtime_security", security: false });
  });

  it("puts the heaviest first: severity, then reach", () => {
    const runtime = issue("runtime_security", "high", {
      runtime: "node",
      running: "22.11.0",
      target: "22.23.4",
      securityReleases: ["22.23.4"],
    });
    const causes = triage([
      item("Web", [runtime, vuln("qs", "6.0.0", "A", "moderate")]),
      item("Api", [vuln("lodash", "4.17.20", "B", "high"), vuln("qs", "6.0.0", "A", "moderate")]),
    ]);
    expect(causes.map((c) => (c.kind === "package" ? c.package : c.kind))).toEqual([
      "runtime_security",
      "lodash",
      "qs",
    ]);
    // One project: the cause links to it.
    expect(causes[0].href).toBe("/projects/web");
  });

  it("lists a deploy without a report, not a project that was just not rebuilt", () => {
    const lastBuildAt = new Date(NOW.getTime() - 30 * 86_400_000).toISOString();
    const causes = triage([
      item("Old", [issue("stale", "low", { lastBuildAt, days: 30, reason: "age" })]),
      item("Silent", [issue("stale", "moderate", { lastBuildAt, days: 30, reason: "deploy" })]),
    ]);
    expect(causes).toMatchObject([{ kind: "stale", severity: "moderate", projects: [{ name: "Silent" }] }]);
  });
});

describe("what counts as checked", () => {
  it("calls a build with nothing to check unchecked, not ok", () => {
    expect(summarize(true, [], false, false).status).toBe("unchecked");
    expect(summarize(true, [vuln("lodash", "4.17.20", "GHSA-1", "high")], false, false).status).toBe(
      "vulnerable",
    );
    expect(summarize(false, [], false, false).status).toBe("none");
  });

  it("counts packages or a runtime with release checks", () => {
    const build = (runtimes: { name: string; version: string }[], packageCount: number) => ({
      runtimes,
      packageCount,
    });
    expect(isChecked(build([{ name: "python", version: "3.12.4" }], 0))).toBe(false);
    expect(isChecked(build([{ name: "go", version: "1.26.2" }], 0))).toBe(true);
    expect(isChecked(build([], 22))).toBe(true);
    expect(isChecked(null)).toBe(false);
  });

  it("lets an unrated advisory reach a moderate threshold, not a high one", () => {
    expect(atLeast("unknown", "moderate")).toBe(true);
    expect(atLeast("unknown", "high")).toBe(false);
    expect(atLeast("low", "low")).toBe(true);
  });
});

describe("dev dependencies", () => {
  const dev = issue("vuln", "high", {
    package: "vite",
    version: "8.3.1",
    osvId: "GHSA-d",
    fixedIn: "8.3.3",
    dev: true,
  });
  const prod = vuln("lodash", "4.17.20", "GHSA-1", "moderate");

  it("are build-only and leave the status alone by default", () => {
    const s = summarize(true, [dev]);
    expect(s).toMatchObject({ status: "ok", vulnCount: 0, worstSeverity: null });
    expect(s.buildOnly).toEqual([dev]);
    expect(triage([item("Web", [dev])])).toEqual([]);
  });

  it("count like any other advisory when the setting is on", () => {
    const s = summarize(true, [dev, prod], true);
    expect(s).toMatchObject({ status: "vulnerable", vulnCount: 2, worstSeverity: "high", buildOnly: [] });
  });

  it("do not hide production advisories in the same project", () => {
    const s = summarize(true, [dev, prod]);
    expect(s).toMatchObject({ status: "vulnerable", vulnCount: 1, worstSeverity: "moderate" });
  });
});
