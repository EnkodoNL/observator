// SPDX-License-Identifier: FSL-1.1-ALv2
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowSquareOutIcon, CaretLeftIcon } from "@phosphor-icons/react/ssr";
import { PackageName } from "@/components/package-name";
import { SeverityBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { IgnoreDialog } from "@/app/(app)/projects/[slug]/ignore-dialog";
import { Fix } from "@/app/(app)/projects/[slug]/vuln-list";
import { packageDetail, type PackageAdvisory } from "@/lib/data/packages";
import { outdatedLevel } from "@/lib/npm-latest";
import { packageNameFromSegments, projectPackageHref } from "@/lib/package-href";
import { cn } from "@/lib/utils";
import { requireUser } from "@/lib/auth/session";

export async function generateMetadata({ params }: PageProps<"/packages/[...name]">): Promise<Metadata> {
  return { title: packageNameFromSegments((await params).name) };
}

/** How many advisories show before the rest folds away. */
const SHOWN = 3;

function Advisory({ advisory: a }: { advisory: PackageAdvisory }) {
  return (
    <li className={cn("space-y-1 p-4", a.ignored && "opacity-60")}>
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={a.severity} />
        <a
          href={a.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-mono text-sm hover:underline pointer-coarse:py-2"
        >
          {a.osvId} <ArrowSquareOutIcon className="size-3.5 text-muted-foreground" />
        </a>
        {a.ignored && <span className="text-xs text-muted-foreground">ignored</span>}
      </div>
      {a.summary && <p className="text-sm">{a.summary}</p>}
      <p className="text-sm text-muted-foreground">
        Affects <span className="font-mono">{a.versions.join(", ")}</span> in{" "}
        {a.projects.map((p, i) => (
          <span key={p.slug}>
            {i > 0 && ", "}
            <Link href={`/projects/${p.slug}`} className="text-foreground hover:underline">
              {p.name}
            </Link>
          </span>
        ))}
        {a.fixedIn ? (
          <>
            {" "}
            · fixed in <span className="font-mono text-foreground">{a.fixedIn}</span>
          </>
        ) : (
          " · no fixed version yet"
        )}
      </p>
    </li>
  );
}

export default async function PackagePage({ params }: PageProps<"/packages/[...name]">) {
  await requireUser();
  const name = packageNameFromSegments((await params).name);
  const pkg = await packageDetail(name);
  if (!pkg) notFound();

  const projects = new Set(pkg.usages.map((u) => u.project.id)).size;
  const vulnerable = new Set(pkg.usages.filter((u) => u.severity).map((u) => u.version));
  const perVersion = pkg.versions.map((v) => ({
    version: v,
    projects: new Set(pkg.usages.filter((u) => u.version === v).map((u) => u.project.id)).size,
  }));

  return (
    <div className="space-y-8">
      <div>
        <Link
          href="/packages"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <CaretLeftIcon className="size-4" /> Packages
        </Link>
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h1 className="font-display text-3xl font-bold tracking-tight wrap-break-word">
            <PackageName name={pkg.name} />
          </h1>
          {pkg.ecosystem === "npm" && (
            <a
              href={`https://www.npmjs.com/package/${pkg.name}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              npm <ArrowSquareOutIcon className="size-3.5" />
            </a>
          )}
          {pkg.ecosystem === "Go" && (
            <a
              href={`https://pkg.go.dev/${pkg.name}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              pkg.go.dev <ArrowSquareOutIcon className="size-3.5" />
            </a>
          )}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Used by {projects} project{projects === 1 ? "" : "s"} in {pkg.versions.length} version
          {pkg.versions.length === 1 ? "" : "s"}
          {pkg.latest && (
            <>
              {" "}
              · latest on npm <span className="font-mono text-foreground">{pkg.latest}</span>
            </>
          )}
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {perVersion.map((v) => (
            <span
              key={v.version}
              className={cn(
                "rounded-md border px-2 py-0.5 font-mono text-xs",
                vulnerable.has(v.version) && "border-danger/40 bg-danger/5 text-danger",
              )}
            >
              {v.version}{" "}
              <span className="font-sans text-muted-foreground">
                {v.projects} project{v.projects === 1 ? "" : "s"}
              </span>
            </span>
          ))}
        </div>
      </div>

      {/* What to do comes first; the list of advisories is the evidence. */}
      {pkg.fixes.length > 0 && (
        <section className="space-y-3" aria-labelledby="fix">
          <h2 id="fix" className="font-display text-xl font-bold tracking-tight">
            How to fix it
          </h2>
          <ul className="divide-y border-y">
            {pkg.fixes.map(({ project, lockfile, group }) => (
              <li key={`${project.id}:${group.key}`} className="max-w-3xl space-y-3 py-4">
                <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <Link
                    href={projectPackageHref(project.slug, pkg.name)}
                    className="font-bold hover:underline pointer-coarse:py-2"
                  >
                    {project.name}
                  </Link>
                  <SeverityBadge severity={group.severity} className="text-sm" />
                  <span className="font-mono text-xs text-muted-foreground">
                    {group.versions.join(", ")}
                    {group.fix && ` to ${group.fix.fixedIn}`}
                  </span>
                </p>
                <Fix group={group} lockfile={lockfile} />
                <IgnoreDialog
                  projectId={project.id}
                  projectName={project.name}
                  pkg={pkg.name}
                  count={group.open}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="font-display text-xl font-bold tracking-tight">Where it is used</h2>
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="hidden md:table-cell">Pulled in by</TableHead>
                <TableHead className="text-right">Advisories</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pkg.usages.map((u) => {
                const outdated = outdatedLevel(u.version, pkg.latest);
                return (
                  <TableRow key={`${u.project.id}-${u.version}`} className="relative">
                    <TableCell>
                      <Link
                        href={
                          u.severity
                            ? projectPackageHref(u.project.slug, pkg.name)
                            : `/projects/${u.project.slug}?tab=packages`
                        }
                        className="font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                      >
                        {u.project.name}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-[13px]">
                      {u.version}
                      {outdated && (
                        <span
                          className={cn(
                            "ml-2 font-sans text-xs",
                            outdated === "major" ? "text-warn" : "text-muted-foreground",
                          )}
                          title={`Latest published version: ${pkg.latest}`}
                        >
                          {outdated}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {u.direct ? "direct" : "transitive"}
                      {u.dev && <span className="ml-1.5 text-quiet">dev</span>}
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs text-muted-foreground md:table-cell">
                      {!u.direct && (
                        // Truncates inside a block: a table cell ignores max-width and grows to its content.
                        <span className="block max-w-72 truncate" title={u.via.join(", ")}>
                          {u.via.join(", ")}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {u.severity ? (
                        <span className="inline-flex items-center gap-1.5">
                          <SeverityBadge severity={u.severity} quiet={u.dev} />
                          {u.advisories > 1 && (
                            <span className="text-xs text-muted-foreground">×{u.advisories}</span>
                          )}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">none</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </section>

      {pkg.advisories.length > 0 && (
        <section className="space-y-3" aria-labelledby="advisories">
          <h2 id="advisories" className="flex flex-wrap items-baseline gap-x-3">
            <span className="font-display text-xl font-bold tracking-tight">Advisories</span>
            <span className="text-sm text-muted-foreground">{pkg.advisories.length}</span>
          </h2>
          <ul className="divide-y rounded-md border">
            {pkg.advisories.slice(0, SHOWN).map((a) => (
              <Advisory key={a.osvId} advisory={a} />
            ))}
          </ul>
          {pkg.advisories.length > SHOWN && (
            <details className="group space-y-3">
              <summary className="cursor-pointer text-sm text-muted-foreground select-none hover:text-foreground pointer-coarse:py-2">
                <span className="group-open:hidden">{pkg.advisories.length - SHOWN} more</span>
                <span className="hidden group-open:inline">Fewer</span>
              </summary>
              <ul className="divide-y rounded-md border">
                {pkg.advisories.slice(SHOWN).map((a) => (
                  <Advisory key={a.osvId} advisory={a} />
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
    </div>
  );
}
