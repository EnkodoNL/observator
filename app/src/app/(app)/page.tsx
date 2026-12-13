// SPDX-License-Identifier: FSL-1.1-ALv2
import type { Metadata } from "next";
import Link from "next/link";
import { PlusIcon } from "@phosphor-icons/react/ssr";
import { AppBoard } from "@/components/app-board";
import { AttentionList, WaitingList } from "@/components/attention-list";
import { Button } from "@/components/ui/button";
import { appBoard } from "@/lib/app-board";
import { getOverview, type ProjectSummary } from "@/lib/data/views";
import { effectiveLabels, hasLabels } from "@/lib/labels";
import { getSettings } from "@/lib/settings";
import { listDomains } from "@/lib/domains/data";
import { domainAttention } from "@/lib/domains/phase";
import { triage, waitsUpstream } from "@/lib/triage";
import { cn } from "@/lib/utils";
import { requireUser } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Overview" };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const WORDS = ["Nothing", "One thing", "Two things", "Three things", "Four things", "Five things"];
/** The page's one sentence: how many causes need doing. */
const headline = (n: number) =>
  n === 0 ? "Nothing needs you." : `${WORDS[n] ?? `${n} things`} ${n === 1 ? "needs" : "need"} you.`;

const labelsOf = (i: ProjectSummary) => effectiveLabels(i.project);

/** Dashboard URL with the label filter. */
function dashboardHref(labels: string[]): string {
  const params = new URLSearchParams();
  for (const l of labels) params.append("label", l);
  const search = params.toString();
  return search ? `/?${search}` : "/";
}

export default async function DashboardPage({ searchParams }: PageProps<"/">) {
  await requireUser();
  const params = await searchParams;
  const [all, settings, watched] = await Promise.all([getOverview(), getSettings(), listDomains()]);

  const wanted = [params.label ?? []].flat().map(String);
  const filtered = wanted.length > 0;
  const allLabels = [...new Set(all.flatMap(labelsOf))].sort();
  const items = all.filter((i) => hasLabels(labelsOf(i), wanted));
  const shown = new Set(items.map((i) => i.project.id));
  const allDomains = domainAttention(
    watched,
    { warnDays: settings.domainWarnDays, urgentDays: settings.domainUrgentDays },
    new Date(),
  );
  // With a label filter, only domains of the projects shown; without one, the standalone ones too.
  const domains = filtered ? allDomains.filter((d) => d.projectIds.some((id) => shown.has(id))) : allDomains;
  // The board shows apps; Coolify's databases and services are on /projects. Their issues still
  // count in To do below, through triage over every project.
  const appItems = items.filter((i) => !i.project.coolifyKind);
  const resources = items.filter((i) => i.project.coolifyKind && !i.project.coolifyGoneAt);
  const databases = resources.filter((i) => i.project.coolifyKind === "database").length;
  const services = resources.length - databases;
  const resourcesNeedWork = resources.filter((i) =>
    ["vulnerable", "update"].includes(i.summary.status),
  ).length;
  const apps = appBoard(appItems, domains);
  const triaged = triage(items, domains);
  const causes = triaged.filter((c) => !waitsUpstream(c));
  const waiting = triaged.filter(waitsUpstream);
  // What the filter leaves out, so a filtered view never reads as an all-clear for everything.
  const inView = new Set(causes.map((c) => c.key));
  const elsewhere = filtered
    ? triage(all, allDomains).filter((c) => !waitsUpstream(c) && !inView.has(c.key)).length
    : 0;
  const noMatch = filtered && items.length === 0;

  const vulnerable = apps.filter((a) => a.advisories > 0).length;
  const runtimeFixes = causes.filter((c) => c.kind === "runtime_security" && c.security).length;
  const runtimePatches = causes.filter((c) => c.kind === "runtime_security" && !c.security).length;
  const stale = causes.find((c) => c.kind === "stale")?.projects.length ?? 0;
  const unchecked = apps.filter((a) => a.status === "unchecked" || a.status === "none").length;
  const title =
    all.length === 0
      ? "Nothing to watch yet."
      : noMatch
        ? "No project has these labels."
        : filtered && causes.length === 0
          ? "Nothing here needs you."
          : headline(causes.length);

  return (
    <div className="space-y-12">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="max-w-[62ch] space-y-3">
          <h1 className="font-display text-4xl leading-none font-bold tracking-tight sm:text-5xl">{title}</h1>
          {all.length > 0 && !noMatch && (
            <p className="text-muted-foreground">
              <b className="text-foreground">
                {vulnerable === 0 ? "No app" : `${vulnerable} of ${plural(apps.length, "app")}`}
              </b>{" "}
              {vulnerable === 1 || vulnerable === 0 ? "runs" : "run"} a vulnerable package in production.{" "}
              {runtimeFixes > 0 &&
                `${plural(runtimeFixes, "runtime")} ${runtimeFixes === 1 ? "has" : "have"} a security release waiting. `}
              {runtimePatches > 0 &&
                `${plural(runtimePatches, "runtime")} ${runtimePatches === 1 ? "has" : "have"} a newer patch. `}
              {waiting.length > 0 &&
                `${plural(waiting.length, "runtime fix", "runtime fixes")} ${waiting.length === 1 ? "waits" : "wait"} on upstream. `}
              {runtimeFixes + runtimePatches + waiting.length === 0 &&
                !causes.some((c) => c.kind === "runtime_eol") &&
                "Runtimes are all patched. "}
              {unchecked > 0 &&
                `${plural(unchecked, "app")} ${unchecked === 1 ? "has" : "have"} nothing checked yet. `}
              {stale > 0 &&
                `${plural(stale, "project")} ${stale === 1 ? "was" : "were"} deployed without a report. `}
              {domains.length > 0 &&
                `${plural(domains.length, "domain or certificate", "domains and certificates")} ${domains.length === 1 ? "needs" : "need"} renewing. `}
            </p>
          )}
        </div>
        <Button variant="outline" nativeButton={false} render={<Link href="/settings/projects" />}>
          <PlusIcon /> New project
        </Button>
      </div>

      {allLabels.length > 0 && (
        <div className="-mt-6 space-y-1">
          <nav className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm" aria-label="Filter by label">
            <span className="text-muted-foreground">Show only</span>
            {allLabels.map((l) => {
              const on = wanted.includes(l);
              return (
                <Link
                  key={l}
                  href={dashboardHref(on ? wanted.filter((w) => w !== l) : [...wanted, l])}
                  scroll={false}
                  aria-current={on ? "true" : undefined}
                  className={cn(
                    "rounded-sm underline-offset-[5px] outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring pointer-coarse:py-2.5",
                    on
                      ? "text-foreground underline decoration-primary decoration-2"
                      : "text-muted-foreground",
                  )}
                >
                  {l}
                </Link>
              );
            })}
          </nav>
          {filtered && (
            <p className="text-sm">
              {elsewhere > 0 && (
                <b>{`${plural(elsewhere, causes.length ? "more thing" : "thing")} ${elsewhere === 1 ? "needs" : "need"} you outside this filter. `}</b>
              )}
              <Link
                href={dashboardHref([])}
                scroll={false}
                className="font-bold text-primary underline-offset-4 hover:underline pointer-coarse:inline-block pointer-coarse:py-2.5"
              >
                Show all
              </Link>
            </p>
          )}
        </div>
      )}

      {all.length === 0 ? (
        <div className="border-y py-12">
          <p className="font-display text-lg font-bold">Add your first project</p>
          <p className="mt-1 max-w-md text-muted-foreground">
            Create a project, paste the snippet into its Dockerfile, and the next build reports its runtime
            version and packages here.
          </p>
          <Button className="mt-4" nativeButton={false} render={<Link href="/settings/projects" />}>
            <PlusIcon /> Create a project
          </Button>
        </div>
      ) : noMatch ? null : (
        <>
          <section className="space-y-3" aria-labelledby="todo">
            <h2 id="todo" className="font-display text-xl font-bold tracking-tight">
              To do
            </h2>
            <AttentionList causes={causes} />
            <WaitingList causes={waiting} />
          </section>

          <div className="space-y-4">
            {appItems.length === 0 ? (
              <p className="text-muted-foreground">
                {wanted.length ? `No app has all of ${wanted.join(", ")}.` : "No apps yet."}
              </p>
            ) : (
              <AppBoard apps={apps} />
            )}
            {resources.length > 0 && (
              <p className="text-sm text-muted-foreground">
                Plus {plural(databases, "Coolify database")} and {plural(services, "service")}
                {resourcesNeedWork > 0
                  ? `, ${resourcesNeedWork} of them with an update or advisory waiting`
                  : ""}
                : see{" "}
                <Link
                  href="/projects?kind=databases"
                  className="underline underline-offset-4 hover:text-foreground"
                >
                  databases
                </Link>{" "}
                and{" "}
                <Link
                  href="/projects?kind=services"
                  className="underline underline-offset-4 hover:text-foreground"
                >
                  services
                </Link>{" "}
                under Projects.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
