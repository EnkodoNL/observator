// SPDX-License-Identifier: FSL-1.1-ALv2
import Link from "next/link";
import { ArrowRightIcon } from "@phosphor-icons/react/ssr";
import { SEVERITY_TEXT } from "@/components/status";
import { runtimeLabel } from "@/lib/runtimes/labels";
import { domainDetail } from "@/lib/domains/phase";
import { SEVERITY_LABEL } from "@/lib/severity";
import type { Cause, ProjectRef } from "@/lib/triage";
import { cn } from "@/lib/utils";

const SHOWN = 5;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The first column: how bad, or what kind of chore. */
function kind(c: Cause): string {
  switch (c.kind) {
    case "package":
      return SEVERITY_LABEL[c.severity];
    case "runtime_security":
      return c.security ? "Security" : "Update";
    case "runtime_eol":
      return c.phase === "eol" ? "End of life" : "EOL soon";
    case "domain":
      return c.phase === "remind" ? "Reminder" : c.target === "certificate" ? "Certificate" : "Domain";
    case "stale":
      return "No report";
  }
}

/** The thing, and what to move it to. */
function what(c: Cause): React.ReactNode {
  const to = (from: string, target: string | null) => (
    <span className="ml-2 font-mono text-xs text-muted-foreground">
      {from}
      {target && ` to ${target}`}
    </span>
  );
  switch (c.kind) {
    case "package":
      return (
        <>
          <b>{c.package}</b>
          {to(c.versions.join(", "), c.fixedIn)}
        </>
      );
    case "runtime_security":
      return (
        <>
          <b>{runtimeLabel(c.runtime)}</b>
          {to(c.running, c.target)}
        </>
      );
    case "runtime_eol":
      return (
        <>
          <b>
            {runtimeLabel(c.runtime)} {c.line}
          </b>
          <span className="ml-2 text-muted-foreground">
            {c.phase === "eol" ? "is past end of life" : `reaches end of life on ${c.end}`}
          </span>
        </>
      );
    case "domain":
      return (
        <>
          <b>{c.name}</b>
          <span className="ml-2 text-muted-foreground">{domainDetail(c)}</span>
        </>
      );
    case "stale":
      return <b>Deployed without a report</b>;
  }
}

function why(c: Cause): string | null {
  switch (c.kind) {
    case "package":
      return plural(c.advisories, "advisory", "advisories");
    case "runtime_eol":
      return c.missesSecurity ? "missing security fixes" : null;
    case "runtime_security":
      return c.security ? "a security release" : "a newer patch";
    case "stale":
      return "Coolify deployed it, no report arrived: most likely a fully cached build (set Watch Paths in Coolify), otherwise check the snippet, the key and the reporter";
    default:
      return null;
  }
}

/** What the row is about, for the link's name when it is read on its own. */
function subject(c: Cause): string {
  switch (c.kind) {
    case "package":
      return c.package;
    case "runtime_security":
    case "runtime_eol":
      return `${runtimeLabel(c.runtime)} ${c.running}`;
    case "domain":
      return c.name;
    case "stale":
      return c.projects.map((p) => p.name).join(", ");
  }
}

function Projects({ projects }: { projects: ProjectRef[] }) {
  const shown = projects.slice(0, 3);
  return (
    <>
      {shown.map((p, i) => (
        <span key={p.slug}>
          {i > 0 && ", "}
          <Link
            href={`/projects/${p.slug}`}
            // Above the row's own link, so a project name still goes to that project.
            className="relative z-10 underline-offset-4 hover:text-foreground hover:underline pointer-coarse:inline-block pointer-coarse:py-1"
          >
            {p.name}
          </Link>
        </span>
      ))}
      {projects.length > shown.length && ` and ${projects.length - shown.length} more`}
    </>
  );
}

function Row({ cause }: { cause: Cause }) {
  const reason = why(cause);
  return (
    <li className="relative grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-x-4 gap-y-0.5 py-3 has-[a:hover]:bg-muted/60 sm:grid-cols-[6.5rem_minmax(0,1fr)_auto]">
      <span
        className={cn(
          "text-sm font-bold",
          cause.kind === "package" ||
            cause.kind === "runtime_security" ||
            cause.kind === "domain" ||
            (cause.kind === "runtime_eol" && cause.missesSecurity)
            ? SEVERITY_TEXT[cause.severity]
            : "text-warn",
        )}
      >
        {kind(cause)}
      </span>
      <span className="min-w-0">{what(cause)}</span>
      {cause.href && (
        <Link
          href={cause.href}
          // The link covers the row, so the whole row is the target.
          className="col-start-2 row-start-3 inline-flex items-center gap-1 justify-self-start text-sm font-bold text-primary underline-offset-4 outline-none after:absolute after:inset-0 after:rounded-sm hover:underline focus-visible:after:ring-3 focus-visible:after:ring-ring focus-visible:after:ring-inset sm:col-start-3 sm:row-start-1 sm:justify-self-end"
        >
          {cause.kind !== "domain" && cause.projects.length > 1 ? "Where and how" : "Open"}
          <span className="sr-only">: {subject(cause)}</span>
          <ArrowRightIcon className="size-3.5" />
        </Link>
      )}
      <span className="col-start-2 text-sm text-muted-foreground">
        {cause.kind === "domain" ? (
          <>
            {cause.note}
            {cause.note && cause.projects.length > 0 && " · "}
            <Projects projects={cause.projects} />
          </>
        ) : (
          <>
            {reason && `${reason} in `}
            <Projects projects={cause.projects} />
          </>
        )}
      </span>
    </li>
  );
}

/**
 * Runtime fixes that come with an app's next release, as for Node.js inside an app's image that
 * already runs its newest release: nothing to do yet, so apart from the list and quiet.
 */
export function WaitingList({ causes }: { causes: Cause[] }) {
  if (causes.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm text-muted-foreground">
      {causes.map((c) => (
        <li key={c.key}>
          Waiting on upstream: {what(c)} in <Projects projects={c.projects} />.{" "}
          {c.projects.length === 1 ? "It already runs its" : "They already run their"} newest release; the fix
          comes with the next one.
        </li>
      ))}
    </ul>
  );
}

/** What needs doing, heaviest first; beyond five it folds away. */
export function AttentionList({ causes }: { causes: Cause[] }) {
  if (causes.length === 0)
    return (
      <p className="border-y py-4 text-muted-foreground">
        Nothing to do. Runtimes are patched and no package in production has an open advisory.
      </p>
    );
  const rest = causes.slice(SHOWN);
  return (
    <div>
      <ul className="divide-y border-y">
        {causes.slice(0, SHOWN).map((c) => (
          <Row key={c.key} cause={c} />
        ))}
      </ul>
      {rest.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer py-2 text-sm text-muted-foreground select-none hover:text-foreground">
            <span className="group-open:hidden">{plural(rest.length, "more thing")}</span>
            <span className="hidden group-open:inline">Fewer</span>
          </summary>
          <ul className="divide-y border-b">
            {rest.map((c) => (
              <Row key={c.key} cause={c} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
