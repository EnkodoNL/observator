// SPDX-License-Identifier: FSL-1.1-ALv2
import type { DomainEvent, IssueEvent } from "@/lib/issues/events";
import { domainDetail, worse } from "@/lib/domains/phase";
import type { ExpiryPhase } from "@/lib/pb/types";
import {
  staleReason,
  type RuntimeEolData,
  type RuntimeSecurityData,
  type StaleData,
  type VulnIssueData,
} from "@/lib/issues/types";
import { coolifyPackageType, GITHUB_ECOSYSTEM, isCoolifyEcosystem } from "@/lib/ecosystems";
import { runtimeLabel, updateAction } from "@/lib/runtimes/labels";
import type { Severity } from "@/lib/pb/types";
import { maxSeverity, severityRank } from "@/lib/severity";
import { formatDate } from "@/lib/time";
import { MAX_ITEMS, runtimeTag, type Message, type MessageAction, type MessageItem } from "./message";

export interface ProjectInfo {
  name: string;
  slug: string;
  canRedeploy: boolean;
}

export interface RenderContext {
  appUrl: string;
  projects: Map<string, ProjectInfo>;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function projectActions(ctx: RenderContext, projectIds: string[], tab?: string): MessageAction[] {
  const unique = [...new Set(projectIds)];
  if (unique.length !== 1) return [{ label: "Open Observator", url: ctx.appUrl }];
  const p = ctx.projects.get(unique[0]);
  if (!p) return [{ label: "Open Observator", url: ctx.appUrl }];
  const base = `${ctx.appUrl}/projects/${p.slug}`;
  const actions: MessageAction[] = [{ label: "Open project", url: tab ? `${base}?tab=${tab}` : base }];
  if (p.canRedeploy) actions.push({ label: "Redeploy", url: `${base}?redeploy=1` });
  return actions;
}

function cap(items: MessageItem[]): { items: MessageItem[]; more: number } {
  return { items: items.slice(0, MAX_ITEMS), more: Math.max(0, items.length - MAX_ITEMS) };
}

const name = (ctx: RenderContext, id: string) => ctx.projects.get(id)?.name ?? "unknown project";

function severityCounts(events: IssueEvent[]): string {
  const order: Severity[] = ["critical", "high", "moderate", "low", "unknown"];
  return order
    .map((s) => [s, events.filter((e) => e.severity === s).length] as const)
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${s}`)
    .join(", ");
}

/**
 * One message for all events of one type in one run, so ten new advisories in a build,
 * or one Node.js security release that affects four projects, become a single message.
 */
export function renderEvents(type: IssueEvent["type"], events: IssueEvent[], ctx: RenderContext): Message {
  const projectIds = events.map((e) => e.projectId);
  const projects = [...new Set(projectIds)];
  const reminder = events.every((e) => e.reminder);
  const prefix = reminder ? "Still open: " : "";

  switch (type) {
    case "runtime.security_update": {
      // A security release (Node, Go), or only a newer patch (endoflife.date has no security flag).
      const isSecurity = (d: RuntimeSecurityData) => d.securityReleases.length > 0;
      const items = events.map((e) => {
        const d = e.data as unknown as RuntimeSecurityData;
        return {
          ...runtimeTag(isSecurity(d)),
          title: name(ctx, e.projectId),
          detail: `runs ${runtimeLabel(d.runtime)} ${d.running}${d.moveTo ? ", past end of life" : ""}; ${updateAction(d)}`,
          url: `${ctx.appUrl}/projects/${ctx.projects.get(e.projectId)?.slug ?? ""}`,
        };
      });
      const all = events.map((e) => e.data as unknown as RuntimeSecurityData);
      const security = all.some(isSecurity);
      const kind = security ? "security update" : "update";
      const runtimes = [...new Set(all.map((d) => runtimeLabel(d.runtime)))].join(" and ");
      // Patches to move to; a line past its end of life is left instead.
      const targets = [...new Set(all.filter((d) => !d.moveTo).map((d) => d.target))];
      const first = all[0];
      const why = first.moveTo
        ? `${runtimeLabel(first.runtime)} ${first.line} is past end of life, so a newer line is the fix.`
        : isSecurity(first)
          ? `${first.securityReleases.at(-1)} is a security release.`
          : `${first.target} is the newest patch of ${first.line}.`;
      return {
        event: type,
        tone: security ? "high" : "moderate",
        title:
          projects.length === 1 && events.length === 1
            ? `${prefix}${runtimeLabel(first.runtime)} ${kind} for ${name(ctx, projects[0])}: ${first.moveTo ?? first.target}`
            : `${prefix}${runtimes} ${kind} for ${plural(projects.length, "project")}`,
        summary:
          projects.length === 1 && events.length === 1
            ? `${name(ctx, projects[0])} runs ${runtimeLabel(first.runtime)} ${first.running}. ${why} ${updateAction(first).replace(/^./, (c) => c.toUpperCase())}.`
            : targets.length
              ? `A newer ${runtimes} ${security ? "security release" : "patch"} is out (${targets.join(", ")}). These projects still run an older version:`
              : `These projects run a ${runtimes} release line past its end of life:`,
        ...cap(projects.length === 1 && events.length === 1 ? [] : items),
        actions:
          projects.length === 1
            ? projectActions(ctx, projects)
            : [{ label: "Runtimes overview", url: `${ctx.appUrl}/runtimes` }],
      };
    }

    case "runtime.eol": {
      const items = events.map((e) => {
        const d = e.data as unknown as RuntimeEolData;
        return {
          severity: e.severity,
          title: name(ctx, e.projectId),
          detail: `${
            d.phase === "eol"
              ? `${runtimeLabel(d.runtime)} ${d.line} has been end-of-life since ${d.end}`
              : `${runtimeLabel(d.runtime)} ${d.line} ends on ${d.end}`
          }${d.image ? ` (image ${d.image.name})` : ""}`,
        };
      });
      const d = events[0].data as unknown as RuntimeEolData;
      const label = runtimeLabel(d.runtime);
      return {
        event: type,
        tone: events.some((e) => (e.data as unknown as RuntimeEolData).phase === "eol") ? "high" : "moderate",
        title:
          d.phase === "eol"
            ? `${prefix}${label} ${d.line} is end-of-life (${plural(projects.length, "project")})`
            : `${prefix}${label} ${d.line} reaches end-of-life on ${d.end}`,
        summary:
          d.phase === "eol"
            ? `These projects run a ${label} release line that no longer gets security fixes. Move them to a supported line.`
            : `These projects run a ${label} release line that stops getting security fixes within 30 days.`,
        ...cap(items),
        actions: projectActions(ctx, projectIds),
      };
    }

    case "vuln.new":
    case "vuln.resolved": {
      const resolved = type === "vuln.resolved";
      const sorted = [...events].sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
      const items = sorted.map((e) => {
        const d = e.data as unknown as VulnIssueData;
        const where = projects.length > 1 ? `${name(ctx, e.projectId)}: ` : "";
        // A direct Go component is the program itself (lockfile/go.ts); GitHub is an app in a
        // Coolify service; coolify:<type> is a package Coolify's scan found in an image.
        const via =
          d.ecosystem === GITHUB_ECOSYSTEM
            ? "the app itself"
            : isCoolifyEcosystem(d.ecosystem)
              ? `${coolifyPackageType(d.ecosystem)} package in the image`
              : d.direct
                ? d.ecosystem === "Go"
                  ? "the program itself"
                  : "direct"
                : d.via?.length
                  ? `via ${d.via.join(", ")}`
                  : "transitive";
        return {
          severity: e.severity,
          title: `${where}${d.package}@${d.version}`,
          detail: resolved
            ? `${d.summary || d.osvId} (${d.osvId})`
            : [
                d.summary || d.osvId,
                d.fixedIn ? `fixed in ${d.fixedIn}` : "no fix yet",
                via,
                d.dev ? "dev" : null,
              ]
                .filter(Boolean)
                .join(" · "),
          url: d.url,
        };
      });
      const where =
        projects.length === 1
          ? `in ${name(ctx, projects[0])}`
          : `across ${plural(projects.length, "project")}`;
      return {
        event: type,
        tone: resolved ? "ok" : (maxSeverity(events.map((e) => e.severity)) ?? "unknown"),
        title: resolved
          ? `${plural(events.length, "vulnerability", "vulnerabilities")} resolved ${where}`
          : `${prefix}${plural(events.length, "new vulnerability", "new vulnerabilities")} ${where}`,
        summary: resolved
          ? "The latest build no longer contains these advisories."
          : `${severityCounts(events)}. Upgrade to the fixed versions, or ignore an advisory in Observator if it does not apply.`,
        ...cap(items),
        actions: projectActions(ctx, projectIds),
      };
    }

    case "project.stale": {
      // "deploy": Coolify deployed and no report came, a real problem. "age": only no new build,
      // which needs nothing unless something was deployed; said once and plainly.
      const silent = events.filter((e) => staleReason(e.data) === "deploy");
      const stale = (e: (typeof events)[number]) => e.data as unknown as StaleData;
      if (silent.length > 0) {
        const silentProjects = [...new Set(silent.map((e) => e.projectId))];
        const deployed = (e: (typeof events)[number]) => {
          const d = stale(e).deploy;
          return d
            ? `deployed ${formatDate(new Date(d.at))}${d.commit ? ` (commit ${d.commit.slice(0, 7)})` : ""}`
            : "deployed";
        };
        return {
          event: type,
          tone: "moderate",
          title:
            silentProjects.length === 1
              ? `${prefix}${name(ctx, silentProjects[0])} was deployed without a report`
              : `${prefix}${plural(silentProjects.length, "project")} deployed without a report`,
          summary: `${
            silentProjects.length === 1
              ? `Coolify ${deployed(silent[0])}, but no report arrived. Most likely the build came fully from cache`
              : "Coolify deployed them, but no report arrived. Most likely the builds came fully from cache"
          }: a commit that only touched other files, such as another app in the same repo, reuses every layer, the reporter's too. Watch Paths in Coolify keep such commits from deploying the app. Otherwise check the snippet, the key and the reporter: an old reporter image cached on the build server is a common cause (docker pull it there).`,
          ...cap(
            silentProjects.length === 1
              ? []
              : silent.map((e) => ({ title: name(ctx, e.projectId), detail: deployed(e) })),
          ),
          actions: projectActions(ctx, silentProjects, "builds"),
        };
      }
      const days = stale(events[0]).days;
      return {
        event: type,
        tone: "low",
        title:
          projects.length === 1
            ? `${prefix}${name(ctx, projects[0])}: no new build in ${days} days`
            : `${prefix}${plural(projects.length, "project")}: no new build in ${days}+ days`,
        summary:
          "Observator keeps checking the versions they reported last, so this needs nothing unless one was deployed since: then its report did not arrive. Check the snippet, the key and the reporter. A Coolify deploy webhook with read permission lets Observator tell the difference.",
        ...cap(
          projects.length === 1
            ? []
            : events.map((e) => ({
                title: name(ctx, e.projectId),
                detail: `last build ${stale(e).days} days ago`,
              })),
        ),
        actions: projectActions(ctx, projectIds, "builds"),
      };
    }
  }
}

export function testMessage(appUrl: string): Message {
  return {
    event: "vuln.new",
    tone: "info",
    title: "Observator test notification",
    summary: "If you can read this, the channel works. Real messages look like this one.",
    items: [
      {
        ...runtimeTag(true),
        title: "example-app",
        detail: "runs Node.js 22.11.0; pin node:22.23.4-alpine and redeploy",
      },
      {
        severity: "critical",
        title: "minimist@1.2.5",
        detail: "Prototype Pollution · fixed in 1.2.6 · direct",
      },
    ],
    more: 0,
    actions: [{ label: "Open Observator", url: appUrl }],
  };
}

const PHASE_TONE: Record<ExpiryPhase, Message["tone"]> = {
  ok: "ok",
  remind: "info",
  warn: "moderate",
  urgent: "high",
  expired: "critical",
};
const PHASE_SEVERITY: Record<ExpiryPhase, Severity | undefined> = {
  ok: undefined,
  remind: undefined,
  warn: "moderate",
  urgent: "high",
  expired: "critical",
};

/** One message for the domains and certificates that reached a worse phase in one run. */
export function renderDomainEvents(events: DomainEvent[], ctx: RenderContext): Message {
  const worst = events.reduce<ExpiryPhase>((a, e) => (worse(e.phase, a) ? e.phase : a), "ok");
  const items = events.map((e) => ({
    severity: PHASE_SEVERITY[e.phase],
    title: e.name,
    detail: [domainDetail(e), e.note, ...e.projectIds.map((id) => name(ctx, id))].filter(Boolean).join(" · "),
  }));
  const reminders = events.every((e) => e.phase === "remind");
  const one = events.length === 1 ? events[0] : null;
  return {
    event: "domain.expiring",
    tone: PHASE_TONE[worst],
    title: one
      ? `${one.name}: ${domainDetail(one)}`
      : `${plural(events.length, "domain or certificate", "domains and certificates")} need attention`,
    summary: reminders
      ? "The reminder you set for this domain is due."
      : "Renew in time, or check why the certificate did not renew itself.",
    ...cap(items),
    actions: [{ label: "Domains", url: `${ctx.appUrl}/domains` }],
  };
}
