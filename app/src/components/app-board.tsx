// SPDX-License-Identifier: FSL-1.1-ALv2
import Link from "next/link";
import { CaretRightIcon } from "@phosphor-icons/react/ssr";
import { SEVERITY_TEXT } from "@/components/status";
import type { App, Service } from "@/lib/app-board";
import type { ProjectSummary } from "@/lib/data/views";
import type { RuntimeEolData } from "@/lib/issues/types";
import type { Severity } from "@/lib/pb/types";
import { primaryRuntime } from "@/lib/runtimes/labels";
import { countsText, worstCounted } from "@/lib/severity";
import { packageCheck, type PackageCheck } from "@/lib/status";
import { cn } from "@/lib/utils";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The least that is known about any of these: one unchecked server means not all is checked. */
function checkOf(items: ProjectSummary[]): PackageCheck {
  const all = items.map((i) => packageCheck(i.project, i.latest));
  return all.includes("unchecked") ? "unchecked" : all.includes("pending") ? "pending" : "checked";
}

/** What to say when there is no advisory: "clean" only when the packages were looked up. */
const NONE: Record<PackageCheck, string> = {
  checked: "clean",
  pending: "check pending",
  unchecked: "packages not checked",
};

/** "2 high, 10 moderate" in the colour of the worst; otherwise build-only, clean or not checked. */
function Advisories({
  counts,
  buildOnly,
  built,
  check,
  stale,
  silent,
}: {
  counts: Partial<Record<Severity, number>>;
  buildOnly: number;
  built: boolean;
  check: PackageCheck;
  stale: boolean;
  silent: boolean;
}) {
  if (!built) return <span className="text-muted-foreground">no build yet</span>;
  const worst = worstCounted(counts);
  const text = worst ? countsText(counts) : buildOnly ? `${buildOnly} build-only` : NONE[check];
  return (
    <span
      className={cn(
        worst ? SEVERITY_TEXT[worst] : buildOnly ? "text-quiet" : "text-muted-foreground",
        worst && "font-bold",
      )}
    >
      {text}
      {silent ? (
        <span className="font-normal text-warn">, deployed without a report</span>
      ) : (
        stale && <span className="font-normal text-muted-foreground">, no new build</span>
      )}
    </span>
  );
}

/** What the runtime needs, in a word, or null. */
function runtimeNeed(item: ProjectSummary): "end of life" | "update" | null {
  if (item.summary.runtimeEol.some((i) => (i.data as unknown as RuntimeEolData).phase === "eol"))
    return "end of life";
  return item.summary.runtimeSecurity.length ? "update" : null;
}

function Runtime({ item }: { item: ProjectSummary }) {
  const lead = primaryRuntime(item.latest?.runtimes);
  if (!item.latest) return null;
  if (!lead) return <span className="text-muted-foreground">no runtime</span>;
  const need = runtimeNeed(item);
  return (
    <span className={cn("font-mono text-xs", need ? "text-warn" : "text-muted-foreground")}>
      {lead.name} {lead.version}
      {need && <span className="font-sans font-bold"> {need}</span>}
    </span>
  );
}

const ROW = "grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 py-2 text-sm";
/** With a runtime column, where the row is wide enough. */
const WIDE = "sm:grid-cols-[minmax(0,1fr)_12rem_minmax(8rem,auto)]";
/** The advisories keep the top right, wherever the runtime goes. */
const COUNTS = "col-start-2 row-start-1 text-right";

/** A column where there is room; on a phone it only shows, under the name, when it needs work. */
function runtimeCell(item: ProjectSummary | null, compact: boolean | undefined): string {
  if (compact) return "hidden";
  return item && runtimeNeed(item)
    ? "col-start-1 row-start-2 sm:col-start-2 sm:row-start-1"
    : "hidden sm:col-start-2 sm:row-start-1 sm:block";
}
const ROW_LINK =
  "-mx-2 rounded-sm px-2 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring";

function ServiceRows({ service, compact }: { service: Service; compact?: boolean }) {
  const [first] = service.servers;
  const row = cn(ROW, !compact && WIDE);
  const counts = cn(COUNTS, !compact && "sm:col-start-3");
  if (service.servers.length === 1) {
    return (
      <li className="border-t first:border-t-0">
        <Link href={`/projects/${first.project.slug}`} className={cn(row, ROW_LINK)}>
          <span className="truncate">{service.name}</span>
          <span className={runtimeCell(first, compact)}>
            <Runtime item={first} />
          </span>
          <span className={counts}>
            <Advisories
              counts={service.counts}
              buildOnly={service.buildOnly}
              built={Boolean(first.latest)}
              check={checkOf(service.servers)}
              stale={service.stale}
              silent={service.silent}
            />
          </span>
        </Link>
      </li>
    );
  }
  return (
    <li className="border-t first:border-t-0">
      <div className={row}>
        <span className="truncate">
          {service.name} <span className="text-muted-foreground">on {service.servers.length} servers</span>
        </span>
        <span className={runtimeCell(null, compact)} />
        <span className={counts}>
          <Advisories
            counts={service.counts}
            buildOnly={service.buildOnly}
            built
            check={checkOf(service.servers)}
            stale={service.stale}
            silent={service.silent}
          />
        </span>
      </div>
      <ul className="mb-2 ml-1 border-l pl-3">
        {service.servers.map((s) => (
          <li key={s.project.id}>
            <Link href={`/projects/${s.project.slug}`} className={cn(row, ROW_LINK, "py-1")}>
              <span className="truncate font-mono text-xs text-muted-foreground">
                {s.project.instance || s.project.name}
              </span>
              <span className={runtimeCell(s, compact)}>
                <Runtime item={s} />
              </span>
              <span className={cn(counts, "text-xs")}>
                <Advisories
                  counts={s.summary.vulnBySeverity}
                  buildOnly={s.summary.buildOnly.length}
                  built={Boolean(s.latest)}
                  check={checkOf([s])}
                  stale={false}
                  silent={false}
                />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </li>
  );
}

/** What the app as a whole needs, in a few words. */
function headline(app: App): { text: string; className: string } {
  if (app.advisories)
    return {
      text: `${app.advisories} in production`,
      className: SEVERITY_TEXT[app.worstSeverity ?? "unknown"],
    };
  if (app.status === "update") return { text: "Runtime update", className: "text-warn" };
  if (app.domains.length) {
    const d = app.domains[0];
    return {
      text:
        d.target === "certificate"
          ? "Certificate"
          : d.phase === "remind"
            ? "Domain reminder"
            : "Domain expiring",
      className:
        d.phase === "remind" ? "text-muted-foreground" : d.phase === "warn" ? "text-warn" : "text-danger",
    };
  }
  if (app.silent) return { text: "No report", className: "text-warn" };
  return { text: "", className: "" };
}

function Panel({ app }: { app: App }) {
  const h = headline(app);
  return (
    <article className="min-w-0 rounded-md border bg-card px-4 pt-3 pb-2 sm:px-5">
      <header className="flex items-baseline justify-between gap-3 pb-1">
        <h3 className="truncate font-display text-xl font-bold tracking-tight">{app.name}</h3>
        <span className={cn("shrink-0 text-sm font-bold", h.className)}>{h.text}</span>
      </header>
      <ul>
        {app.services.map((s) => (
          <ServiceRows key={s.key} service={s} />
        ))}
      </ul>
    </article>
  );
}

function inOrderSummary(app: App): string {
  const servers = app.services.reduce((n, s) => n + s.servers.length, 0);
  const parts = [
    plural(app.services.length, "service") + (servers > app.services.length ? ` on ${servers} servers` : ""),
  ];
  if (app.status === "none") parts.push("waiting for a first build");
  if (app.status === "unchecked") parts.push("nothing Observator can check yet");
  else if (app.status === "ok" && checkOf(app.services.flatMap((s) => s.servers)) === "unchecked")
    parts.push("packages not checked");
  if (app.buildOnly) parts.push(`${app.buildOnly} build-only`);
  return parts.join(", ");
}

/** Apps with nothing to do, one line each, opening per app. */
function Index({ id, title, apps }: { id: string; title: string; apps: App[] }) {
  if (apps.length === 0) return null;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="font-display text-xl font-bold tracking-tight">
        {title}
      </h2>
      {/* grid-cols-1: without it the phone gets a column as wide as the longest summary. */}
      <ul className="grid grid-cols-1 gap-x-8 border-t sm:grid-cols-2 lg:grid-cols-3">
        {apps.map((app) => (
          <li key={app.key} className="min-w-0 border-b">
            <details className="group">
              <summary className="flex cursor-pointer list-none items-baseline gap-2 py-2.5 outline-none select-none focus-visible:ring-3 focus-visible:ring-ring pointer-coarse:py-3 [&::-webkit-details-marker]:hidden">
                <CaretRightIcon className="size-3 shrink-0 self-center text-muted-foreground transition-transform group-open:rotate-90" />
                <b className="truncate font-display">{app.name}</b>
                <span
                  className="ml-auto truncate pl-2 text-right text-sm text-muted-foreground"
                  title={inOrderSummary(app)}
                >
                  {inOrderSummary(app)}
                </span>
              </summary>
              <ul className="pb-2">
                {app.services.map((s) => (
                  <ServiceRows key={s.key} service={s} compact />
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Apps that need work as panels; the rest as a short index, the unchecked ones apart. */
export function AppBoard({ apps }: { apps: App[] }) {
  const work = apps.filter((a) => a.needsWork);
  const fine = apps.filter((a) => !a.needsWork && a.status === "ok");
  // No findings because nothing was looked at is not the same as in order.
  const unknown = apps.filter((a) => !a.needsWork && a.status !== "ok");
  return (
    <div className="space-y-12">
      {work.length > 0 && (
        <section aria-labelledby="needs-work" className="space-y-3">
          <h2 id="needs-work" className="font-display text-xl font-bold tracking-tight">
            Needs work
          </h2>
          <div className="grid gap-4 lg:grid-cols-2">
            {work.map((app) => (
              <Panel key={app.key} app={app} />
            ))}
          </div>
        </section>
      )}
      <Index id="in-order" title="In order" apps={fine} />
      <Index id="not-checked" title="Not checked yet" apps={unknown} />
    </div>
  );
}
