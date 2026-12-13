// SPDX-License-Identifier: FSL-1.1-ALv2
import { ArrowSquareOutIcon, CaretRightIcon } from "@phosphor-icons/react/ssr";
import { CodeBlock } from "@/components/code-block";
import { PackageName } from "@/components/package-name";
import { SeverityBadge } from "@/components/status";
import { packageAdvice } from "@/lib/advice";
import type { VulnIssueData } from "@/lib/issues/types";
import { coolifyPackageType, GITHUB_ECOSYSTEM, isCoolifyEcosystem } from "@/lib/ecosystems";
import { GO_ECOSYSTEM } from "@/lib/lockfile/go";
import { packageAnchor } from "@/lib/package-href";
import type { IssueRecord, LockfileType } from "@/lib/pb/types";
import { cn } from "@/lib/utils";
import { groupVulns, type VulnGroup } from "@/lib/vuln-groups";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** How many advisories a package shows before the rest folds away. */
const SHOWN = 3;

/** How the package got in, from any of its advisories: they share the dependency path. */
function origin(d: VulnIssueData): string {
  // A Go binary does not say which modules the app imports itself.
  if (d.ecosystem === GO_ECOSYSTEM) return d.direct ? "the program itself" : "Go module";
  if (d.ecosystem === GITHUB_ECOSYSTEM) return "the app itself";
  if (isCoolifyEcosystem(d.ecosystem)) return `${coolifyPackageType(d.ecosystem)} package in the image`;
  return d.direct ? "direct" : d.via.length ? `via ${d.via.join(", ")}` : "transitive";
}

/** Severity | package | installed | fixed in | advisories | how it got in; three columns on a phone. */
const GRID =
  "grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-baseline gap-x-4 md:grid-cols-[6rem_minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_5.5rem_minmax(0,1.3fr)]";

/** The one upgrade that closes a package's open advisories, or what to do without one. */
export function Fix({ group, lockfile }: { group: VulnGroup; lockfile: LockfileType }) {
  if (group.open === 0) return null;
  const advice = group.fix
    ? packageAdvice(group.fix, lockfile)
    : packageAdvice({ ...(group.issues[0].data as unknown as VulnIssueData), fixedIn: "" }, lockfile);
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        {group.open > 1 && <b className="text-foreground">Fix all {group.open}. </b>}
        {advice.text}
        {group.fix && group.unfixed > 0 && (
          <> {plural(group.unfixed, "advisory has", "advisories have")} no fixed version yet, so stay open.</>
        )}
      </p>
      {advice.snippets.map((snippet) => (
        <CodeBlock key={snippet.label} code={snippet.code} label={snippet.label} />
      ))}
    </div>
  );
}

function Group({
  group,
  lockfile,
  quiet,
  open,
  actions,
  groupActions,
}: {
  group: VulnGroup;
  lockfile: LockfileType;
  quiet?: boolean;
  open?: boolean;
  actions?: (issue: IssueRecord) => React.ReactNode;
  groupActions?: (group: VulnGroup) => React.ReactNode;
}) {
  const first = group.issues[0].data as unknown as VulnIssueData;
  const done = group.open === 0;
  const versions = group.versions.join(", ");
  const rest = group.issues.slice(SHOWN);
  const advisory = (issue: IssueRecord) => {
    const d = issue.data as unknown as VulnIssueData;
    const ignored = issue.status === "ignored";
    return (
      <li
        key={issue.id}
        className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm sm:grid-cols-[5.5rem_minmax(0,1fr)_auto]"
      >
        <SeverityBadge severity={issue.severity} quiet={quiet || ignored} />
        <span className={cn(ignored && "text-muted-foreground")}>
          {d.summary || "No summary available."}
          {!d.fixedIn && <span className="text-muted-foreground"> No fixed version yet.</span>}
        </span>
        <a
          href={d.url}
          target="_blank"
          rel="noreferrer"
          className="col-start-2 inline-flex items-center gap-1 justify-self-start font-mono text-xs text-primary hover:underline sm:col-start-3 pointer-coarse:py-2"
        >
          {d.osvId} <ArrowSquareOutIcon className="size-3" />
        </a>
        {actions && <span className="col-start-2 text-xs text-muted-foreground">{actions(issue)}</span>}
      </li>
    );
  };
  return (
    <li id={packageAnchor(group.package)} className="scroll-mt-20 border-b">
      <details className="group" open={open}>
        <summary
          className={cn(
            GRID,
            "-mx-2 cursor-pointer list-none rounded-sm px-2 py-3 text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring [&::-webkit-details-marker]:hidden",
            done && "text-muted-foreground",
          )}
        >
          <SeverityBadge severity={group.severity} quiet={quiet || done} />
          <span className="flex min-w-0 items-baseline gap-2">
            <CaretRightIcon className="size-3 shrink-0 self-center text-muted-foreground transition-transform group-open:rotate-90" />
            <span className="min-w-0">
              <b className="block wrap-break-word md:truncate" title={group.package}>
                <PackageName name={group.package} />
              </b>
              {/* On a phone the versions go under the name, so neither gets cut off. */}
              <span className="block font-mono text-xs wrap-break-word text-muted-foreground md:hidden">
                <span className="sr-only">installed </span>
                {versions}
                {group.fix && ` to ${group.fix.fixedIn}`}
              </span>
            </span>
          </span>
          {/* The column names are only drawn above the list, so each value says its own to a screen reader. */}
          <span className="hidden truncate font-mono text-xs md:block">
            <span className="sr-only">installed </span>
            {versions}
          </span>
          <span className="hidden truncate font-mono text-xs md:block">
            <span className="sr-only">fixed in </span>
            {group.fix ? group.fix.fixedIn : <span className="text-muted-foreground">none yet</span>}
          </span>
          <span className="text-right tabular-nums md:text-left">
            {group.open}
            <span className="sr-only"> open advisories</span>
            {group.open < group.issues.length && (
              <span className="text-muted-foreground"> +{group.issues.length - group.open} ignored</span>
            )}
          </span>
          <span className="hidden truncate text-muted-foreground md:block">{origin(first)}</span>
        </summary>

        <div className="mb-4 space-y-4 rounded-md bg-muted px-4 py-3 md:ml-[7rem]">
          {/* The fix comes first: it is what the row was opened for. */}
          {group.open > 0 && (
            <div className="space-y-3 border-b pb-4">
              <Fix group={group} lockfile={lockfile} />
              {groupActions?.(group)}
            </div>
          )}
          <ul className="space-y-3">{group.issues.slice(0, SHOWN).map(advisory)}</ul>
          {rest.length > 0 && (
            <details className="group/more">
              <summary className="cursor-pointer text-sm text-muted-foreground select-none hover:text-foreground pointer-coarse:py-2">
                <span className="group-open/more:hidden">
                  {plural(rest.length, "more advisory", "more advisories")}
                </span>
                <span className="hidden group-open/more:inline">Fewer</span>
              </summary>
              <ul className="mt-3 space-y-3">{rest.map(advisory)}</ul>
            </details>
          )}
        </div>
      </details>
    </li>
  );
}

/** A project's advisories, one row per package; a row opens to the fix and its advisories. */
export function VulnList({
  issues,
  empty,
  lockfile,
  quiet,
  openPackage,
  actions,
  groupActions,
}: {
  issues: IssueRecord[];
  empty: React.ReactNode;
  lockfile: LockfileType;
  /** For advisories that do not count: severities in grey. */
  quiet?: boolean;
  /** The package a link asked for: its row starts open. */
  openPackage?: string | null;
  actions?: (issue: IssueRecord) => React.ReactNode;
  /** Actions on a package as a whole, under its fix. */
  groupActions?: (group: VulnGroup) => React.ReactNode;
}) {
  if (issues.length === 0) return <p className="border-y py-4 text-muted-foreground">{empty}</p>;
  return (
    <div>
      <div
        className={cn(GRID, "hidden border-b pb-2 text-sm text-muted-foreground md:grid")}
        aria-hidden="true"
      >
        <span>Severity</span>
        <span>Package</span>
        <span>Installed</span>
        <span>Fixed in</span>
        <span>Advisories</span>
        <span>How it got in</span>
      </div>
      <ul className="border-t md:border-t-0">
        {groupVulns(issues).map((group) => (
          <Group
            key={group.key}
            group={group}
            lockfile={lockfile}
            quiet={quiet}
            open={group.package === openPackage}
            actions={actions}
            groupActions={groupActions}
          />
        ))}
      </ul>
    </div>
  );
}
