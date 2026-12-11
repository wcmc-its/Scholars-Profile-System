/**
 * The Technical detail panel's methods section (`methodsView`): which of its four views it
 * shows, and how a line is summarised. People, tools and paper titles are invented.
 */
import { describe, expect, it } from "vitest";

import type { MethodPill } from "@/lib/edit/matcha-brief-types";
import { interimMetaText, methodMetaText, methodsView } from "@/lib/edit/matcha-methods-view";
import type { MatchaToolFact, MatchaToolPaper } from "@/lib/edit/matcha-person-facts";

const paper = (
  year: number | null,
  role: MatchaToolPaper["role"] = null,
  title = `Paper of ${year}`,
): MatchaToolPaper => ({ title, journal: "Journal of Invented Results", year, role });
const PAPERS: Record<string, MatchaToolPaper> = {
  "11": paper(2017, "last"),
  "12": paper(2019, "first"),
  "13": paper(2022, "last"),
  "14": paper(2025),
  "15": paper(2023, "first"),
};
const tool = (name: string, pmids: string[], lastYear: number | null = null): MatchaToolFact => ({
  name,
  papers: pmids.length,
  lastYear,
  pmids,
});
const ALL = [
  tool("Lattice imaging", ["11", "12", "13"], 2022),
  tool("lattice-imaging", ["13", "14"], 2025),
  tool("Glow assay", ["12", "14", "15"], 2025),
  tool("Tide sequencing", ["15"], 2023),
];
const pill = (label: string, from: string[], onRequest?: boolean): MethodPill => ({
  label,
  kind: "method",
  from,
  ...(onRequest === undefined ? {} : { onRequest }),
});
const view = (over: Partial<Parameters<typeof methodsView>[0]>) =>
  methodsView({
    pills: null,
    allTools: ALL,
    namesMethod: true,
    methodTools: undefined,
    topTools: [],
    toolPapers: PAPERS,
    ...over,
  });

describe("methodMetaText", () => {
  it("writes the count, the years and the roles known", () => {
    expect(methodMetaText({ papers: 6, fromYear: 2017, toYear: 2025, first: 0, last: 4 })).toBe(
      "6 papers · 2017 to 2025 · last author on 4",
    );
    expect(methodMetaText({ papers: 3, fromYear: 2019, toYear: 2024, first: 1, last: 2 })).toBe(
      "3 papers · 2019 to 2024 · first author on 1 · last author on 2",
    );
    expect(methodMetaText({ papers: 1, fromYear: 2023, toYear: 2023, first: 1, last: 0 })).toBe(
      "1 paper · 2023 · first author",
    );
    expect(methodMetaText({ papers: 1, fromYear: 2023, toYear: 2023, first: 0, last: 0 })).toBe(
      "1 paper · 2023",
    );
  });

  it("collapses one year, and leaves unknown years out", () => {
    expect(methodMetaText({ papers: 2, fromYear: 2021, toYear: 2021, first: 0, last: 0 })).toBe(
      "2 papers · 2021",
    );
    expect(methodMetaText({ papers: 2, fromYear: null, toYear: null, first: 0, last: 1 })).toBe(
      "2 papers · last author on 1",
    );
  });

  it("never says middle", () => {
    const v = view({ pills: [pill("Imaging", ["Lattice imaging"]), pill("Assays", ["Glow assay"])] });
    expect(JSON.stringify(v)).not.toMatch(/middle/i);
  });
});

describe("interimMetaText", () => {
  it("keeps the on-topic wording, without the name, and adds the role", () => {
    expect(
      interimMetaText(
        { name: "Lattice imaging", papers: 9, lastYear: 2022, onTopicPapers: 3, pmids: ["11", "12", "13"] },
        PAPERS,
      ),
    ).toBe("3 on-topic papers of 9 · last in 2022 · first author on 1 · last author on 2");
    expect(interimMetaText({ name: "Tide sequencing", papers: 1, lastYear: null }, PAPERS)).toBe("1 paper");
  });
});

describe("methodsView", () => {
  it("heads the section by whether the request named a method", () => {
    expect(view({ namesMethod: false }).heading).toBe("How they study this");
    expect(view({}).heading).toBe("Methods for this request");
    // A topic-only request still lists a tool its terms match, never as named in the request.
    const topic = view({ namesMethod: false, methodTools: [ALL[0]] });
    expect(topic.kind === "interim" && topic.lines.map((l) => l.named)).toEqual([false]);
  });

  it("no ready brief: the name matches, then the on-topic tools, each once", () => {
    const v = view({
      methodTools: [ALL[2]],
      topTools: [
        { ...ALL[2], onTopicPapers: 2 },
        { ...ALL[0], onTopicPapers: 2, pmids: ["11", "13"] },
        ALL[3],
      ],
    });
    expect(v.kind).toBe("interim");
    if (v.kind !== "interim") return;
    expect(v.lines.map((l) => [l.label, l.named])).toEqual([
      ["Glow assay", true],
      ["Lattice imaging", false],
    ]);
    expect(v.lines[1].meta).toBe("2 on-topic papers of 3 · last in 2022 · last author on 2");
    expect(view({}).kind).toBe("interim");
  });

  it("a brief's picks: several spellings as one line, over the union of their papers", () => {
    const v = view({ pills: [pill("Lattice imaging", ["lattice imaging", "LATTICE-IMAGING"])] });
    expect(v.kind).toBe("methods");
    if (v.kind !== "methods") return;
    expect(v.picked).toBe(true);
    expect(v.lines).toHaveLength(1);
    expect(v.lines[0].spellings).toEqual(["Lattice imaging", "lattice-imaging"]);
    expect(v.lines[0].papers.map((p) => p.pmid)).toEqual(["14", "13", "12", "11"]);
    expect(v.lines[0].meta).toBe("4 papers · 2017 to 2025 · first author on 1 · last author on 2");
    expect(v.listedToolNames).toEqual(["Lattice imaging", "lattice-imaging"]);
    expect(v.allToolsCount).toBe(4);
  });

  it("leaves out a pick off the request and one no tool resolves; shows one with no verdict", () => {
    const v = view({
      pills: [
        pill("Imaging", ["Lattice imaging"]),
        pill("Assays", ["Glow assay"], false),
        pill("Sequencing", ["Tide sequencing", "Glow assay"], true),
        pill("Not on file", ["Harbor cytometry"], true),
      ],
    });
    expect(v.kind === "methods" && v.lines.map((l) => l.label)).toEqual(["Imaging", "Sequencing"]);
  });

  it("puts the picks the request names first, otherwise in the model's order", () => {
    const v = view({
      pills: [
        pill("Imaging", ["Lattice imaging"]),
        pill("Assays", ["Glow assay"]),
        pill("Sequencing", ["Tide sequencing"]),
      ],
      methodTools: [ALL[3]],
    });
    expect(v.kind === "methods" && v.lines.map((l) => [l.label, l.named])).toEqual([
      ["Sequencing", true],
      ["Imaging", false],
      ["Assays", false],
    ]);
  });

  it("one or two papers behind the picks: the papers, newest first, with their picks", () => {
    const two = view({
      pills: [pill("Imaging", ["Ridge blotting"]), pill("Sequencing", ["Tide sequencing"], false)],
      allTools: [tool("Ridge blotting", ["13", "14"], 2025), ALL[3]],
    });
    expect(two.kind).toBe("papers");
    if (two.kind !== "papers") return;
    expect(two.papers.map((p) => [p.pmid, p.year, p.role, p.labels])).toEqual([
      ["14", 2025, null, ["Imaging"]],
      ["13", 2022, "last", ["Imaging"]],
    ]);
    const one = view({ pills: [pill("Sequencing", ["Tide sequencing"]), pill("Tides", ["tide sequencing"])] });
    expect(one.kind === "papers" && one.papers.map((p) => [p.pmid, p.labels])).toEqual([
      ["15", ["Sequencing", "Tides"]],
    ]);
    // Three papers is a method list again.
    expect(view({ pills: [pill("Assays", ["Glow assay"])] }).kind).toBe("methods");
    // A pick with no paper listed cannot be shown by paper.
    expect(
      view({ pills: [pill("Sequencing", ["Tide sequencing"])], allTools: [{ ...ALL[3], pmids: [] }] }).kind,
    ).toBe("methods");
  });

  it("no pick bears on the request: the name matches, else nothing", () => {
    const off = [pill("Assays", ["Glow assay"], false)];
    const named = view({ pills: off, methodTools: [ALL[0]] });
    expect(named.kind).toBe("methods");
    if (named.kind !== "methods") return;
    expect(named.picked).toBe(false);
    expect(named.lines.map((l) => [l.label, l.named, l.meta])).toEqual([
      ["Lattice imaging", true, "3 papers · 2017 to 2022 · first author on 1 · last author on 2"],
    ]);
    expect(view({ pills: off, methodTools: [] }).kind).toBe("none");
    expect(view({ pills: [] }).kind).toBe("none");
    // Hid their methods: no tools on file, so no pick resolves.
    expect(view({ pills: [pill("Imaging", ["Lattice imaging"])], allTools: [] }).kind).toBe("none");
  });
});
