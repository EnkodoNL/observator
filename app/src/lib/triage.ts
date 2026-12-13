// SPDX-License-Identifier: FSL-1.1-ALv2
import type { ProjectSummary } from "@/lib/data/views";
import type { DomainAttention } from "@/lib/domains/phase";
import type { RuntimeEolData, RuntimeSecurityData, VulnIssueData } from "@/lib/issues/types";
import { staleReason, vulnVersions } from "@/lib/issues/types";
import { packageHref, projectPackageHref } from "@/lib/package-href";
import { runtimeAnchor } from "@/lib/runtimes/labels";
import type { IssueRecord, Severity } from "@/lib/pb/types";
import { severityRank } from "@/lib/severity";
import { newer } from "@/lib/vuln-groups";

export interface ProjectRef {
  name: string;
  slug: string;
}

/**
 * One thing to do, with every project it applies to: a package to update, a runtime to
 * patch or replace, a domain or certificate to renew, or builds that stopped reporting.
 */
export type Cause = { key: string; severity: Severity; projects: ProjectRef[]; href: string } & (
  | {
      kind: "package";
      package: string;
      versions: string[];
      /** The lowest version that closes every advisory that has a fix; null when none has one. */
      fixedIn: string | null;
      advisories: number;
    }
  | {
      kind: "runtime_security";
      runtime: string;
      running: string;
      target: string;
      /** False for a newer patch only: endoflife.date names no security release. */
      security: boolean;
      /** Inside an app's image that already runs the app's newest release: it waits on the next. */
      waiting: boolean;
    }
  | {
      kind: "runtime_eol";
      runtime: string;
      running: string;
      line: string;
      end: string;
      phase: "soon" | "eol";
      waiting: boolean;
      /** Past its end of life and behind on security releases too. */
      missesSecurity: boolean;
    }
  | ({ kind: "domain" } & Omit<DomainAttention, "projectIds">)
  | { kind: "stale" }
);

const KIND_ORDER: Record<Cause["kind"], number> = {
  runtime_security: 0,
  package: 1,
  runtime_eol: 2,
  domain: 3,
  stale: 4,
};

/**
 * Critical first, whatever it is; then runtime security fixes, which are one image tag away
 * and close every advisory in the runtime itself; then the rest, a newer patch among them.
 */
const tier = (c: Cause) => {
  if (c.severity === "critical") return 0;
  const runtimeFix =
    (c.kind === "runtime_security" && c.security) || (c.kind === "runtime_eol" && c.missesSecurity);
  return runtimeFix ? 1 : 2;
};

const ref = (i: ProjectSummary): ProjectRef => ({ name: i.project.name, slug: i.project.slug });
const data = <T>(issue: IssueRecord) => issue.data as unknown as T;
const projectHref = (projects: ProjectRef[]) =>
  projects.length === 1 ? `/projects/${projects[0].slug}` : "";
/** Across projects, a runtime's version (or for an end of life, the runtime) on the Runtimes page. */
const runtimeHref = (c: Cause) =>
  c.kind === "runtime_security"
    ? `/runtimes#${runtimeAnchor(c.runtime, c.running)}`
    : c.kind === "runtime_eol"
      ? `/runtimes#${runtimeAnchor(c.runtime)}`
      : "";

/** A runtime fix that comes with an app's next release: nothing to do until then. */
export const waitsUpstream = (c: Cause) =>
  (c.kind === "runtime_security" || c.kind === "runtime_eol") && c.waiting;

const DOMAIN_SEVERITY: Record<DomainAttention["phase"], Severity> = {
  remind: "low",
  warn: "moderate",
  urgent: "high",
  expired: "critical",
};

/**
 * What needs doing across all projects, the heaviest first: tier, severity, then reach.
 * Domains come along as they are; one watched on its own has no projects.
 */
export function triage(items: ProjectSummary[], domains: DomainAttention[] = []): Cause[] {
  const causes = new Map<string, Cause>();
  const refs = new Map(items.map((i) => [i.project.id, ref(i)]));
  for (const { projectIds, ...d } of domains)
    causes.set(`domain:${d.target}:${d.name}`, {
      key: "",
      kind: "domain",
      severity: DOMAIN_SEVERITY[d.phase],
      projects: projectIds.flatMap((id) => refs.get(id) ?? []),
      href: "/domains",
      ...d,
    });
  const add = (key: string, make: () => Cause, item: ProjectSummary, severity: Severity) => {
    const cause = causes.get(key) ?? make();
    causes.set(key, cause);
    if (!cause.projects.some((p) => p.slug === item.project.slug)) cause.projects.push(ref(item));
    if (severityRank(severity) > severityRank(cause.severity)) cause.severity = severity;
    return cause;
  };

  for (const item of items) {
    if (!item.latest) continue;
    // A line past its end of life gets no more releases: patching within it is not the fix,
    // leaving it is. So its security update is part of that one thing to do.
    const ended = new Set(
      item.summary.runtimeEol
        .map((i) => data<RuntimeEolData>(i))
        .filter((d) => d.phase === "eol")
        .map((d) => `${d.runtime}:${d.line}`),
    );
    const behind = new Set<string>();
    for (const issue of item.summary.runtimeSecurity) {
      const d = data<RuntimeSecurityData>(issue);
      if (ended.has(`${d.runtime}:${d.line}`)) {
        if ((d.securityReleases ?? []).length) behind.add(`${d.runtime}:${d.line}`);
        continue;
      }
      const waiting = Boolean(d.image?.upstream);
      add(
        `rs:${d.runtime}:${d.running}:${d.target}${waiting ? ":upstream" : ""}`,
        () => ({
          key: "",
          kind: "runtime_security",
          severity: issue.severity,
          projects: [],
          href: "",
          ...d,
          security: (d.securityReleases ?? []).length > 0,
          waiting,
        }),
        item,
        issue.severity,
      );
    }
    for (const issue of item.summary.runtimeEol) {
      const d = data<RuntimeEolData>(issue);
      const waiting = Boolean(d.image?.upstream);
      const cause = add(
        `eol:${d.runtime}:${d.line}${waiting ? ":upstream" : ""}`,
        () => ({
          key: "",
          kind: "runtime_eol",
          severity: issue.severity,
          projects: [],
          href: "",
          ...d,
          waiting,
          missesSecurity: false,
        }),
        item,
        issue.severity,
      );
      if (cause.kind === "runtime_eol" && behind.has(`${d.runtime}:${d.line}`)) cause.missesSecurity = true;
    }
    for (const issue of item.summary.vulns) {
      const d = data<VulnIssueData>(issue);
      const cause = add(
        `pkg:${d.ecosystem ?? "npm"}:${d.package}`,
        () => ({
          key: "",
          kind: "package",
          severity: issue.severity,
          projects: [],
          href: "",
          package: d.package,
          versions: [],
          fixedIn: null,
          advisories: 0,
        }),
        item,
        issue.severity,
      );
      if (cause.kind !== "package") continue;
      for (const v of vulnVersions(d)) if (!cause.versions.includes(v)) cause.versions.push(v);
      if (d.fixedIn && (!cause.fixedIn || newer(d.fixedIn, cause.fixedIn))) cause.fixedIn = d.fixedIn;
    }
    // Only a deploy without a report is a to-do; no new build for a while is not (it is shown on
    // the board), since the versions Observator has are still the ones that run.
    if (item.summary.staleIssue && staleReason(item.summary.staleIssue.data) === "deploy")
      add(
        "stale",
        () => ({ key: "", kind: "stale", severity: "moderate", projects: [], href: "" }),
        item,
        "moderate",
      );
  }

  // Advisories count per package, not per project: the same one in seven projects is one.
  const advisories = new Map<string, Set<string>>();
  for (const item of items)
    for (const issue of item.summary.vulns) {
      const d = data<VulnIssueData>(issue);
      const key = `pkg:${d.ecosystem ?? "npm"}:${d.package}`;
      advisories.set(key, (advisories.get(key) ?? new Set()).add(d.osvId));
    }

  return [...causes]
    .map(([key, cause]) => {
      if (cause.kind === "package") {
        cause.advisories = advisories.get(key)?.size ?? 0;
        cause.versions.sort();
      }
      cause.projects.sort((a, b) => a.name.localeCompare(b.name));
      // A package in one project goes straight to its fix there; in several, to the package.
      const href =
        cause.kind === "package"
          ? cause.projects.length === 1
            ? projectPackageHref(cause.projects[0].slug, cause.package)
            : packageHref(cause.package)
          : cause.href || projectHref(cause.projects) || runtimeHref(cause);
      return { ...cause, key, href };
    })
    .sort(
      (a, b) =>
        tier(a) - tier(b) ||
        severityRank(b.severity) - severityRank(a.severity) ||
        b.projects.length - a.projects.length ||
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        a.key.localeCompare(b.key),
    );
}
