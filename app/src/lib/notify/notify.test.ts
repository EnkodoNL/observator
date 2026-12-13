// SPDX-License-Identifier: FSL-1.1-ALv2
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { DomainEvent, IssueEvent } from "@/lib/issues/events";
import { describeFetchError, request } from "./channels/types";
import { signWebhook } from "./channels/webhook";
import { toMarkdown, toPlainText } from "./message";
import { countedEvents, domainEventsForChannel } from "./publish";
import { remindable } from "./reminders";
import { renderDomainEvents, renderEvents, type RenderContext } from "./render";

const ctx: RenderContext = {
  appUrl: "https://obs.example.com",
  projects: new Map([
    ["p1", { name: "api", slug: "api", canRedeploy: true }],
    ["p2", { name: "worker", slug: "worker", canRedeploy: false }],
  ]),
};

const vuln = (projectId: string, pkg: string, severity: IssueEvent["severity"]): IssueEvent => ({
  type: "vuln.new",
  projectId,
  kind: "vuln",
  key: `vuln:X:${pkg}`,
  revision: "",
  severity,
  title: pkg,
  occurredAt: "2026-10-25T00:00:00.000Z",
  data: {
    package: pkg,
    version: "1.0.0",
    osvId: "GHSA-x",
    aliases: [],
    summary: "Bad",
    fixedIn: "1.0.1",
    url: "https://osv.dev/x",
    direct: true,
    dev: false,
    via: [],
  },
});

describe("renderEvents", () => {
  it("bundles advisories of one build into one message, worst first", () => {
    const msg = renderEvents(
      "vuln.new",
      [vuln("p1", "a", "low"), vuln("p1", "b", "critical"), vuln("p1", "c", "high")],
      ctx,
    );
    expect(msg.title).toBe("3 new vulnerabilities in api");
    expect(msg.tone).toBe("critical");
    expect(msg.items.map((i) => i.title)).toEqual(["b@1.0.0", "c@1.0.0", "a@1.0.0"]);
    expect(msg.actions.map((a) => a.label)).toEqual(["Open project", "Redeploy"]);
    expect(msg.actions[1].url).toBe("https://obs.example.com/projects/api?redeploy=1");
  });

  it("caps long lists", () => {
    const events = Array.from({ length: 14 }, (_, i) => vuln("p1", `pkg${i}`, "moderate"));
    const msg = renderEvents("vuln.new", events, ctx);
    expect(msg.items).toHaveLength(10);
    expect(msg.more).toBe(4);
    expect(toPlainText(msg)).toContain("...and 4 more");
  });

  const runtimeEvent = (projectId: string, runtime = "node"): IssueEvent => ({
    type: "runtime.security_update",
    projectId,
    kind: "runtime_security",
    key: `runtime_security:${runtime}:22`,
    revision: "22.23.4",
    severity: "high",
    title: "",
    occurredAt: "2026-10-25T00:00:00.000Z",
    data: {
      runtime,
      running: "22.11.0",
      target: "22.23.4",
      line: "22",
      securityReleases: ["22.23.4"],
      os: "alpine",
    },
  });

  it("groups one runtime security release across projects", () => {
    const msg = renderEvents("runtime.security_update", [runtimeEvent("p1"), runtimeEvent("p2")], ctx);
    expect(msg.title).toBe("Node.js security update for 2 projects");
    expect(msg.items.map((i) => i.detail)).toEqual([
      "runs Node.js 22.11.0; pin node:22.23.4-alpine and redeploy",
      "runs Node.js 22.11.0; pin node:22.23.4-alpine and redeploy",
    ]);
    expect(msg.actions).toEqual([{ label: "Runtimes overview", url: "https://obs.example.com/runtimes" }]);
    // A runtime release has no rating, so the message does not claim one.
    expect(toPlainText(msg)).toContain("- [SECURITY] api:");
    expect(toMarkdown(msg)).toContain("**SECURITY** ");
    expect(toPlainText(msg)).not.toContain("HIGH");
    const single = renderEvents("runtime.security_update", [runtimeEvent("p1")], ctx);
    expect(single.title).toBe("Node.js security update for api: 22.23.4");
    expect(single.summary).toContain("Pin node:22.23.4-alpine and redeploy.");
  });

  it("sends a line past its end of life to a supported one, not to its last patch", () => {
    const old: IssueEvent = {
      ...runtimeEvent("p1"),
      data: {
        ...runtimeEvent("p1").data,
        running: "18.17.0",
        target: "18.20.8",
        line: "18",
        moveTo: "24.24.0",
      },
    };
    const single = renderEvents("runtime.security_update", [old], ctx);
    expect(single.title).toBe("Node.js security update for api: 24.24.0");
    expect(single.summary).toContain("Node.js 18 is past end of life, so a newer line is the fix.");
    expect(single.summary).toContain("Pin node:24.24.0-alpine and redeploy.");
    expect(single.summary).not.toContain("18.20.8");
    const two = renderEvents("runtime.security_update", [old, { ...old, projectId: "p2" }], ctx);
    expect(two.summary).toBe("These projects run a Node.js release line past its end of life:");
    expect(toPlainText(two)).toContain("past end of life; pin node:24.24.0-alpine and redeploy");
  });

  it("calls a newer patch from endoflife.date an update, with the image to set in Coolify", () => {
    const patch: IssueEvent = {
      ...runtimeEvent("p1", "mariadb"),
      key: "runtime_security:mariadb:11.8",
      severity: "moderate",
      data: {
        runtime: "mariadb",
        running: "11.8.9",
        target: "11.8.10",
        line: "11.8",
        securityReleases: [],
        os: "",
        image: { name: "mariadb", embedded: false },
      },
    };
    const msg = renderEvents("runtime.security_update", [patch], ctx);
    expect(msg.title).toBe("MariaDB update for api: 11.8.10");
    expect(msg.tone).toBe("moderate");
    const two = renderEvents("runtime.security_update", [patch, { ...patch, projectId: "p2" }], ctx);
    expect(toPlainText(two)).toContain("- [UPDATE] api:");
    expect(msg.summary).toContain("11.8.10 is the newest patch of 11.8.");
    expect(msg.summary).toContain("Set the image to mariadb:11.8.10 in Coolify and restart.");
    expect(msg.summary).not.toContain("security release");
    const inside = renderEvents(
      "runtime.security_update",
      [
        {
          ...runtimeEvent("p1"),
          data: { ...runtimeEvent("p1").data, image: { name: "acme/app", embedded: true } },
        },
      ],
      ctx,
    );
    expect(inside.summary).toContain(
      "Update acme/app to a release built with Node.js 22.23.4 or newer, and restart it in Coolify.",
    );
  });

  it("says no new build plainly, and a deploy without a report as the problem it is", () => {
    const stale = (projectId: string, data: object): IssueEvent => ({
      type: "project.stale",
      projectId,
      kind: "stale",
      key: "stale",
      revision: "",
      severity: "low",
      title: "",
      occurredAt: "2026-11-10T00:00:00.000Z",
      data: { lastBuildAt: "2026-10-27T17:45:00.000Z", days: 14, ...data },
    });
    const quiet = renderEvents("project.stale", [stale("p1", {}), stale("p2", { reason: "age" })], ctx);
    expect(quiet).toMatchObject({ tone: "low", title: "2 projects: no new build in 14+ days" });
    expect(quiet.summary).toContain("keeps checking the versions they reported last");
    expect(renderEvents("project.stale", [stale("p1", { reason: "age" })], ctx).title).toBe(
      "api: no new build in 14 days",
    );
    const silent = renderEvents(
      "project.stale",
      [stale("p1", { reason: "deploy", deploy: { at: "2026-11-05T09:05:00Z", commit: "abc1234def" } })],
      ctx,
    );
    expect(silent).toMatchObject({ tone: "moderate", title: "api was deployed without a report" });
    expect(silent.summary).toContain("(commit abc1234)");
    // The fully cached build comes first, with Watch Paths; the old reporter image after it.
    const summary = silent.summary ?? "";
    expect(summary).toContain("Most likely the build came fully from cache");
    expect(summary.indexOf("Watch Paths")).toBeGreaterThan(-1);
    expect(summary.indexOf("Watch Paths")).toBeLessThan(summary.indexOf("old reporter image"));
  });

  it("repeats a deploy without a report, not a quiet stretch", () => {
    expect(remindable({ kind: "stale", data: { reason: "age" } })).toBe(false);
    expect(remindable({ kind: "stale", data: {} })).toBe(false);
    expect(remindable({ kind: "stale", data: { reason: "deploy" } })).toBe(true);
    expect(remindable({ kind: "vuln", data: {} })).toBe(true);
  });

  it("advises a version where it knows no image to pin", () => {
    const single = renderEvents("runtime.security_update", [runtimeEvent("p1", "deno")], ctx);
    expect(single.summary).toContain("api runs Deno 22.11.0.");
    expect(single.summary).toContain("Move to 22.23.4 and redeploy.");
  });

  it("escapes markdown in user-controlled text", () => {
    const msg = renderEvents("vuln.new", [vuln("p1", "evil_*pkg*", "high")], ctx);
    expect(toMarkdown(msg)).toContain("evil\\_\\*pkg\\*");
  });
});

describe("webhook signature", () => {
  it("is an HMAC over timestamp and body", () => {
    expect(signWebhook("secret", "1700000000", '{"a":1}')).toBe(
      "sha256=" + createHmac("sha256", "secret").update('1700000000.{"a":1}').digest("hex"),
    );
  });
});

describe("request errors", () => {
  it("refuses the container itself, link-local addresses and PocketBase", async () => {
    await expect(request("http://127.0.0.1:4999/x", { json: {} }, 2000)).rejects.toThrow(/refused: .*local/);
    await expect(request("http://169.254.169.254/latest", { json: {} }, 2000)).rejects.toThrow(/link-local/);
    await expect(request("http://[::1]:8090/", { json: {} }, 2000)).rejects.toThrow(/refused/);
    await expect(request("file:///etc/passwd", { json: {} }, 2000)).rejects.toThrow(/only http/);
  });

  it("reports the underlying network error", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("connect ECONNREFUSED 10.0.0.9:4999"), { code: "ECONNREFUSED" }),
    });
    expect(describeFetchError(refused, 15000)).toBe("ECONNREFUSED");
    expect(describeFetchError(Object.assign(new Error("t"), { name: "TimeoutError" }), 15000)).toBe(
      "timed out after 15s",
    );
  });
});

describe("countedEvents", () => {
  const prod = vuln("p1", "lodash", "high");
  const dev = { ...vuln("p1", "vite", "high"), data: { ...vuln("p1", "vite", "high").data, dev: true } };
  const runtime = {
    ...prod,
    type: "runtime.security_update",
    kind: "runtime_security",
    data: {},
  } as IssueEvent;

  it("drops advisories in dev dependencies unless they count", () => {
    expect(countedEvents([prod, dev, runtime], false)).toEqual([prod, runtime]);
    expect(countedEvents([prod, dev, runtime], true)).toEqual([prod, dev, runtime]);
  });
});

describe("domain events", () => {
  const event = (extra: Partial<DomainEvent> = {}): DomainEvent => ({
    type: "domain.expiring",
    target: "registration",
    name: "example.net",
    phase: "remind",
    expiresAt: new Date(Date.now() + 50 * 86_400_000).toISOString(),
    error: "",
    note: "Move to the new registrar first",
    projectIds: [],
    occurredAt: "2026-10-29T12:00:00Z",
    ...extra,
  });

  it("renders the name, when, and the note", () => {
    const msg = renderDomainEvents([event()], ctx);
    expect(msg.title).toMatch(/^example\.net: registration expires in (49|50) days/);
    expect(msg.summary).toContain("reminder");
    expect(msg.items[0].detail).toContain("Move to the new registrar first");
    expect(msg.tone).toBe("info");
  });

  it("names the certificate error and takes the tone of the worst", () => {
    const msg = renderDomainEvents(
      [
        event(),
        event({
          target: "certificate",
          name: "app.example.com",
          phase: "urgent",
          error: "CERT_HAS_EXPIRED",
          projectIds: ["p1"],
        }),
      ],
      ctx,
    );
    expect(msg.tone).toBe("high");
    expect(msg.items[1].detail).toContain("certificate not valid: CERT_HAS_EXPIRED");
    expect(msg.items[1].detail).toContain("api");
  });

  it("sends a domain on its own only to channels without a project filter", () => {
    const own = event();
    const linked = event({ name: "app.example.com", projectIds: ["p1"] });
    const all = { events: [], projects: [] };
    expect(domainEventsForChannel(all, [own, linked])).toHaveLength(2);
    expect(domainEventsForChannel({ events: [], projects: ["p1"] }, [own, linked])).toEqual([linked]);
    expect(domainEventsForChannel({ events: ["vuln.new"], projects: [] }, [own])).toEqual([]);
  });
});
