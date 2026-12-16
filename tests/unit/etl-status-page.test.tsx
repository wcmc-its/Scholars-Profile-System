/**
 * `/edit/etl-status` — the superuser-only ETL status board.
 *
 * Two layers, both here on purpose:
 *  1. `toSourceRow` / `loadEtlStatus`, pure — the six states and their
 *     precedence, and the freshness anchor. These need no DOM and no clock.
 *  2. the page itself, driven through the REAL loader against a fake Prisma
 *     client, so an anchoring or gating regression fails here rather than in
 *     prod. `@/lib/db` is mocked, so nothing constructs a connection.
 *
 * The regressions this file exists to catch:
 *  - the "Never ran" row silently disappearing (it is the ONLY thing that
 *    separates "the chain aborted before this step" from "not deployed here");
 *  - an acknowledged staleness rendering as green or red instead of its own
 *    state;
 *  - freshness drifting back onto `completedAt` and letting a frozen artifact
 *    read as fresh;
 *  - a row that needs attention being filed into the COLLAPSED section, where
 *    the whole point of the triage layout is that nobody has to open it;
 *  - a source with no plain-language copy rendering as a blank name;
 *  - the status emoji becoming the only carrier of the status.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const {
  mockSession,
  mockDenial,
  mockFindFirst,
  mockGroupBy,
  mockRedirect,
  mockPendingHonors,
  mockHonorsTabVisible,
  mockRunning,
} = vi.hoisted(() => ({
  mockRunning: vi.fn(),
  mockSession: vi.fn(),
  mockDenial: vi.fn(),
  mockFindFirst: vi.fn(),
  mockGroupBy: vi.fn(),
  mockRedirect: vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
  mockPendingHonors: vi.fn(),
  mockHonorsTabVisible: vi.fn(() => false),
}));

vi.mock("next/navigation", () => ({ redirect: mockRedirect }));
vi.mock("@/lib/api/job-run-live", () => ({
  loadRunningJobs: mockRunning,
  loadRunningImports: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: mockSession }));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: mockDenial }));
vi.mock("@/lib/edit/slug-request", () => ({
  countPendingSlugRequests: vi.fn(),
  isSlugRequestEnabled: () => false,
}));
vi.mock("@/lib/edit/honor-queue", () => ({
  countPendingHonors: mockPendingHonors,
  isHonorsQueueTabVisible: mockHonorsTabVisible,
}));
vi.mock("@/lib/db", () => ({
  db: { read: { etlRun: { findFirst: mockFindFirst, groupBy: mockGroupBy } } },
}));
// The shell mounts the account menu (a client island that probes
// /api/auth/session) and the whole tab strip; the page owns only its body.
vi.mock("@/components/edit/console-shell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/edit/forbidden-edit-page", () => ({
  ForbiddenEditPage: () => <div data-testid="forbidden" />,
}));

import Page from "@/app/edit/etl-status/page";
import {
  type EtlAttemptRow,
  type EtlStatusClient,
  type EtlSuccessRow,
  RUNNING_TIMEOUT_HOURS,
  loadEtlStatus,
  needsAttention,
  toSourceRow,
} from "@/lib/api/etl-status";
import {
  SOURCE_COPY,
  SUBJECT_LABELS,
  sourceDescription,
  sourceLabel,
  sourceSubject,
  sourceSystem,
} from "@/lib/edit/etl-source-copy";
import { TRACKED, type TrackedSpec, isTrackedInEnv } from "@/lib/etl/freshness-policy";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** An ack's ISO `until` date the way the page prints it ("Sep 30"). */
const untilLabel = (until: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
  }).format(new Date(`${until}T12:00:00Z`));

/** A fixed instant so nothing in this file can start failing on a calendar day. */
const NOW = Date.parse("2026-08-06T12:00:00Z");

type Fixture = { success?: EtlSuccessRow | null; attempt?: EtlAttemptRow | null };
let fixtures: Record<string, Fixture> = {};
/** etl_run sources with their newest startedAt, as the GROUP BY would see them. */
let seen: Record<string, Date> = {};

const success = (anchor: EtlSuccessRow, at = anchor.completedAt): Fixture => ({
  success: anchor,
  attempt: {
    status: "success",
    startedAt: at ?? new Date(NOW),
    completedAt: at,
    errorMessage: null,
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mockRunning.mockReset();
  mockRunning.mockResolvedValue([]);
  // The env var the APP task def actually carries (cdk/lib/app-stack.ts).
  // SCHOLARS_ENV lives on the ETL task defs only, so stubbing that one here
  // would let a page that reads the wrong variable in prod stay green.
  vi.stubEnv("SPS_ENV", "prod");
  fixtures = {};
  seen = {};
  // Mirrors the SQL: GROUP BY source, MAX(startedAt), WHERE source NOT IN (...).
  mockGroupBy.mockImplementation((args: { where: { source: { notIn: string[] } } }) =>
    Promise.resolve(
      Object.entries(seen)
        .filter(([source]) => !args.where.source.notIn.includes(source))
        .map(([source, startedAt]) => ({ source, _max: { startedAt } })),
    ),
  );
  // clearAllMocks() clears CALLS, not implementations — re-assert the default
  // shape of the honors gate so a per-test override cannot leak sideways.
  mockHonorsTabVisible.mockReturnValue(false);
  mockPendingHonors.mockResolvedValue(0);
  mockSession.mockResolvedValue({ cwid: "edt1", isSuperuser: true, isCommsSteward: false });
  mockFindFirst.mockImplementation((args: { where: { source: string; status?: string | { in: string[] } } }) => {
    const f = fixtures[args.where.source];
    // The loader issues exactly two shapes: the newest SUCCESS, and the newest
    // attempt of any outcome.
    // A source with `liveStatuses` asks for its success row as `{ in: [...] }`.
    return Promise.resolve(
      args.where.status === "success" || typeof args.where.status === "object"
        ? (f?.success ?? null)
        : (f?.attempt ?? null),
    );
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Every source this env is responsible for — InfoEd is prod-only. */
const expectedSources = () =>
  Object.entries(TRACKED)
    .filter(([, spec]) => spec.envs === undefined || spec.envs.includes("prod"))
    .map(([source]) => source);

/**
 * Every expected source with a successful run two hours ago — the shape of a
 * healthy night. The triage layout is only testable against this: with the
 * empty default fixture every source is "never ran", so nothing lands in the
 * collapsed section and a routing bug has nowhere to show up.
 */
const allHealthy = (at = NOW): Record<string, Fixture> =>
  Object.fromEntries(
    expectedSources().map((source) => [
      source,
      success({ completedAt: new Date(at - 2 * HOUR), manifestGeneratedAt: null }),
    ]),
  );

/** A crashed attempt sitting on top of a still-recent success. */
const crashed = (at = NOW): Fixture => ({
  success: { completedAt: new Date(at - 26 * HOUR), manifestGeneratedAt: null },
  attempt: {
    status: "failed",
    startedAt: new Date(at - 3 * HOUR),
    completedAt: new Date(at - 2 * HOUR),
    errorMessage: "connect ETIMEDOUT",
  },
});

const nightly: TrackedSpec = { cadence: "nightly" };
/** Hierarchy's real cadence — one of the two genuinely manifest-anchored sources. */
const annual: TrackedSpec = { cadence: "annual" };

/** The loader needs exactly one Prisma model, so the fake is one method. */
const fakeClient = () =>
  ({ etlRun: { findFirst: mockFindFirst, groupBy: mockGroupBy } }) as unknown as EtlStatusClient;

describe("liveStatuses (spotlight gate)", () => {
  it("counts a skipped gate run as alive, and only that source", async () => {
    await loadEtlStatus(fakeClient(), new Date(NOW), "prod");
    const where = (source: string) =>
      mockFindFirst.mock.calls
        .map((c) => c[0].where)
        .find((w) => w.source === source && w.completedAt);
    expect(where("ReciterAI-spotlight-gate")?.status).toEqual({ in: ["success", "skipped"] });
    expect(where("ED")?.status).toBe("success");
  });
});

describe("etl-status state mapping", () => {
  it("grades a recent success as up to date and an old one as late", () => {
    const fresh = toSourceRow(
      "ED",
      nightly,
      { completedAt: new Date(NOW - 2 * HOUR), manifestGeneratedAt: null },
      {
        status: "success",
        startedAt: new Date(NOW - 3 * HOUR),
        completedAt: new Date(NOW - 2 * HOUR),
        errorMessage: null,
      },
      NOW,
    );
    expect(fresh.state).toBe("up-to-date");
    // The nightly ceiling is 30h, so 2 days of silence is past it.
    const old = toSourceRow(
      "ED",
      nightly,
      { completedAt: new Date(NOW - 2 * DAY), manifestGeneratedAt: null },
      {
        status: "success",
        startedAt: new Date(NOW - 2 * DAY),
        completedAt: new Date(NOW - 2 * DAY),
        errorMessage: null,
      },
      NOW,
    );
    expect(old.state).toBe("late");
  });

  // 🔴 The single most important rule on this page. The Spotlight and Hierarchy
  // loaders write a fresh SUCCESS row when the artifact's sha256 is unchanged, so
  // `completedAt` advances while the data underneath is frozen. Anchoring on
  // completedAt would paint a dead producer green. Tools also writes
  // `manifestGeneratedAt` but grades on its run (`anchorOnRun`), like Spotlight,
  // so Hierarchy is the fixture whose manifest timestamp actually drives grading.
  it("anchors freshness on the producer's manifest timestamp, not the row's completion time", () => {
    const row = toSourceRow(
      "Hierarchy",
      annual,
      // Finished an hour ago; the artifact it re-read is well past the annual ceiling.
      { completedAt: new Date(NOW - 1 * HOUR), manifestGeneratedAt: new Date(NOW - 500 * DAY) },
      {
        status: "success",
        startedAt: new Date(NOW - 2 * HOUR),
        completedAt: new Date(NOW - 1 * HOUR),
        errorMessage: null,
      },
      NOW,
    );
    expect(row.state).toBe("late");
    expect(row.lastSuccessAt).toEqual(new Date(NOW - 500 * DAY));
  });

  it("falls back to completedAt for a source with no manifest", () => {
    const row = toSourceRow(
      "ED",
      nightly,
      { completedAt: new Date(NOW - 4 * HOUR), manifestGeneratedAt: null },
      null,
      NOW,
    );
    expect(row.lastSuccessAt).toEqual(new Date(NOW - 4 * HOUR));
    expect(row.state).toBe("up-to-date");
  });

  it("reports a source with no row at all as never ran", () => {
    expect(toSourceRow("ED", nightly, null, null, NOW).state).toBe("never-ran");
  });

  it("carries the error text and the timestamp for a failed attempt", () => {
    const row = toSourceRow(
      "ASMS",
      nightly,
      { completedAt: new Date(NOW - 26 * HOUR), manifestGeneratedAt: null },
      {
        status: "failed",
        startedAt: new Date(NOW - 3 * HOUR),
        completedAt: new Date(NOW - 2 * HOUR),
        errorMessage: "connect ETIMEDOUT",
      },
      NOW,
    );
    // A fresh-enough last SUCCESS must not mask the failure that came after it —
    // freshness alone ignores failed rows entirely, which is the gap this closes.
    expect(row.state).toBe("failed");
    expect(row.errorMessage).toBe("connect ETIMEDOUT");
    expect(row.lastAttemptEndedAt).toEqual(new Date(NOW - 2 * HOUR));
  });

  it("calls a `running` row older than the task timeout stopped, and a younger one nothing", () => {
    const at = (hoursAgo: number): EtlAttemptRow => ({
      status: "running",
      startedAt: new Date(NOW - hoursAgo * HOUR),
      completedAt: null,
      errorMessage: null,
    });
    const fresh: EtlSuccessRow = {
      completedAt: new Date(NOW - 2 * HOUR),
      manifestGeneratedAt: null,
    };
    expect(toSourceRow("ED", nightly, fresh, at(RUNNING_TIMEOUT_HOURS + 1), NOW).state).toBe(
      "stopped",
    );
    // Still inside its cap: genuinely in flight, and the data is fresh.
    expect(toSourceRow("ED", nightly, fresh, at(1), NOW).state).toBe("up-to-date");
  });

  it("gives an ACKNOWLEDGED staleness its own state — never up to date, never late", () => {
    const spec: TrackedSpec = {
      cadence: "monthly",
      ack: { until: "2026-12-31", reason: "producer not deployed" },
    };
    const acked = toSourceRow(
      "Spotlight",
      spec,
      { completedAt: new Date(NOW - 60 * DAY), manifestGeneratedAt: new Date(NOW - 60 * DAY) },
      {
        status: "success",
        startedAt: new Date(NOW - 1 * HOUR),
        completedAt: new Date(NOW - 1 * HOUR),
        errorMessage: null,
      },
      NOW,
    );
    expect(acked.state).toBe("known-issue");
    expect(acked.ack?.until).toBe("2026-12-31");
    expect(acked.ackExpired).toBe(false);
  });

  it("stops acknowledging once the date passes — the expiry IS the safety property", () => {
    const spec: TrackedSpec = {
      cadence: "monthly",
      ack: { until: "2026-01-01", reason: "producer not deployed" },
    };
    const row = toSourceRow(
      "Spotlight",
      spec,
      { completedAt: new Date(NOW - 60 * DAY), manifestGeneratedAt: new Date(NOW - 60 * DAY) },
      null,
      NOW,
    );
    expect(row.state).toBe("late");
    expect(row.ackExpired).toBe(true);
  });

  // An acked source with NO row at all: the missing row wins the state (nothing
  // on record is a real gap, not an accepted staleness), but losing the ack there
  // is how the page ends up red, counted, and silent about the one fact that
  // explains it — that somebody already decided to live with this.
  it("keeps a never-ran source red but still carries its live acknowledgement", () => {
    const spec: TrackedSpec = {
      cadence: "monthly",
      ack: { until: "2026-12-31", reason: "producer not deployed" },
    };
    const row = toSourceRow("Spotlight", spec, null, null, NOW);
    expect(row.state).toBe("never-ran");
    expect(row.ackActive).toBe(true);
    expect(row.ack?.reason).toBe("producer not deployed");
    // …and it is not one of the rows an operator is being asked to chase.
    expect(needsAttention(row)).toBe(false);
  });

  it("still counts a crash and a vanished task even under a live ack", () => {
    const spec: TrackedSpec = {
      cadence: "monthly",
      ack: { until: "2026-12-31", reason: "producer not deployed" },
    };
    const stale: EtlSuccessRow = {
      completedAt: new Date(NOW - 60 * DAY),
      manifestGeneratedAt: new Date(NOW - 60 * DAY),
    };
    const failed = toSourceRow(
      "Spotlight",
      spec,
      stale,
      {
        status: "failed",
        startedAt: new Date(NOW - 2 * HOUR),
        completedAt: new Date(NOW - HOUR),
        errorMessage: "S3 403",
      },
      NOW,
    );
    expect(needsAttention(failed)).toBe(true);
    const stopped = toSourceRow(
      "Spotlight",
      spec,
      stale,
      {
        status: "running",
        startedAt: new Date(NOW - (RUNNING_TIMEOUT_HOURS + 1) * HOUR),
        completedAt: null,
        errorMessage: null,
      },
      NOW,
    );
    expect(needsAttention(stopped)).toBe(true);
  });

  it("does not let an acknowledgement swallow a crash", () => {
    const spec: TrackedSpec = {
      cadence: "monthly",
      ack: { until: "2026-12-31", reason: "producer not deployed" },
    };
    const row = toSourceRow(
      "Spotlight",
      spec,
      { completedAt: new Date(NOW - 60 * DAY), manifestGeneratedAt: new Date(NOW - 60 * DAY) },
      {
        status: "failed",
        startedAt: new Date(NOW - 2 * HOUR),
        completedAt: new Date(NOW - 1 * HOUR),
        errorMessage: "S3 403",
      },
      NOW,
    );
    expect(row.state).toBe("failed");
  });
});

describe("loadEtlStatus", () => {
  it("returns a row for EVERY expected source, including ones with no etl_run row", async () => {
    fixtures = {
      ED: success({ completedAt: new Date(NOW - 2 * HOUR), manifestGeneratedAt: null }),
    };
    const summary = await loadEtlStatus(fakeClient(), new Date(NOW), "prod");
    expect(summary.sources.map((s) => s.source).sort()).toEqual(expectedSources().sort());
    expect(summary.sources.find((s) => s.source === "ED")?.state).toBe("up-to-date");
    expect(summary.sources.find((s) => s.source === "Hierarchy")?.state).toBe("never-ran");
    // An acknowledged source is NOT counted as needing attention — that is the
    // decision the ack records — whether its ack shows up as the "known issue"
    // state or is outranked by a rowless "never ran". Only ED is current here,
    // so the count is everything else minus whatever is live-acked.
    const liveAcked = summary.sources.filter((s) => s.ackActive).length;
    expect(summary.needsAttention).toBe(summary.sources.length - 1 - liveAcked);
  });

  // 🔴 The deployed page calls loadEtlStatus with NO env argument, so the DEFAULT
  // is the only code path prod ever takes. `SCHOLARS_ENV` is set on the ETL task
  // defs (cdk/lib/etl-stack.ts) and NOWHERE on the app task def, which carries
  // `SPS_ENV` (cdk/lib/app-stack.ts). Defaulting to the ETL variable left `env`
  // undefined in the running app, so every env-scoped source was filtered out —
  // dropping InfoEd, the prod-only import whose failure this page was built for.
  it("defaults to the env var the APP task def carries, so prod keeps its prod-only sources", async () => {
    vi.stubEnv("SCHOLARS_ENV", undefined);
    vi.stubEnv("SPS_ENV", "prod");
    const summary = await loadEtlStatus(fakeClient(), new Date(NOW));
    expect(summary.sources.map((s) => s.source)).toContain("InfoEd");
  });

  // A source scoped to another env must be skipped, not shown as "never ran" —
  // that would send a superuser chasing an import that is not supposed to exist.
  // No TRACKED source is env-scoped since #2906, so pin the predicate directly.
  it("skips a source scoped to another env rather than reporting it missing", () => {
    const prodOnly: TrackedSpec = { cadence: "nightly", envs: ["prod"] };
    expect(isTrackedInEnv(prodOnly, "staging")).toBe(false);
    expect(isTrackedInEnv(prodOnly, "prod")).toBe(true);
  });

  it("tracks InfoEd in staging too (#2906)", async () => {
    const staging = await loadEtlStatus(fakeClient(), new Date(NOW), "staging");
    expect(staging.sources.some((s) => s.source === "InfoEd")).toBe(true);
  });

  it("sorts problems to the top", async () => {
    fixtures = {
      ED: {
        success: { completedAt: new Date(NOW - 2 * HOUR), manifestGeneratedAt: null },
        attempt: {
          status: "failed",
          startedAt: new Date(NOW - 1 * HOUR),
          completedAt: new Date(NOW - 30 * 60 * 1000),
          errorMessage: "boom",
        },
      },
    };
    const summary = await loadEtlStatus(fakeClient(), new Date(NOW), "prod");
    expect(summary.sources[0].source).toBe("ED");
    expect(summary.sources[0].state).toBe("failed");
  });
});

describe("/edit/etl-status page", () => {
  it("sends a signed-out visitor to SAML login", async () => {
    mockSession.mockResolvedValue(null);
    await expect(Page({})).rejects.toThrow("NEXT_REDIRECT");
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it("shows the forbidden page to a non-superuser and never reads etl_run", async () => {
    mockSession.mockResolvedValue({ cwid: "sch1", isSuperuser: false, isCommsSteward: true });
    render(await Page({}));
    expect(screen.getByTestId("forbidden")).toBeTruthy();
    expect(mockFindFirst).not.toHaveBeenCalled();
    expect(mockDenial).toHaveBeenCalledOnce();
  });

  it("renders a real row for every expected source — a source that never ran is not a blank", async () => {
    const { container } = render(await Page({}));
    const rows = container.querySelectorAll("[data-testid^='etl-status-row-']");
    expect(rows.length).toBe(expectedSources().length);
    // Nothing in `fixtures`, so every source has no etl_run row at all.
    const hierarchy = screen.getByTestId("etl-status-row-Hierarchy");
    expect(hierarchy.getAttribute("data-state")).toBe("never-ran");
    expect(hierarchy.textContent).toContain("Never ran");
  });

  // Hierarchy, not Tools or Spotlight: both of those grade on their run via
  // `anchorOnRun` and so ignore the manifest timestamp.
  it("paints a frozen artifact as late even though the import finished minutes ago", async () => {
    fixtures = {
      Hierarchy: {
        success: {
          completedAt: new Date(NOW - 5 * 60 * 1000),
          manifestGeneratedAt: new Date(NOW - 500 * DAY),
        },
        attempt: {
          status: "success",
          startedAt: new Date(NOW - 10 * 60 * 1000),
          completedAt: new Date(NOW - 5 * 60 * 1000),
          errorMessage: null,
        },
      },
      ED: success({ completedAt: new Date(NOW - 2 * HOUR), manifestGeneratedAt: null }),
    };
    render(await Page({}));
    const frozen = screen.getByTestId("etl-status-row-Hierarchy");
    expect(frozen.getAttribute("data-state")).toBe("late");
    expect(frozen.textContent).toContain("Late");
    // The control: a source with no manifest and a fresh completion is green,
    // so the assertion above is about the anchor and not about the whole page.
    expect(screen.getByTestId("etl-status-row-ED").getAttribute("data-state")).toBe("up-to-date");
  });

  it("renders a live acknowledgement as its own state, neither green nor red", async () => {
    const acked = Object.entries(TRACKED).find(([, s]) => s.ack !== undefined);
    // If the last ack is ever removed, this must be a deliberate act.
    expect(acked?.[1].ack, "no source carries an ack any more").toBeDefined();
    const [source, spec] = acked!;
    const ack = spec.ack!;
    const until = Date.parse(ack.until);
    vi.setSystemTime(until - DAY);
    fixtures = {
      [source]: {
        success: {
          completedAt: new Date(until - DAY - 60 * DAY),
          manifestGeneratedAt: new Date(until - DAY - 60 * DAY),
        },
        attempt: {
          status: "success",
          startedAt: new Date(until - DAY - HOUR),
          completedAt: new Date(until - DAY - HOUR),
          errorMessage: null,
        },
      },
    };
    render(await Page({}));
    const row = screen.getByTestId(`etl-status-row-${source}`);
    expect(row.getAttribute("data-state")).toBe("known-issue");
    const pill = row.querySelector("[data-testid='etl-status-pill']");
    expect(pill?.textContent).toBe(`Accepted until ${untilLabel(ack.until)}`);
    // Not the green state and not either red one.
    expect(row.textContent).not.toContain("Up to date");
    expect(row.textContent).not.toContain("Failed");
    expect(row.textContent).toContain(ack.reason);
    // The COLOUR, not just the word: a status board that paints an accepted
    // staleness green lies, and one that paints it red cries wolf nightly. The
    // label alone would survive a repaint, so pin the palette too — the pill
    // AND the card's left stripe.
    expect(pill?.className).not.toMatch(/emerald|green|red|destructive|amber/);
    const stripe = row.querySelector("[data-testid='etl-status-stripe']");
    expect(stripe?.className).not.toMatch(/emerald|green|red|destructive|amber/);
    // …and it is not counted against the operator: the summary bar files it as
    // accepted, never as failing.
    // Other acked sources may be live on the same day, so one or more.
    expect(screen.getByTestId("etl-status-count-accepted").textContent).toMatch(
      /known issues?, accepted/,
    );
  });

  it("shows the error text and when it happened for a failed import", async () => {
    fixtures = {
      ASMS: {
        success: { completedAt: new Date(NOW - 26 * HOUR), manifestGeneratedAt: null },
        attempt: {
          status: "failed",
          startedAt: new Date(NOW - 3 * HOUR),
          completedAt: new Date(NOW - 2 * HOUR),
          errorMessage: "connect ETIMEDOUT",
        },
      },
    };
    render(await Page({}));
    const row = screen.getByTestId("etl-status-row-ASMS");
    expect(row.getAttribute("data-state")).toBe("failed");
    expect(row.textContent).toContain("connect ETIMEDOUT");
    expect(row.textContent).toContain("The last attempt failed on");
  });

  it("calls out a run that started and never reported back", async () => {
    fixtures = {
      ReCiter: {
        success: { completedAt: new Date(NOW - 2 * HOUR), manifestGeneratedAt: null },
        attempt: {
          status: "running",
          startedAt: new Date(NOW - (RUNNING_TIMEOUT_HOURS + 2) * HOUR),
          completedAt: null,
          errorMessage: null,
        },
      },
    };
    render(await Page({}));
    const row = screen.getByTestId("etl-status-row-ReCiter");
    expect(row.getAttribute("data-state")).toBe("stopped");
    expect(row.textContent).toContain("Stopped unexpectedly");
  });

  it("names whoever accepted a never-ran source, and stops counting it against the operator", async () => {
    const acked = Object.entries(TRACKED).find(([, s]) => s.ack !== undefined);
    expect(acked?.[1].ack, "no source carries an ack any more").toBeDefined();
    const [source, spec] = acked!;
    const ack = spec.ack!;
    vi.setSystemTime(Date.parse(ack.until) - DAY);
    // `fixtures` stays empty, so EVERY source — the acked one included — has no
    // etl_run row at all. Precedence keeps it red; the ack has to be visible
    // anyway, or the page sends someone chasing an already-accepted gap.
    render(await Page({}));
    const row = screen.getByTestId(`etl-status-row-${source}`);
    expect(row.getAttribute("data-state")).toBe("never-ran");
    expect(row.textContent).toContain(untilLabel(ack.until));
    expect(row.textContent).toContain(ack.reason);
    // Every other source is never-ran too, so each ack still in force at this
    // instant (this one, plus any other not yet lapsed) is an exclusion.
    const total = expectedSources().length;
    const now = Date.parse(ack.until) - DAY;
    const inForce = Object.values(TRACKED).filter(
      (s) => s.ack !== undefined && Date.parse(s.ack.until) >= now,
    ).length;
    expect(inForce).toBeGreaterThanOrEqual(1);
    // The summary bar counts it as accepted, not failing.
    expect(screen.getByTestId("etl-status-count-failing").textContent).toBe(
      `${total - inForce}failing`,
    );
    expect(screen.getByTestId("etl-status-count-accepted").textContent).toMatch(
      new RegExp(`^${inForce}known issues?, accepted$`),
    );
  });

  it("keeps the copy free of internal jargon", async () => {
    fixtures = {
      ED: success({ completedAt: new Date(NOW - 2 * HOUR), manifestGeneratedAt: null }),
    };
    // The WHOLE rendered page, not just the table: the heading and the notices
    // around it are copy a superuser reads too, and a table-only guard cannot
    // see a word that leaks into them.
    const { container } = render(await Page({}));
    const text = container.textContent ?? "";
    for (const jargon of ["DegradedRun", "SLA", "manifestSha256", "manifestGeneratedAt", "etl_run"])
      expect(text, `"${jargon}" leaked into the page copy`).not.toContain(jargon);
  });

  // The badge counts hit the SAME database as etl_run. Read outside the try, a
  // DB outage 500s the page instead of rendering the notice below — on exactly
  // the page an operator opens when the database is unhappy.
  // A badge is decoration; the board is the point. Losing the former must not
  // take the latter with it — this page's whole job is to still work when the
  // database is unhappy.
  it("still renders the board when only a tab-badge count fails", async () => {
    mockHonorsTabVisible.mockReturnValue(true);
    mockPendingHonors.mockRejectedValue(new Error("SELECT command denied"));
    // Healthy fixtures: the table only renders when something is running normally.
    fixtures = allHealthy();
    const { container } = render(await Page({}));
    expect(container.querySelector("[data-testid='etl-status-unavailable']")).toBeNull();
    expect(screen.getByTestId("etl-status-table")).toBeTruthy();
  });

  it("falls soft to an unavailable notice when etl_run cannot be read", async () => {
    mockFindFirst.mockRejectedValue(new Error("SELECT command denied"));
    const { container } = render(await Page({}));
    expect(screen.getByTestId("etl-status-unavailable")).toBeTruthy();
    expect(container.querySelector("[data-testid='etl-status-table']")).toBeNull();
  });
});

/**
 * The triage layout. On a normal night 30 of 31 rows are green, so the ONE row
 * an operator has to read is the whole product — everything here is about that
 * row being in front of them rather than inside a collapsed table.
 */
describe("/edit/etl-status triage layout", () => {
  const total = () => expectedSources().length;

  it("keeps a row that needs attention out of the collapsed section", async () => {
    fixtures = allHealthy();
    fixtures.ASMS = crashed();
    render(await Page({}));
    const attention = screen.getByTestId("etl-status-attention");
    const table = screen.getByTestId("etl-status-table");
    // 🔴 The regression this whole file's layout half exists for: a failing
    // import filed under "Running normally" is invisible behind a shut
    // <details>, which is strictly worse than the flat table it replaced.
    expect(within(attention).getByTestId("etl-status-row-ASMS")).toBeTruthy();
    expect(within(table).queryByTestId("etl-status-row-ASMS")).toBeNull();
    expect(screen.getByTestId("etl-status-count-failing").textContent).toBe("1failing");
    expect(screen.getByTestId("etl-status-count-normal").textContent).toBe(
      `${total() - 1}running normally`,
    );
    // …and the converse, so this is about routing and not about an empty table.
    expect(within(table).getByTestId("etl-status-row-ED")).toBeTruthy();
    expect(within(attention).queryByTestId("etl-status-row-ED")).toBeNull();
    expect(within(table).getAllByTestId(/^etl-status-row-/).length).toBe(total() - 1);
  });

  it("shows the healthy imports open by default, and can still hide them", async () => {
    fixtures = allHealthy();
    render(await Page({}));
    const section = screen.getByTestId("etl-status-normal");
    // OPEN by default: the section split already does the triage, so hiding the
    // healthy detail behind a click bought nothing and took every raw source key
    // out of find-in-page range. Collapsing stays available; it is not the default.
    const toggle = within(section).getByTestId("etl-status-normal-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(section).getByTestId("etl-status-table")).toBeTruthy();
    // The line beside the heading has to carry a fact, not just a count — and
    // the OLDEST healthy import, not the freshest: every row here is up to date
    // by construction, so the freshest is trivially fresh and says nothing.
    const line = within(section).getByTestId("etl-status-normal-summary").textContent ?? "";
    expect(line).toContain(`All ${total()} up to date.`);
    expect(line).toContain("Oldest data:");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(section.querySelector("#etl-status-normal-body")?.hasAttribute("hidden")).toBe(true);
  });

  it("says so plainly when nothing needs attention, rather than showing an empty box", async () => {
    fixtures = allHealthy();
    render(await Page({}));
    const attention = screen.getByTestId("etl-status-attention");
    expect(attention.textContent).toContain(
      `Nothing needs attention. All ${total()} imports are up to date.`,
    );
    expect(attention.querySelectorAll("[data-testid^='etl-status-row-']").length).toBe(0);
    // Zero-count segments are left out of the summary bar entirely.
    expect(screen.queryByTestId("etl-status-count-failing")).toBeNull();
  });

  it("groups the healthy imports by how often they run, with a run-time total per group", async () => {
    fixtures = allHealthy();
    fixtures.ED.attempt = {
      status: "success",
      startedAt: new Date(NOW - 2 * HOUR - 7 * 60 * 1000),
      completedAt: new Date(NOW - 2 * HOUR),
      errorMessage: null,
    };
    render(await Page({}));
    const nightly = screen.getByTestId("etl-status-group-nightly");
    expect(within(nightly).getByTestId("etl-status-row-ED")).toBeTruthy();
    // The total counts only this app's own imports: a mirrored ReCiter or
    // ReciterAI job runs elsewhere and would swamp it.
    const nightlyCount = expectedSources().filter(
      (s) =>
        ["nightly", "nightly-mirrored"].includes(TRACKED[s].cadence) &&
        sourceSystem(s) === "scholars",
    ).length;
    expect(sourceSystem("ReCiterDB-nightly")).toBe("reciter");
    // Only ED has a measurable run; every other fixture is a zero-gap legacy row.
    expect(nightly.textContent).toContain(
      `Total run time, ${nightlyCount} Scholars imports (${nightlyCount - 1} not recorded)`,
    );
    expect(nightly.textContent).toContain("7 min");
    // A yearly import files under its own group, never under Nightly.
    expect(within(nightly).queryByTestId("etl-status-row-Hierarchy")).toBeNull();
    expect(
      within(screen.getByTestId("etl-status-group-yearly")).getByTestId("etl-status-row-Hierarchy"),
    ).toBeTruthy();
  });

  it("shows a job in flight with its progress and expected finish", async () => {
    fixtures = allHealthy();
    mockRunning.mockResolvedValue([
      {
        source: "ReCiter-batch",
        startedAt: new Date(NOW - 5 * HOUR),
        step: null,
        typicalMs: 15 * HOUR,
        basedOn: 3,
        steps: null,
        expectedEndAt: new Date(NOW + 10 * HOUR),
      },
      {
        source: "ReCiterDB-nightly",
        startedAt: new Date(NOW - 4 * HOUR),
        step: "retrieveNIH",
        typicalMs: 3 * HOUR,
        basedOn: 2,
        steps: null,
        expectedEndAt: new Date(NOW - HOUR),
      },
      {
        source: "ReCiterDB-identity",
        startedAt: new Date(NOW - HOUR),
        step: null,
        typicalMs: null,
        basedOn: 0,
        steps: null,
        expectedEndAt: null,
      },
    ]);
    render(await Page({}));

    const batch = screen.getByTestId("etl-status-running-ReCiter-batch");
    // 5 of a usual 15 hours: a third of the bar, finishing 10 hours from now (18:00 Eastern).
    expect(
      parseFloat(within(batch).getByTestId("etl-status-running-bar").style.width),
    ).toBeCloseTo((5 / 15) * 100, 2);
    expect(batch.textContent).toContain("running for 5 hr");
    expect(batch.textContent).toContain("Expected to finish around Aug 6, 18:00");
    expect(batch.textContent).toContain("usually takes 15 hr, from 3 earlier runs");

    // Past its usual length: a full bar and no finish time that has already gone by.
    const nightly = screen.getByTestId("etl-status-running-ReCiterDB-nightly");
    expect(within(nightly).getByTestId("etl-status-running-bar").style.width).toBe("100%");
    expect(nightly.textContent).toContain("now on step retrieveNIH");
    expect(nightly.textContent).toContain("Running longer than usual");
    expect(nightly.textContent).not.toContain("Expected to finish");

    // No history: no bar fill and no invented estimate.
    const identity = screen.getByTestId("etl-status-running-ReCiterDB-identity");
    expect(within(identity).queryByTestId("etl-status-running-bar")).toBeNull();
    expect(identity.textContent).toContain("No earlier runs to estimate a finish time from.");
  });

  it("breaks a job that records steps into its steps, with what each does on hover", async () => {
    fixtures = allHealthy();
    const MIN = 60_000;
    mockRunning.mockResolvedValue([
      {
        source: "ReCiterDB-nightly",
        startedAt: new Date(NOW - 4 * HOUR),
        step: "retrieveNIH",
        typicalMs: 3 * HOUR,
        basedOn: 2,
        expectedEndAt: new Date(NOW + 30 * MIN),
        steps: [
          { name: "retrieveArticles", state: "done", startedAt: new Date(NOW - 4 * HOUR), durationMs: 55 * MIN, typicalMs: 54 * MIN },
          { name: "retrieveNIH", state: "running", startedAt: new Date(NOW - 80 * MIN), durationMs: null, typicalMs: 65 * MIN },
          { name: "nightlyIndexing", state: "upcoming", startedAt: null, durationMs: null, typicalMs: 29 * MIN },
        ],
      },
    ]);
    render(await Page({}));

    const nightly = screen.getByTestId("etl-status-running-ReCiterDB-nightly");
    // Past its usual 3 hours, but the steps left still give a finish time.
    expect(nightly.textContent).toContain("Running longer than usual");
    expect(nightly.textContent).toContain("Expected to finish around");
    // 4 hours in, 30 minutes left: the bar is 8/9 full.
    expect(
      parseFloat(within(nightly).getByTestId("etl-status-running-bar").style.width),
    ).toBeCloseTo((240 / 270) * 100, 2);

    const steps = within(nightly).getByTestId("etl-status-steps");
    expect(steps.tagName).toBe("DETAILS");
    expect(steps.hasAttribute("open")).toBe(false);
    expect(steps.textContent).toContain("1 of 3 steps done");
    expect(within(steps).getByTestId("etl-status-step-retrieveArticles").textContent).toContain(
      "55 min (usually 54 min)",
    );
    const nih = within(steps).getByTestId("etl-status-step-retrieveNIH");
    expect(nih.textContent).toContain("running 1 hr 20 min, usually 1 hr 5 min");
    expect(within(steps).getByTestId("etl-status-step-nightlyIndexing").textContent).toContain(
      "usually 29 min",
    );
    // The step name is a keyboard-reachable hover trigger.
    expect(within(nih).getByText("retrieveNIH").closest("[tabindex='0']")).toBeTruthy();
  });

  it("shows no Running now section when nothing is in flight", async () => {
    fixtures = allHealthy();
    render(await Page({}));
    expect(screen.queryByTestId("etl-status-running")).toBeNull();
  });

  it("filters the healthy imports by the system that runs them and by subject", async () => {
    fixtures = allHealthy();
    render(await Page({}));
    const shown = () =>
      within(screen.getByTestId("etl-status-table"))
        .queryAllByTestId(/^etl-status-row-/)
        .map((r) => r.dataset.testid!.replace("etl-status-row-", ""));
    const all = shown();

    fireEvent.change(screen.getByTestId("etl-status-system-filter"), {
      target: { value: "reciter" },
    });
    expect(shown().length).toBeGreaterThan(0);
    expect(shown()).toEqual(all.filter((s) => sourceSystem(s) === "reciter"));
    // No Scholars-run import is showing, so there is no run time of ours to total.
    expect(screen.getByTestId("etl-status-table").textContent).not.toContain("Total run time");

    // The two pickers combine: ReciterAI jobs that feed Funding.
    fireEvent.change(screen.getByTestId("etl-status-system-filter"), {
      target: { value: "reciterai" },
    });
    fireEvent.change(screen.getByTestId("etl-status-subject-filter"), {
      target: { value: "funding" },
    });
    expect(shown()).toEqual(["ReciterAI-grants"]);

    fireEvent.change(screen.getByTestId("etl-status-system-filter"), { target: { value: "all" } });
    fireEvent.change(screen.getByTestId("etl-status-subject-filter"), {
      target: { value: "clinical" },
    });
    expect(shown().sort()).toEqual(["ClinicalCitations", "ClinicalTrials"]);
  });

  it("narrows each picker's options to what the other picker leaves", async () => {
    fixtures = allHealthy();
    render(await Page({}));
    const options = (testid: string) =>
      within(screen.getByTestId(testid))
        .getAllByRole("option")
        .map((o) => (o as HTMLOptionElement).value);
    const healthy = expectedSources();
    const subjectsOf = (system: string) =>
      Object.keys(SUBJECT_LABELS).filter((subject) =>
        healthy.some((s) => sourceSystem(s) === system && sourceSubject(s) === subject),
      );

    // Unfiltered: every system and every subject in use.
    expect(options("etl-status-system-filter")).toEqual(["all", "scholars", "reciter", "reciterai"]);

    // ReCiter jobs feed only two subjects, so only those stay on offer, with counts.
    fireEvent.change(screen.getByTestId("etl-status-system-filter"), {
      target: { value: "reciter" },
    });
    expect(options("etl-status-subject-filter")).toEqual(["all", ...subjectsOf("reciter")]);
    expect(subjectsOf("reciter")).toEqual(["people", "publications"]);
    expect(screen.getByTestId("etl-status-subject-filter").textContent).toContain(
      "People & identity (2)",
    );

    // And the reverse: no ReCiter or ReciterAI job feeds Mentoring.
    fireEvent.change(screen.getByTestId("etl-status-system-filter"), { target: { value: "all" } });
    fireEvent.change(screen.getByTestId("etl-status-subject-filter"), {
      target: { value: "mentoring" },
    });
    expect(options("etl-status-system-filter")).toEqual(["all", "scholars"]);

    // The text filter narrows both.
    fireEvent.change(screen.getByTestId("etl-status-subject-filter"), { target: { value: "all" } });
    fireEvent.change(screen.getByTestId("etl-status-filter"), { target: { value: "orcid" } });
    expect(options("etl-status-system-filter")).toEqual(["all", "scholars"]);
  });

  it("gives every tracked import a subject the filter lists", () => {
    for (const source of expectedSources()) {
      expect(sourceSubject(source), `${source} has no subject`).not.toBeNull();
      expect(Object.keys(SUBJECT_LABELS)).toContain(sourceSubject(source));
    }
    // A job mirrored from another system's ledger must not be timed as ours.
    for (const source of Object.keys(SOURCE_COPY)) {
      const mirrored = /^(ReciterAI-|ReCiterDB-|ReCiter-batch$)/.test(source);
      expect(sourceSystem(source) !== "scholars", source).toBe(mirrored);
    }
  });

  it("filters the healthy imports by text and by where the data comes from", async () => {
    fixtures = allHealthy();
    render(await Page({}));
    const table = () => screen.getByTestId("etl-status-table");
    fireEvent.change(screen.getByTestId("etl-status-filter"), { target: { value: "coi-gap" } });
    expect(within(table()).getAllByTestId(/^etl-status-row-/).map((r) => r.dataset.testid)).toEqual([
      "etl-status-row-COI-Gap",
    ]);
    fireEvent.change(screen.getByTestId("etl-status-filter"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("etl-status-origin-internal"));
    const internal = within(table())
      .getAllByTestId(/^etl-status-row-/)
      .map((r) => r.dataset.testid!.replace("etl-status-row-", ""));
    expect(internal.length).toBeGreaterThan(0);
    for (const source of internal) expect(SOURCE_COPY[source]?.origin).toBe("internal");
    fireEvent.change(screen.getByTestId("etl-status-filter"), { target: { value: "zzz-nothing" } });
    expect(screen.getByTestId("etl-status-no-match").textContent).toBe("No imports match.");
  });

  it("still renders a source with no etl_run row at all, up in the attention section", async () => {
    fixtures = allHealthy();
    // Everything ran but Hierarchy, which has no row at all — the one signal
    // that separates "the chain aborted before this step" from "not deployed".
    delete fixtures.Hierarchy;
    render(await Page({}));
    const row = within(screen.getByTestId("etl-status-attention")).getByTestId(
      "etl-status-row-Hierarchy",
    );
    expect(row.getAttribute("data-state")).toBe("never-ran");
    expect(row.textContent).toContain("Never ran");
    expect(
      within(screen.getByTestId("etl-status-table")).queryByTestId("etl-status-row-Hierarchy"),
    ).toBeNull();
  });

  // The one deliberate difference between the SECTION and the COUNT. An ack is
  // the decision that nobody has to chase this today, so it must not be counted
  // as a failure — but it is also the single row on a healthy page that is
  // neither green nor actionable, and burying it inside a shut <details> is how
  // it gets rediscovered from scratch every month.
  it("shows a live acknowledgement up top without counting it as a failure", async () => {
    const acked = Object.entries(TRACKED).find(([, s]) => s.ack !== undefined);
    expect(acked?.[1].ack, "no source carries an ack any more").toBeDefined();
    const [source, spec] = acked!;
    const now = Date.parse(spec.ack!.until) - DAY;
    vi.setSystemTime(now);
    fixtures = allHealthy(now);
    // Stale enough to trip the SLA, so the ack is live rather than moot.
    fixtures[source] = {
      success: {
        completedAt: new Date(now - 60 * DAY),
        manifestGeneratedAt: new Date(now - 60 * DAY),
      },
      attempt: {
        status: "success",
        startedAt: new Date(now - HOUR),
        completedAt: new Date(now - HOUR),
        errorMessage: null,
      },
    };
    render(await Page({}));
    const attention = screen.getByTestId("etl-status-attention");
    const row = within(attention).getByTestId(`etl-status-row-${source}`);
    expect(row.getAttribute("data-state")).toBe("known-issue");
    expect(row.textContent).toContain(`Accepted until ${untilLabel(spec.ack!.until)}`);
    // Neither of the two lies a status board can tell about an accepted staleness.
    expect(row.textContent).not.toContain("Up to date");
    expect(row.textContent).not.toContain("Failed");
    expect(row.querySelector("[data-testid='etl-status-pill']")?.className).not.toMatch(
      /emerald|green|red|destructive/,
    );
    // Every other source is healthy, so the section holds the live-acked row
    // under test plus any source whose ack has LAPSED by `now` — a lapsed ack
    // routes here even on fresh data (the test further down pins that). Derived
    // rather than hardcoded to 1: with more than one ack on the books, `now` is
    // after some of the other expiries and a literal count would be asserting
    // how many acks happen to exist, not that the acked row lands here uncounted.
    const lapsedElsewhere = expectedSources().filter((s) => {
      const other = TRACKED[s]?.ack;
      return other !== undefined && s !== source && Date.parse(other.until) <= now;
    }).length;
    expect(attention.querySelectorAll("[data-testid^='etl-status-row-']").length).toBe(
      1 + lapsedElsewhere,
    );
    // NOT counted as a failure — the summary bar files it (and any lapsed ack on
    // fresh data) as accepted, and shows no failing segment at all, so the page
    // never claims a clean board with a card sitting under it unexplained.
    expect(screen.queryByTestId("etl-status-count-failing")).toBeNull();
    expect(screen.getByTestId("etl-status-count-accepted").textContent).toMatch(
      new RegExp(`^${1 + lapsedElsewhere}known issues?, accepted$`),
    );
    expect(screen.queryByTestId("etl-status-headline")).toBeNull();
    expect(
      within(screen.getByTestId("etl-status-table")).queryByTestId(`etl-status-row-${source}`),
    ).toBeNull();
  });

  it("names each import in plain language and keeps the raw key beside it", async () => {
    fixtures = allHealthy();
    fixtures["COI-Gap"] = crashed();
    render(await Page({}));
    // The raw `etl_run.source` key stays on the page — it is what anyone
    // reporting the problem onward has to quote — just not as the name. It's
    // qualified with whether a failure here is ours or someone else's system:
    // spelled out on an attention card, a worded badge in the healthy table.
    const card = screen.getByTestId("etl-status-row-COI-Gap");
    expect(card.textContent).toContain(SOURCE_COPY["COI-Gap"].label);
    expect(within(card).getByTestId("etl-status-source-key").textContent).toBe(
      "Internal: COI-Gap",
    );
    const row = screen.getByTestId("etl-status-row-ED");
    expect(row.textContent).toContain(SOURCE_COPY.ED.label);
    expect(within(row).getByTestId("etl-status-source-key").textContent).toBe("ED");
    expect(within(row).getByTestId("etl-status-origin").textContent).toContain(
      SOURCE_COPY.ED.origin === "external" ? "External" : "Internal",
    );
    // The description is the point of the label: it says what breaks.
    expect(screen.getByTestId("etl-status-row-COI-Gap").textContent).toContain(
      SOURCE_COPY["COI-Gap"].description,
    );
  });

  it("pairs the card's colour stripe with a worded pill, and hides the stripe from assistive tech", async () => {
    fixtures = allHealthy();
    fixtures.ASMS = crashed();
    render(await Page({}));
    // Colour must never be the ONLY carrier of the status: the pill beside it
    // is what a screen reader gets.
    const row = screen.getByTestId("etl-status-row-ASMS");
    const stripe = row.querySelector("[data-testid='etl-status-stripe']");
    expect(stripe?.className).toContain("bg-destructive");
    expect(stripe?.getAttribute("aria-hidden")).toBe("true");
    expect(row.querySelector("[data-testid='etl-status-pill']")?.textContent).toBe("Failed");
    // The summary bar is decoration too; its legend carries the numbers in words.
    const bar = screen.getByTestId("etl-status-summary").firstElementChild;
    expect(bar?.getAttribute("aria-hidden")).toBe("true");
  });

  it("gives the healthy table freshness and run-time columns, not a permanently green status one", async () => {
    fixtures = allHealthy();
    render(await Page({}));
    // Every row here is up to date by construction, so a Status column could
    // only ever say one thing, and "How often" is the group heading now.
    // Pinning the whole header list means a future column cannot be appended
    // without a decision.
    expect(
      Array.from(screen.getByTestId("etl-status-table").querySelectorAll("thead th")).map(
        (th) => th.textContent,
      ),
    ).toEqual(["Data import", "Source", "Freshness", "Last good data", "Took"]);
  });

  it("sorts the healthy table by a clicked column, longest run duration first", async () => {
    fixtures = allHealthy();
    fixtures.ASMS.attempt = {
      status: "success",
      startedAt: new Date(NOW - 2 * HOUR - 3 * HOUR),
      completedAt: new Date(NOW - 2 * HOUR),
      errorMessage: null,
    };
    fixtures.ED.attempt = {
      status: "success",
      startedAt: new Date(NOW - 2 * HOUR - 7 * 60 * 1000),
      completedAt: new Date(NOW - 2 * HOUR),
      errorMessage: null,
    };
    render(await Page({ searchParams: Promise.resolve({ sort: "duration", dir: "desc" }) }));
    const table = screen.getByTestId("etl-status-table");
    const order = within(table)
      .getAllByTestId(/^etl-status-row-/)
      .map((r) => r.getAttribute("data-testid"));
    // ASMS ran 3h, ED ran 7min, everything else in allHealthy() has a
    // zero-gap start/completed pair — descending duration puts the longest
    // run first regardless of the table's default (alphabetical) order.
    expect(order.indexOf("etl-status-row-ASMS")).toBeLessThan(order.indexOf("etl-status-row-ED"));
    // The clicked header carries the active state — the only visible sign a
    // reader gets that the table is no longer in its default order. The sort
    // arrow is aria-hidden, so the accessible name stays just the column name.
    const durationHeader = within(table).getByRole("columnheader", { name: "Took" });
    expect(durationHeader.getAttribute("aria-sort")).toBe("descending");
    // A plain "v", not a filled triangle glyph.
    expect(durationHeader.textContent).toContain(" v");
    expect(durationHeader.textContent).not.toMatch(/[▲▼]/);
  });

  it("sorts the Source column by the displayed external/internal qualifier, not just the bare key", async () => {
    fixtures = allHealthy();
    render(await Page({ searchParams: Promise.resolve({ sort: "source", dir: "asc" }) }));
    // Sorting applies inside each cadence group, so compare two nightly rows.
    const nightly = screen.getByTestId("etl-status-group-nightly");
    const order = within(nightly)
      .getAllByTestId(/^etl-status-row-/)
      .map((r) => r.getAttribute("data-testid"));
    // External sorts before Internal ascending, even though "FamilySensitivity"
    // alone would alphabetize before "Jenzabar" — the origin badge this column
    // shows is also what it sorts by.
    expect(order.indexOf("etl-status-row-Jenzabar")).toBeLessThan(
      order.indexOf("etl-status-row-FamilySensitivity"),
    );
  });

  it("reports how long the newest attempt took", async () => {
    fixtures = allHealthy();
    fixtures.ED = success(
      { completedAt: new Date(NOW - 2 * HOUR), manifestGeneratedAt: null },
      new Date(NOW - 2 * HOUR),
    );
    fixtures.ED.attempt = {
      status: "success",
      startedAt: new Date(NOW - 2 * HOUR - 7 * 60 * 1000),
      completedAt: new Date(NOW - 2 * HOUR),
      errorMessage: null,
    };
    render(await Page({}));
    expect(screen.getByTestId("etl-status-row-ED").textContent).toContain("7 min");
  });

  it("says a duration was not recorded rather than claiming a run took no time", async () => {
    fixtures = allHealthy();
    // Ten sources used to write one terminal etl_run row, leaving startedAt to
    // the schema default so it landed on the same instant as completedAt. They
    // record a real start now, but the board reads the LATEST row — every one of
    // them serves a legacy zero until it next runs, up to a month for a monthly
    // source. "0 sec" would present that gap as a measurement.
    fixtures.News = success({ completedAt: new Date(NOW - 2 * HOUR), manifestGeneratedAt: null });
    render(await Page({}));
    const row = screen.getByTestId("etl-status-row-News");
    const took = row.querySelectorAll("td")[4];
    expect(took.textContent).toBe("—");
    expect(row.textContent).not.toContain("0 sec");
  });

  it("keeps a lapsed acknowledgement in the attention section even once the data is fresh", async () => {
    const acked = Object.entries(TRACKED).find(([, s]) => s.ack !== undefined);
    expect(acked?.[1].ack, "no source carries an ack any more").toBeDefined();
    const [source, spec] = acked!;
    // Past `until`, so the ack is DEAD — but the producer recovered, so the row
    // itself grades up to date. `ackExpired` is set from the ack's own state and
    // is never gated on staleness, so without explicit routing this row would
    // file itself into the collapsed healthy list carrying an acceptance that
    // nobody renewed. The prose cell that used to say so is now a duration.
    const now = Date.parse(spec.ack!.until) + DAY;
    vi.setSystemTime(now);
    fixtures = allHealthy(now);
    render(await Page({}));
    const row = within(screen.getByTestId("etl-status-attention")).getByTestId(
      `etl-status-row-${source}`,
    );
    expect(row.getAttribute("data-state")).toBe("up-to-date");
    expect(row.textContent).toContain("That date has passed");
    expect(
      within(screen.getByTestId("etl-status-table")).queryByTestId(`etl-status-row-${source}`),
    ).toBeNull();
  });
});

describe("unregistered sources", () => {
  it("lists a recent source in neither TRACKED nor UNSCHEDULED, and nothing else", async () => {
    seen = {
      "Brand-New-Step": new Date(NOW - 2 * DAY), // the miss this exists to catch
      "Long-Gone-Step": new Date(NOW - 45 * DAY), // outside the window
      ED: new Date(NOW - HOUR), // tracked
      ReciterRefresh: new Date(NOW - HOUR), // deliberately unscheduled
    };
    const summary = await loadEtlStatus(fakeClient(), new Date(NOW), "prod");
    expect(summary.unregistered.map((u) => u.source)).toEqual(["Brand-New-Step"]);
    // Shown, never graded: it must not leak into the TRACKED rows or their counts.
    expect(summary.sources.some((r) => r.source === "Brand-New-Step")).toBe(false);
  });

  it("renders the section only when there is something in it", async () => {
    render(await Page({}));
    expect(screen.queryByTestId("etl-status-unregistered")).toBeNull();

    seen = { "Brand-New-Step": new Date(NOW - 2 * DAY) };
    render(await Page({}));
    const section = screen.getByTestId("etl-status-unregistered");
    expect(
      within(section).getByTestId("etl-status-unregistered-Brand-New-Step").textContent,
    ).toContain("Brand-New-Step");
  });
});

describe("etl source copy", () => {
  // A source with no entry must render as ITSELF. A status board whose first
  // column is empty for the newest import is worse than one that shows jargon.
  it("falls back to the raw source key for a source it has no copy for yet", () => {
    expect(sourceLabel("Brand-New-Import")).toBe("Brand-New-Import");
    expect(sourceDescription("Brand-New-Import")).toBeNull();
  });

  it("gives every tracked source a plain-language name and description", () => {
    for (const source of Object.keys(TRACKED)) {
      // If this fails on a source you just added: add its copy, do not delete
      // the assertion. The fallback above keeps the page honest meanwhile.
      expect(SOURCE_COPY[source]?.label, `${source} has no plain-language label`).toBeTruthy();
      expect(SOURCE_COPY[source]?.description, `${source} has no description`).toBeTruthy();
      expect(SOURCE_COPY[source]?.label, `${source} is labelled with its raw key`).not.toBe(source);
      // Whether a failure here is ours to fix or someone else's system —
      // graded from what the entrypoint actually reads, not guessable from
      // the label alone, so every tracked source needs a real answer.
      expect(SOURCE_COPY[source]?.origin, `${source} has no external/internal origin`).toMatch(
        /^(external|internal)$/,
      );
    }
  });
});
