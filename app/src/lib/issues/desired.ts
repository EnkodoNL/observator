// SPDX-License-Identifier: FSL-1.1-ALv2
import type { IssueKind, Severity } from "@/lib/pb/types";
import type { Runtime, RuntimeEvaluation } from "@/lib/runtimes/types";
import { GO_ECOSYSTEM } from "@/lib/lockfile/go";
import type { DeployState } from "@/lib/deploys/state";
import { maxSeverity } from "@/lib/severity";
import type { ResourceImage, RuntimeEolData, RuntimeSecurityData, StaleData, VulnIssueData } from "./types";

export interface DesiredIssue {
  kind: IssueKind;
  key: string;
  revision: string;
  severity: Severity;
  title: string;
  data: VulnIssueData | RuntimeSecurityData | RuntimeEolData | StaleData;
}

export interface ComponentInput {
  ecosystem: string;
  name: string;
  version: string;
  direct: boolean;
  dev: boolean;
  via: string[];
}

export interface VulnInput {
  ecosystem: string;
  name: string;
  version: string;
  osvId: string;
  aliases: string[];
  severity: Severity;
  summary: string;
  fixedIn: string;
  url: string;
}

export interface DesiredInput {
  /** images: per runtime, the image it comes from, for a Coolify database or service. */
  build: { runtimes: Runtime[]; os: string; images?: Record<string, ResourceImage> } | null;
  lastBuildAt: Date | null;
  components: ComponentInput[];
  vulns: VulnInput[];
  /** One per reported runtime that has release data. */
  evaluations: RuntimeEvaluation[];
  staleDays: number;
  /** Coolify's word on deploys since the last report, when fresh; null without one. */
  deploy?: Pick<DeployState, "unreported"> | null;
  now: Date;
}

/** Everything that should be open for a project, given its current state. */
export function computeDesired(input: DesiredInput): DesiredIssue[] {
  const out: DesiredIssue[] = [];
  const { build } = input;

  for (const ev of build ? input.evaluations : []) {
    const image = build!.images?.[ev.runtime];
    if (ev.securityUpdate) {
      // Without named security releases (endoflife.date has no such flag) it is a newer patch:
      // worth doing, but not claimed to be a security fix.
      const security = ev.securityUpdate.releases.length > 0;
      out.push({
        kind: "runtime_security",
        key: `runtime_security:${ev.runtime}:${ev.line}`,
        revision: ev.securityUpdate.target,
        severity: security ? "high" : "moderate",
        title: security
          ? `${ev.label} ${ev.version} has a security update: ${ev.securityUpdate.target}`
          : `${ev.label} ${ev.version} has a newer patch: ${ev.securityUpdate.target}`,
        data: {
          runtime: ev.runtime,
          running: ev.version,
          target: ev.securityUpdate.target,
          line: ev.line,
          securityReleases: ev.securityUpdate.releases,
          os: build!.os,
          ...(image ? { image } : {}),
          // A line past its end of life is left, not patched: advice points here instead.
          ...(ev.phase === "eol" && ev.latestSupported ? { moveTo: ev.latestSupported } : {}),
        },
      });
    }
    if (ev.end && (ev.phase === "eol" || ev.eolSoon)) {
      const phase = ev.phase === "eol" ? "eol" : "soon";
      out.push({
        kind: "runtime_eol",
        key: `runtime_eol:${ev.runtime}:${ev.line}`,
        revision: phase,
        severity: phase === "eol" ? "high" : "moderate",
        title:
          phase === "eol"
            ? `${ev.label} ${ev.line} is end-of-life`
            : `${ev.label} ${ev.line} reaches end-of-life on ${ev.end}`,
        data: {
          runtime: ev.runtime,
          running: ev.version,
          line: ev.line,
          end: ev.end,
          phase,
          ...(image ? { image } : {}),
        },
      });
    }
  }

  // One issue per advisory per package name; several installed versions share it, so an
  // upgrade that is still vulnerable does not look like "resolved + new".
  const pkg = (x: { ecosystem: string; name: string }) => `${x.ecosystem}:${x.name}`;
  const components = new Map<string, ComponentInput[]>();
  for (const c of input.components) components.set(pkg(c), [...(components.get(pkg(c)) ?? []), c]);
  const perPackage = new Map<string, VulnInput[]>();
  for (const v of input.vulns) {
    if (!components.get(pkg(v))?.some((c) => c.version === v.version)) continue;
    perPackage.set(pkg(v), [...(perPackage.get(pkg(v)) ?? []), v]);
  }
  const vulnIssues: DesiredIssue[] = [];
  for (const list of perPackage.values())
    for (const group of aliasGroups(list)) {
      const lead = leadOf(group);
      const versions = [...new Set(group.map((v) => v.version))].sort();
      const affected = (components.get(pkg(lead)) ?? []).filter((c) => versions.includes(c.version));
      const fixed = lead.fixedIn || (group.map((v) => v.fixedIn).find(Boolean) ?? "");
      vulnIssues.push({
        kind: "vuln",
        key: `vuln:${lead.osvId}:${lead.name}`,
        revision: "",
        severity: maxSeverity(group.map((v) => v.severity)) ?? "unknown",
        title: `${lead.name}@${versions.join(", ")}: ${lead.summary || lead.osvId}`,
        data: {
          ecosystem: lead.ecosystem,
          package: lead.name,
          version: versions.join(", "),
          osvId: lead.osvId,
          aliases: [...new Set(group.flatMap((v) => [v.osvId, ...v.aliases]))].filter(
            (a) => a !== lead.osvId,
          ),
          summary: lead.summary,
          // OSV writes Go versions without the v that go get and go.mod need.
          fixedIn: fixed && lead.ecosystem === GO_ECOSYSTEM && !fixed.startsWith("v") ? `v${fixed}` : fixed,
          url: lead.url,
          direct: affected.some((c) => c.direct),
          dev: affected.every((c) => c.dev),
          via: [...new Set(affected.flatMap((c) => c.via))].slice(0, 3),
        },
      });
    }
  out.push(...vulnIssues.sort((a, b) => a.key.localeCompare(b.key)));

  if (input.lastBuildAt) {
    const days = Math.floor((input.now.getTime() - input.lastBuildAt.getTime()) / (24 * 3600 * 1000));
    const silent = input.deploy?.unreported;
    const lastBuildAt = input.lastBuildAt.toISOString();
    if (silent) {
      // Each silent deploy is news, so it is the revision.
      out.push({
        kind: "stale",
        key: "stale",
        revision: silent.uuid,
        severity: "moderate",
        title: `Deployed without a report on ${silent.at.slice(0, 10)}`,
        data: { lastBuildAt, days, reason: "deploy", deploy: { at: silent.at, commit: silent.commit } },
      });
    } else if (!input.deploy && days >= input.staleDays) {
      // Without Coolify's word, a long silence is all there is to go on. With it, no deploy
      // since the last report means the app runs what Observator has, however old.
      out.push({
        kind: "stale",
        key: "stale",
        revision: "",
        severity: "low",
        title: `No new build for ${days} days`,
        data: { lastBuildAt, days, reason: "age" },
      });
    }
  }
  return out;
}

/**
 * Advisories of one package that name each other, such as a GO- record from the Go vulnerability
 * database and the GHSA it aliases: one problem, so one issue.
 */
function aliasGroups(list: VulnInput[]): VulnInput[][] {
  const groups: { ids: Set<string>; items: VulnInput[] }[] = [];
  for (const v of list) {
    const ids = new Set([v.osvId, ...v.aliases]);
    const hits = groups.filter((g) => [...ids].some((id) => g.ids.has(id)));
    const merged = { ids, items: [v] };
    for (const g of hits) {
      for (const id of g.ids) merged.ids.add(id);
      merged.items.push(...g.items);
      groups.splice(groups.indexOf(g), 1);
    }
    groups.push(merged);
  }
  return groups.map((g) => g.items);
}

/** The record that speaks for a group: one with a rating, a GHSA before others, then by id. */
function leadOf(group: VulnInput[]): VulnInput {
  const score = (v: VulnInput) => (v.severity !== "unknown" ? 2 : 0) + (v.osvId.startsWith("GHSA-") ? 1 : 0);
  return [...group].sort((a, b) => score(b) - score(a) || a.osvId.localeCompare(b.osvId))[0];
}
