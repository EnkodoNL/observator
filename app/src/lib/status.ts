// SPDX-License-Identifier: FSL-1.1-ALv2
import type { VulnIssueData } from "@/lib/issues/types";
import type { BuildRecord, IssueRecord, ProjectRecord, Severity } from "@/lib/pb/types";
import { CHECKED_RUNTIMES } from "@/lib/runtimes/labels";
import { maxSeverity } from "@/lib/severity";

export type ProjectStatus = "none" | "unchecked" | "ok" | "update" | "vulnerable";

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  none: "No builds yet",
  unchecked: "Nothing checked",
  ok: "OK",
  update: "Update available",
  vulnerable: "Vulnerable",
};

const STATUS_RANK: Record<ProjectStatus, number> = { none: 0, unchecked: 1, ok: 2, update: 3, vulnerable: 4 };

/** The status a group of projects gets: that of its worst member. */
export function worstStatus(statuses: ProjectStatus[]): ProjectStatus {
  return statuses.reduce<ProjectStatus>((w, s) => (STATUS_RANK[s] > STATUS_RANK[w] ? s : w), "none");
}

export interface StatusSummary {
  status: ProjectStatus;
  /** Open runtime security updates, one per runtime line. */
  runtimeSecurity: IssueRecord[];
  runtimeEol: IssueRecord[];
  /** Open package advisories that count (ignored ones are not open). */
  vulns: IssueRecord[];
  /** Open advisories in dev dependencies, when those do not count: not in the running image. */
  buildOnly: IssueRecord[];
  vulnCount: number;
  vulnBySeverity: Partial<Record<Severity, number>>;
  worstSeverity: Severity | null;
  stale: boolean;
  /** The open stale issue: its data says whether it is age or a deploy without a report. */
  staleIssue: IssueRecord | null;
}

/** An advisory in a package only dev dependencies pull in. */
export const isDevVuln = (issue: { kind: string; data?: unknown }) =>
  issue.kind === "vuln" && Boolean((issue.data as Partial<VulnIssueData> | null)?.dev);

/**
 * Whether a build gave Observator anything to check: packages, or a runtime with release checks.
 * One with neither (a Python app without a lockfile) is not "OK", it is unknown.
 */
export const isChecked = (build: Pick<BuildRecord, "runtimes" | "packageCount"> | null): boolean =>
  Boolean(
    build &&
    (build.packageCount > 0 || (build.runtimes ?? []).some((r) => CHECKED_RUNTIMES.includes(r.name))),
  );

/**
 * Whether a project's packages were looked up for advisories. Without a lockfile, or before the
 * first check ran, "no advisories" is not an answer. Coolify's resources are read by the sync.
 */
export type PackageCheck = "checked" | "unchecked" | "pending";

export function packageCheck(
  project: Pick<ProjectRecord, "vulnsCheckedAt" | "coolifyKind">,
  latest: Pick<BuildRecord, "lockfileType"> | null,
): PackageCheck {
  if (project.coolifyKind) return "checked";
  if (!latest || latest.lockfileType === "none") return "unchecked";
  return project.vulnsCheckedAt ? "checked" : "pending";
}

/**
 * Derives the dashboard status of a project from its open issues. Advisories in dev
 * dependencies only count with countDev; otherwise they are listed as build-only.
 */
export function summarize(
  hasBuild: boolean,
  issues: IssueRecord[],
  countDev = false,
  checked = true,
): StatusSummary {
  const open = issues.filter((i) => i.status === "open");
  const allVulns = open.filter((i) => i.kind === "vuln");
  const vulns = countDev ? allVulns : allVulns.filter((i) => !isDevVuln(i));
  const buildOnly = countDev ? [] : allVulns.filter(isDevVuln);
  const runtimeSecurity = open.filter((i) => i.kind === "runtime_security");
  const runtimeEol = open.filter((i) => i.kind === "runtime_eol");
  const vulnBySeverity: Partial<Record<Severity, number>> = {};
  for (const v of vulns) vulnBySeverity[v.severity] = (vulnBySeverity[v.severity] ?? 0) + 1;

  let status: ProjectStatus = "ok";
  if (!hasBuild) status = "none";
  else if (vulns.length > 0) status = "vulnerable";
  else if (runtimeSecurity.length || runtimeEol.length) status = "update";
  else if (!checked) status = "unchecked";

  return {
    status,
    runtimeSecurity,
    runtimeEol,
    vulns,
    buildOnly,
    vulnCount: vulns.length,
    vulnBySeverity,
    worstSeverity: maxSeverity(vulns.map((v) => v.severity)),
    stale: open.some((i) => i.kind === "stale"),
    staleIssue: open.find((i) => i.kind === "stale") ?? null,
  };
}

/**
 * Stale: an open stale issue. The hourly job opens it after staleDays, unless Coolify says
 * nothing was deployed since the last report; it opens right away for a deploy without one.
 */
export const isStale = (summary: Pick<StatusSummary, "stale">): boolean => summary.stale;
