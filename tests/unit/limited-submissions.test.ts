/**
 * Limited-submission emails (etl/opportunities/limited-submissions.ts). SYNTHETIC
 * emails, invented programs and links (this repo is public). Each case is a trap seen
 * in the real archive.
 */
import { describe, expect, it } from "vitest";

import { limitedLines, parseLimitedEmail, parseLimitedLines } from "@/etl/opportunities/limited-submissions";

const APPLY = "https://weillcornell.az1.qualtrics.com/x";
const one = (lines: string[], sent: string) => parseLimitedLines(lines, sent)[0];

describe("parseLimitedLines", () => {
  it("reads the fields, skips the summary and notes, and stops at the footer", () => {
    const programs = parseLimitedLines(
      [
        "Internal Deadline December 10, 2026:", "Acme Scholars (Short Fuse)", "Acme Scholars (Short Fuse)",
        "Internal Application Deadline: Thursday, December 10, 2026", "Short Fuse Deadline", "Program Description: Good work.",
        "Number of Applications: 1 (not shared with Ithaca)", "Eligibility:", "PhD", "Must be nice",
        `[[Click here to apply by December 10, 2027]]<${APPLY}>`, "Look out for our correspondence!", "Budget: not ours",
      ],
      "2026-12-08",
    );
    expect(programs).toHaveLength(1);
    expect(programs[0]).toMatchObject({
      title: "Acme Scholars (Short Fuse)", internalDeadline: "2026-12-10", description: "Good work.",
      eligibility: "PhD\nMust be nice", budget: "", sharedWithIthaca: false, flags: ["apply link says 2027-12-10"],
    });
  });

  it("splits programs, and keeps the sponsor's deadline apart from WCM's", () => {
    const programs = parseLimitedLines(
      [
        "[[NSF Thing]]<https://nsf.example.gov/a>", "Limit on number of proposals per organization: 2", "Internal Deadline: December 20, 2026",
        "External Deadline: March 2, 2027", "[[NIH Other]]<https://nih.example.gov/b>", "Internal Deadline: January 5, 2027",
      ],
      "2026-12-08",
    );
    expect(programs.map((p) => [p.title, p.internalDeadline, p.sponsorDeadline, p.limit, p.funderUrl])).toEqual([
      ["NSF Thing", "2026-12-20", "2027-03-02", "2", "https://nsf.example.gov/a"],
      ["NIH Other", "2027-01-05", "", "", "https://nih.example.gov/b"],
    ]);
  });

  it("uses the apply link when the deadline line has the wrong year or the wrong text", () => {
    const apply = (d: string) => `[[Click here to apply by ${d}]]<${APPLY}>`;
    expect(one(["ADA", "Internal Deadline: Tuesday, May 30, 2022", "Budget: 1", apply("May 30, 2023")], "2023-04-18").internalDeadline).toBe("2023-05-30");
    expect(one(["Prize", "Internal Deadline: One fellow will be selected.", "Budget: 1", apply("January 10, 2022")], "2022-01-04").internalDeadline).toBe("2022-01-10");
  });

  it("gives a date without a year its next occurrence", () => {
    expect(one(["A", "Internal Deadline: January 5"], "2026-12-08").internalDeadline).toBe("2027-01-05");
    expect(one(["A", "Internal Deadline: December 1"], "2026-12-08").internalDeadline).toBe("2026-12-01");
  });

  it("keeps a program with no date when the email says to ask the department", () => {
    expect(one(["Acme", "Internal Deadline: Please contact your department"], "2026-12-08")).toMatchObject({ title: "Acme", internalDeadline: "" });
    expect(parseLimitedLines(["Acme", "Internal Deadline: soon"], "2026-12-08")).toEqual([]);
  });

  it("joins a title wrapped over two lines, and a funder line the summary shows joined", () => {
    expect(one(["Centers for Widgets", "(P30 Clinical Trial Optional)", "Internal Deadline: May 1, 2027"], "2027-04-01").title).toBe(
      "Centers for Widgets (P30 Clinical Trial Optional)",
    );
    expect(
      one(["Acme Foundation - Seed Grant", "x", "Acme Foundation", "Seed Grant", "Internal Deadline: May 1, 2027"], "2027-04-01").title,
    ).toBe("Acme Foundation - Seed Grant");
  });

  it("marks a round the sponsor has not opened, and takes the mark out of the title", () => {
    for (const title of ["Acme Scholars (Anticipated)", "Acme Scholars - Anticipated", "Acme Scholars (Tentative)"]) {
      expect(one([title, "Internal Deadline: May 1, 2027"], "2027-04-01")).toMatchObject({ title: "Acme Scholars", anticipated: true });
    }
  });

  it("reads whether Ithaca shares the limit, or that the email does not say", () => {
    const shared = (limit: string) =>
      one(["Acme", "Internal Deadline: May 1, 2027", `Number of Applications: ${limit}`], "2027-04-01").sharedWithIthaca;
    expect(shared("2 LOIs from Cornell (including Ithaca)")).toBe(true);
    expect(shared("1 application (shared with Ithaca)")).toBe(true);
    expect(shared("1 application from WCM (not including Ithaca)")).toBe(false);
    expect(shared("2 applications from WCM (Ithaca not involved)")).toBe(false);
    expect(shared("2")).toBeNull();
  });

  it("removes staff mailboxes from text that becomes public", () => {
    const p = one(["Acme", "Internal Deadline: May 1, 2027", "Eligibility: Faculty. Ask jd@med.example.edu first."], "2027-04-01");
    expect(p.eligibility).toBe("Faculty. Ask first.");
  });
});

describe("HTML", () => {
  const safelink = (u: string) => `https://nam12.safelinks.protection.outlook.com/?url=${encodeURIComponent(u)}&amp;data=x`;
  const proofpoint = "https://urldefense.proofpoint.com/v2/url?u=https-3A__www.acme.example.org_grant-2Dprograms&d=x";
  const html =
    `<div>Acme Scholars<div>Internal Deadline: May 1, 2027</div></div><p>Budget: <b>$1</b></p>` +
    `<p><a href="${safelink(proofpoint)}">Foundation website</a></p>`;

  it("breaks lines where a block starts, and unwraps a link wrapped twice", () => {
    expect(limitedLines(html)).toEqual([
      "Acme Scholars", "Internal Deadline: May 1, 2027", "Budget: $1", "[[Foundation website]]<https://www.acme.example.org/grant-programs>",
    ]);
  });

  it("reads HTML and plain emails alike", () => {
    const eml = (type: string, body: string) => `From: x\r\nSubject: y\r\nContent-Type: ${type}; charset="utf-8"\r\n\r\n${body}`;
    const plain = "Acme Scholars\r\nInternal Deadline: May 1, 2027\r\nBudget: $1\r\nFoundation website<https://www.acme.example.org/grant-programs>";
    const fromHtml = parseLimitedEmail(eml("text/html", html), "2027-04-01");
    expect(fromHtml).toHaveLength(1);
    expect(parseLimitedEmail(eml("text/plain", plain), "2027-04-01")).toEqual(fromHtml);
  });
});
