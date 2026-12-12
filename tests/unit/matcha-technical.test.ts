/**
 * Matcha Technical expertise (a staging experiment):
 *  - the purpose is offered only while `MATCHA_TECHNICAL` is on;
 *  - the tools loader (`loadMatchaTools`): matching tools by name, the newest paper year, the
 *    open person's top tools and papers, the profile's Methods hide;
 *  - the row flag and the "Has this method on file" filter.
 * Mocks the DB. Names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { read } = vi.hoisted(() => ({
  read: {
    scholarTool: { findMany: vi.fn() },
    publication: { findMany: vi.fn() },
    publicationAuthor: { findMany: vi.fn() },
    fieldOverride: { findMany: vi.fn() },
    scholarFamily: { findMany: vi.fn() },
    familySuppressionOverlay: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/db", () => ({ db: { read } }));
vi.mock("@/lib/search", () => ({ PUBLICATIONS_INDEX: "pubs", searchClient: () => ({}) }));
vi.mock("@/lib/api/methods-overlay", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/api/methods-overlay")>();
  return {
    ...real,
    loadFamilyOverlayGate: async () => ({
      suppressed: new Set<string>(),
      sensitive: new Set([real.familyOverlayKey("animal_cell_models", "Mouse models")]),
    }),
  };
});

import { loadMatchaTools, loadOnTopicToolCounts, methodStems } from "@/lib/api/matcha-tools";
import {
  MATCHA_FACT_FILTERS,
  methodFlag,
  personFlags,
  toolText,
  type MatchaPersonFacts,
} from "@/lib/edit/matcha-person-facts";
import { MATCHA_PURPOSES, factPartsFor, matchaPurposesFor } from "@/lib/edit/matcha-purposes";

const none: MatchaPersonFacts = {
  leadershipTitles: [],
  namedProfessorship: null,
  honors: [],
  seesPatients: false,
};

describe("Technical expertise purpose", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is offered only while MATCHA_TECHNICAL is on, last in the tabs", () => {
    const su = { isSuperuser: true };
    expect(matchaPurposesFor(su, true).available).not.toContain("technical");
    vi.stubEnv("MATCHA_TECHNICAL", "on");
    expect(matchaPurposesFor(su, true).available).toEqual([
      "general",
      "industry",
      "donor",
      "press",
      "technical",
    ]);
    // Purposes off: Industry only, whatever the experiment's flag says.
    expect(matchaPurposesFor(su, false).available).toEqual(["industry"]);
  });

  it("shows full-time faculty, no fit, no outputs, the method filter off", () => {
    const t = MATCHA_PURPOSES.technical;
    expect(t.defaultPersonTypes).toEqual(["full_time_faculty"]);
    expect([t.showFit, t.angle, t.outputs, t.report]).toEqual([false, false, false, null]);
    expect(t.sections).toEqual(["methods", "notable"]);
    expect(t.discussionTopics).toBe(false);
    expect(new Set(factPartsFor(t))).toEqual(new Set(["tools", "notable"]));
    expect(t.factFilters).toEqual(["hasMethod"]);
    expect(t.defaultFactFilters).toEqual([]);
    // The picked methods come from the write-up, so it drafts the top rows itself.
    expect(t.autoDraft).toBe(true);
  });
});

describe("Technical display", () => {
  const tool = { name: "patch-clamp electrophysiology", papers: 3, lastYear: 2024 };

  it("flags the matching tool in the most papers, with its last year", () => {
    const f = {
      ...none,
      methodTools: [tool, { name: "patch clamping", papers: 1, lastYear: null }],
    };
    expect(methodFlag(f)).toBe("Uses patch-clamp electrophysiology in 3 papers, last in 2024");
    expect(personFlags(MATCHA_PURPOSES.technical.rowFlags, f, {})).toEqual([methodFlag(f)]);
    expect(methodFlag({ ...none, methodTools: [] })).toBeNull();
    expect(toolText({ name: "organoids", papers: 1, lastYear: null })).toBe("organoids · 1 paper");
  });

  it("filters to people with the method on file; not loaded fails", () => {
    const { test } = MATCHA_FACT_FILTERS.hasMethod;
    expect(test({ ...none, methodTools: [tool] }, {})).toBe(true);
    expect(test({ ...none, methodTools: [] }, {})).toBe(false);
    expect(test(null, {})).toBe(false);
  });
});

describe("methodStems", () => {
  it("lowercases, drops a final plural s, and drops short terms", () => {
    expect(methodStems(["Organoids", " Flow Cytometry ", "Mass", "MS", "organoid"])).toEqual([
      "organoid",
      "flow cytometry",
      "mass",
    ]);
  });

  it("adds the head without a generic tail, the -ing stem, and hyphens as spaces", () => {
    expect(methodStems(["patch-clamp techniques"])).toEqual([
      "patch-clamp technique",
      "patch clamp technique",
      "patch-clamp",
      "patch clamp",
    ]);
    expect(methodStems(["two-photon microscopy"])).toContain("two-photon");
    expect(methodStems(["CRISPR screening"])).toEqual(["crispr screening", "crispr screen"]);
    expect(methodStems(["single-cell RNA sequencing"])).toContain("single-cell rna");
    // a derived stem keeps two words: never "rna" or "screen"
    expect(methodStems(["RNA sequencing", "screening"])).toEqual([
      "rna sequencing",
      "rna sequenc",
      "screening",
    ]);
  });
});

describe("loadOnTopicToolCounts", () => {
  it("counts each tool's on-topic papers, only for people with descriptors", async () => {
    read.scholarTool.findMany.mockResolvedValue([
      { cwid: "aaa1001", toolName: "pyrosequencing", category: null, pmidCount: 2, pmids: ["11", "12"] },
      { cwid: "aaa1001", toolName: "flow cytometry", category: null, pmidCount: 5, pmids: ["13"] },
    ]);
    const search = vi.fn(async () => ({
      body: { hits: { hits: [{ _source: { pmid: "11" } }, { _source: { pmid: "12" } }] } },
    }));
    const out = await loadOnTopicToolCounts(
      ["aaa1001", "bbb2002"],
      new Map([["aaa1001", ["D003424"]], ["bbb2002", []]]),
      search,
    );
    expect(search).toHaveBeenCalledOnce();
    expect([...out]).toEqual([["aaa1001", new Map([["pyrosequencing", 2]])]]);
  });
});

describe("toolText for a topic", () => {
  it("says how many of the papers are on topic", () => {
    expect(toolText({ name: "Pyrosequencing", papers: 9, lastYear: 2024, onTopicPapers: 4 })).toBe(
      "Pyrosequencing · 4 on-topic papers of 9, last in 2024",
    );
  });
});

describe("loadMatchaTools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    read.scholarTool.findMany.mockImplementation(async (q: { where: { OR?: unknown } }) =>
      q.where.OR
        ? [
            {
              cwid: "aaa1001",
              toolName: "patient-derived organoids",
              pmidCount: 2,
              pmids: ["11", "12"],
            },
            { cwid: "bbb2002", toolName: "cerebral organoids", pmidCount: 1, pmids: ["21"] },
          ]
        : [
            { cwid: "aaa1001", toolName: "flow cytometry", pmidCount: 5, pmids: ["13"] },
            {
              cwid: "aaa1001",
              toolName: "patient-derived organoids",
              pmidCount: 2,
              pmids: ["11", "12"],
            },
          ],
    );
    read.publication.findMany.mockResolvedValue([
      { pmid: "11", year: 2019, title: "Organoids from a first cohort", journal: "Invented Gut" },
      { pmid: "12", year: 2025, title: "Organoids from a second cohort", journal: null },
      { pmid: "13", year: 2022, title: "Sorting invented cells", journal: "Invented Cytometry" },
      { pmid: "21", year: 2020 },
    ]);
    read.publicationAuthor.findMany.mockResolvedValue([]);
    read.fieldOverride.findMany.mockResolvedValue([{ entityId: "bbb2002" }]);
    read.familySuppressionOverlay.findMany.mockResolvedValue([]);
  });

  describe("the open person's top tools, for the search's topic", () => {
    const tools = [
      {
        cwid: "aaa1001",
        toolName: "t-test",
        category: "Conventional statistical testing",
        pmidCount: 9,
        pmids: ["11", "12", "13"],
      },
      { cwid: "aaa1001", toolName: "flow cytometry", category: "Cytometry", pmidCount: 5, pmids: ["13"] },
      {
        cwid: "aaa1001",
        toolName: "pyrosequencing",
        category: "Sequencing",
        pmidCount: 2,
        pmids: ["11", "12"],
      },
    ];
    const uisByCwid = new Map([["aaa1001", ["D003424"]]]);
    const onTopic = (pmids: string[]) =>
      vi.fn(async () => ({ body: { hits: { hits: pmids.map((pmid) => ({ _source: { pmid } })) } } }));
    beforeEach(() => {
      read.scholarTool.findMany.mockResolvedValue(tools);
      read.fieldOverride.findMany.mockResolvedValue([]);
      read.familySuppressionOverlay.findMany.mockResolvedValue([
        { familyLabel: "Conventional statistical testing" },
      ]);
    });

    it("lists the tools of their on-topic papers, without the generic families", async () => {
      const search = onTopic(["11", "12", "99"]);
      const out = await loadMatchaTools(["aaa1001"], [], true, { uisByCwid, search });
      expect(out.get("aaa1001")?.topTools).toEqual([
        { name: "pyrosequencing", papers: 2, lastYear: 2025, onTopicPapers: 2, pmids: ["11", "12"] },
      ]);
      expect(JSON.stringify(search.mock.calls[0])).toContain("D003424");
    });

    it("falls back to the most-used tools when none is on topic or the lookup fails", async () => {
      const want = [
        { name: "flow cytometry", papers: 5, lastYear: 2022, pmids: ["13"] },
        { name: "pyrosequencing", papers: 2, lastYear: 2025, pmids: ["11", "12"] },
      ];
      const none = await loadMatchaTools(["aaa1001"], [], true, { uisByCwid, search: onTopic([]) });
      expect(none.get("aaa1001")?.topTools).toEqual(want);
      const failed = await loadMatchaTools(["aaa1001"], [], true, {
        uisByCwid,
        search: vi.fn(async () => {
          throw new Error("timeout");
        }),
      });
      expect(failed.get("aaa1001")?.topTools).toEqual(want);
    });
  });

  it("matches tool names on the stems, adds the last year, honors the Methods hide", async () => {
    const out = await loadMatchaTools(["aaa1001", "bbb2002"], ["Organoids"]);
    expect(read.scholarTool.findMany).toHaveBeenCalledOnce();
    expect(read.scholarTool.findMany.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
      OR: [{ toolName: { contains: "organoid" } }],
    });
    expect(read.fieldOverride.findMany.mock.calls[0][0].where.fieldName).toBe("hideMethods");
    expect(out.get("aaa1001")).toEqual({
      methodTools: [{ name: "patient-derived organoids", papers: 2, lastYear: 2025 }],
    });
    // Hid Methods and Tools on the profile.
    expect(out.get("bbb2002")).toEqual({ methodTools: [] });
  });

  it("lists the open person's top tools and their papers", async () => {
    const out = await loadMatchaTools(["aaa1001"], ["organoids"], true);
    expect(out.get("aaa1001")?.topTools).toEqual([
      { name: "flow cytometry", papers: 5, lastYear: 2022, pmids: ["13"] },
      { name: "patient-derived organoids", papers: 2, lastYear: 2025, pmids: ["11", "12"] },
    ]);
  });

  it("lists every specific tool with all its papers, and the papers with the person's role", async () => {
    read.publicationAuthor.findMany.mockResolvedValue([
      { cwid: "aaa1001", pmid: "11", isFirst: true, isLast: true },
      { cwid: "aaa1001", pmid: "12", isFirst: false, isLast: true },
    ]);
    const mine = (await loadMatchaTools(["aaa1001"], ["organoids"], true)).get("aaa1001")!;
    expect(mine.allTools).toEqual([
      { name: "flow cytometry", papers: 5, lastYear: 2022, pmids: ["13"] },
      { name: "patient-derived organoids", papers: 2, lastYear: 2025, pmids: ["11", "12"] },
    ]);
    expect(mine.methodTools?.[0].pmids).toEqual(["11", "12"]);
    // First wins over last; neither flag is unknown, never "middle".
    expect(mine.toolPapers).toEqual({
      "11": { title: "Organoids from a first cohort", journal: "Invented Gut", year: 2019, role: "first" },
      "12": { title: "Organoids from a second cohort", journal: null, year: 2025, role: "last" },
      "13": { title: "Sorting invented cells", journal: "Invented Cytometry", year: 2022, role: null },
    });
    expect(read.publication.findMany).toHaveBeenCalledOnce();
    expect(read.publicationAuthor.findMany).toHaveBeenCalledOnce();
    // The whole run reads neither titles nor roles.
    vi.clearAllMocks();
    const run = (await loadMatchaTools(["aaa1001"], ["organoids"])).get("aaa1001")!;
    expect(run.allTools).toBeUndefined();
    expect(run.toolPapers).toBeUndefined();
    expect(read.publication.findMany.mock.calls[0][0].select).toEqual({ pmid: true, year: true });
    expect(read.publicationAuthor.findMany).not.toHaveBeenCalled();
  });

  it("publicOnly keeps only tools in a family a public surface may show", async () => {
    read.fieldOverride.findMany.mockResolvedValue([]);
    read.scholarTool.findMany.mockResolvedValue([
      { cwid: "aaa1001", toolName: "colon organoids", category: "Organoids", pmidCount: 3, pmids: [] },
      { cwid: "aaa1001", toolName: "organoid mice", category: "Mouse models", pmidCount: 9, pmids: [] },
      { cwid: "aaa1001", toolName: "organoid kit", category: null, pmidCount: 1, pmids: [] },
    ]);
    read.scholarFamily.findMany.mockResolvedValue([
      { cwid: "aaa1001", supercategory: "animal_cell_models", familyLabel: "Organoids" },
      { cwid: "aaa1001", supercategory: "animal_cell_models", familyLabel: "Mouse models" },
    ]);
    const out = await loadMatchaTools(["aaa1001"], ["organoids"], false, { publicOnly: true });
    expect(out.get("aaa1001")?.methodTools?.map((t) => t.name)).toEqual(["colon organoids"]);
  });

  it("no terms: method tools unknown, and no tool query", async () => {
    const out = await loadMatchaTools(["aaa1001"], []);
    expect(read.scholarTool.findMany).not.toHaveBeenCalled();
    expect(out.get("aaa1001")).toEqual({});
  });
});
