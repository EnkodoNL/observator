// SPDX-License-Identifier: FSL-1.1-ALv2
import "server-only";
import { channelEvents, listChannels } from "@/lib/data/channels";
import { getOverview } from "@/lib/data/views";
import { env } from "@/lib/env";
import {
  staleReason,
  type RuntimeEolData,
  type RuntimeSecurityData,
  type StaleData,
} from "@/lib/issues/types";
import { runtimeLabel } from "@/lib/runtimes/labels";
import { kvGet, kvSet } from "@/lib/kv";
import { adminPb, toPbDate } from "@/lib/pb/admin";
import type { IssueRecord } from "@/lib/pb/types";
import { getSettings } from "@/lib/settings";
import { daysSince } from "@/lib/time";
import { MAX_ITEMS, runtimeTag, type Message, type MessageItem } from "./message";
import { enqueue } from "./publish";
import { processQueue } from "./queue";
import { digestDue } from "./schedule";
import { listDomains } from "@/lib/domains/data";
import { domainAttention, domainDetail } from "@/lib/domains/phase";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function buildDigest(now = new Date()): Promise<Message> {
  const [items, settings, watched] = await Promise.all([getOverview(), getSettings(), listDomains()]);
  const pb = await adminPb();
  const weekAgo = toPbDate(new Date(now.getTime() - 7 * 86_400_000));
  const resolved = await pb.collection("issues").getFullList<IssueRecord>({
    filter: pb.filter("status = 'resolved' && resolvedAt >= {:since}", { since: weekAgo }),
    fields: "id,kind,project",
  });
  const resolvedVulns = resolved.filter((i) => i.kind === "vuln").length;

  const attention: MessageItem[] = [];
  let advisories = 0;
  let runtimeUpdates = 0;
  for (const { project, latest, summary, lastBuildAt } of items) {
    const parts: string[] = [];
    let securityRelease = false;
    for (const issue of summary.runtimeSecurity) {
      const d = issue.data as unknown as RuntimeSecurityData;
      parts.push(`${runtimeLabel(d.runtime)} ${d.running} → ${d.moveTo ?? d.target}`);
      runtimeUpdates++;
      securityRelease ||= d.securityReleases.length > 0;
    }
    for (const issue of summary.runtimeEol) {
      const d = issue.data as unknown as RuntimeEolData;
      parts.push(`${runtimeLabel(d.runtime)} ${d.line} end-of-life`);
    }
    if (summary.vulnCount) {
      advisories += summary.vulnCount;
      const counts = (["critical", "high"] as const)
        .filter((s) => summary.vulnBySeverity[s])
        .map((s) => `${summary.vulnBySeverity[s]} ${s}`);
      parts.push(
        `${plural(summary.vulnCount, "advisory", "advisories")}${counts.length ? ` (${counts.join(", ")})` : ""}`,
      );
    }
    // The open stale issue, not the age: Coolify may know nothing was deployed since.
    if (summary.staleIssue)
      parts.push(
        staleReason(summary.staleIssue.data) === "deploy"
          ? "deployed without a report"
          : `no new build for ${daysSince(lastBuildAt) ?? (summary.staleIssue.data as unknown as StaleData).days} days`,
      );
    if (!latest) parts.push("never reported");
    if (parts.length) {
      // The worst advisory rates the project; without one, a runtime update says what it is.
      const tag = summary.worstSeverity
        ? { severity: summary.worstSeverity }
        : summary.runtimeSecurity.length
          ? runtimeTag(securityRelease)
          : {};
      attention.push({
        ...tag,
        title: project.name,
        detail: parts.join(" · "),
        url: `${env().APP_URL}/projects/${project.slug}`,
      });
    }
  }

  const domains = domainAttention(
    watched,
    { warnDays: settings.domainWarnDays, urgentDays: settings.domainUrgentDays },
    now,
  );
  for (const d of domains)
    attention.push({
      severity: d.phase === "remind" ? undefined : d.phase === "warn" ? "moderate" : "high",
      title: d.name,
      detail: [domainDetail(d, now), d.note].filter(Boolean).join(" · "),
      url: `${env().APP_URL}/domains`,
    });

  const versions = new Map<string, number>();
  for (const { latest } of items)
    for (const r of latest?.runtimes ?? []) {
      const key = `${r.name} ${r.version}`;
      versions.set(key, (versions.get(key) ?? 0) + 1);
    }
  const runtimeLine = [...versions]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([v, n]) => `${v} ×${n}`)
    .join(", ");

  const summary = [
    `${plural(items.length, "project")} watched.`,
    attention.length
      ? `${attention.length} need${attention.length === 1 ? "s" : ""} attention${
          runtimeUpdates || advisories || domains.length
            ? `: ${[
                runtimeUpdates && plural(runtimeUpdates, "runtime security update"),
                advisories && plural(advisories, "open advisory", "open advisories"),
                domains.length && plural(domains.length, "domain or certificate", "domains and certificates"),
              ]
                .filter(Boolean)
                .join(", ")}`
            : ""
        }.`
      : "Nothing needs attention.",
    resolvedVulns ? `${plural(resolvedVulns, "advisory", "advisories")} resolved this week.` : null,
    runtimeLine ? `Runtimes in use: ${runtimeLine}.` : null,
  ]
    .filter(Boolean)
    .join(" ");

  return {
    event: "digest.weekly",
    tone: attention.length ? "moderate" : "ok",
    title: attention.length
      ? `Weekly digest: ${plural(attention.length, "thing")} need${attention.length === 1 ? "s" : ""} attention`
      : "Weekly digest: all clear",
    summary,
    items: attention.slice(0, MAX_ITEMS),
    more: Math.max(0, attention.length - MAX_ITEMS),
    actions: [{ label: "Open Observator", url: env().APP_URL }],
  };
}

/** Sends the digest when it is due (or now, with force). Returns the week it was sent for. */
export async function sendDigestIfDue({ force = false } = {}): Promise<string | null> {
  const settings = await getSettings();
  if (!settings.digestEnabled && !force) return null;
  const last = await kvGet<string>("digest:lastWeek");
  const { due, week } = digestDue(new Date(), settings, last);
  if (!force && last === null) {
    // First run of a fresh install: start counting from this week instead of catching up.
    await kvSet("digest:lastWeek", week);
    return null;
  }
  if (!due && !force) return null;

  const channels = (await listChannels()).filter(
    (c) => c.enabled && channelEvents(c).includes("digest.weekly"),
  );
  if (channels.length) {
    const message = await buildDigest();
    const key = force ? `digest:${week}:${Date.now()}` : `digest:${week}`;
    for (const channel of channels) await enqueue(channel, "digest.weekly", key, message);
    void processQueue();
  }
  if (!force) await kvSet("digest:lastWeek", week);
  return week;
}
