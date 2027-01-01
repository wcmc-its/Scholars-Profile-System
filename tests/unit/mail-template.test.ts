/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { buildRawMessage } from "@/lib/edit/mailer";
import { orcidInviteEmail } from "@/lib/mail/orcid-invite";
import { inlineImagesFor } from "@/lib/mail/images";
import { greetingFor, renderHtml, renderText } from "@/lib/mail/template";

const invite = {
  displayName: "Dr. Jane Example",
  orcid: "0000-0002-1825-0097",
  kind: "invite" as const,
  connectUrl: "https://scholars.example/edit?attr=identifiers-profiles",
  profileUrl: "https://scholars.example/jane-example",
};

/** Decode every base64 body of a given content type out of a raw message. */
function bodies(raw: string, type: string): string[] {
  return raw
    .split(/\r\n--[^\r\n]+/)
    .filter((p) => p.includes(`Content-Type: ${type}`))
    .map((p) => Buffer.from(p.split("\r\n\r\n").slice(1).join("").replace(/\r\n/g, ""), "base64").toString("utf8"));
}

describe("greetingFor", () => {
  it("uses the first name and skips a leading title", () => {
    expect(greetingFor("Dr. Jane Example")).toBe("Hi Jane,");
    expect(greetingFor("Jane")).toBe("Hi Jane,");
  });
  it("falls back when there is no name", () => {
    expect(greetingFor(null)).toBe("Hello,");
    expect(greetingFor("  ")).toBe("Hello,");
  });
});

describe("template", () => {
  it("escapes interpolated values", () => {
    const html = renderHtml({ headline: `<b>"x"</b>`, greeting: "Hi <i>,", paragraphs: [{ text: "a & b", strong: "<s>" }] });
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<i>");
    expect(html).not.toContain("<s>");
    expect(html).toContain("a &amp; b");
  });

  it("attaches exactly the logos the HTML names", () => {
    const html = renderHtml({ headline: "h", paragraphs: [] });
    expect(inlineImagesFor(html).map((i) => i.cid)).toEqual(["wcm-its-logo"]);
    expect(inlineImagesFor("<p>no images</p>")).toEqual([]);
    expect(inlineImagesFor(html).every((i) => i.content.subarray(1, 4).toString() === "PNG")).toBe(true);
  });

  it("puts the opt-out link in both parts only when given", () => {
    const c = { headline: "h", paragraphs: [], optOutUrl: "https://x.example/out" };
    expect(renderHtml(c)).toContain("https://x.example/out");
    expect(renderText(c)).toContain("https://x.example/out");
    expect(renderHtml({ headline: "h", paragraphs: [] })).not.toContain("Don't email me");
  });
});

describe("orcidInviteEmail", () => {
  it("shows the iD on file and asks to confirm it", () => {
    const { subject, content } = orcidInviteEmail(invite);
    expect(subject).toBe("Confirm your ORCID iD in WCM Scholars");
    expect(renderHtml(content)).toContain('<strong><a href="https://orcid.org/0000-0002-1825-0097"');
    expect(renderText(content)).toContain("0000-0002-1825-0097 (https://orcid.org/0000-0002-1825-0097)");
    expect(renderHtml(content)).not.toContain("prefers-color-scheme");
    expect(renderHtml(content)).toContain("white-space:nowrap;\">Confirm my ORCID iD</a>");
    expect(renderText(content)).toContain("Edit my profile, then Identifiers & profiles");
    expect(content.greeting).toBe("Hi Jane,");
    expect(content.cta?.url).toBe(invite.connectUrl);
  });

  it("names the button the page shows in each state", () => {
    const text = (extra: object) => renderText(orcidInviteEmail({ ...invite, ...extra }).content);
    expect(text({})).toContain("select Sign in to ORCID to verify,");
    expect(text({ orcid: null })).toContain("select Connect your ORCID iD,");
    const suggested = orcidInviteEmail({ ...invite, orcid: null, suggestedOrcid: "0000-0001-5109-3700" });
    expect(suggested.subject).toBe("Is this your ORCID iD? Confirm it in WCM Scholars");
    const t = renderText(suggested.content);
    expect(t).toContain("We think this may be your ORCID iD: 0000-0001-5109-3700 (https://orcid.org/0000-0001-5109-3700)");
    expect(t).toContain("select Sign in to ORCID to confirm,");
    expect(t).toContain("Select Not me");
    expect(t).not.toContain("doesn't have an ORCID iD for you");
  });

  it("asks to connect when there is no iD, and points to registration", () => {
    const { subject, content } = orcidInviteEmail({ ...invite, orcid: null });
    expect(subject).toBe("Connect your ORCID iD to WCM Scholars");
    expect(renderText(content)).toContain("you can create one for free during the same step");
    expect(renderText(content)).toContain("https://orcid.org/register");
    expect(renderText(content)).not.toContain("on file for you");
  });

  it("does not promise a profile to someone who has none", () => {
    const text = renderText(orcidInviteEmail({ ...invite, profileUrl: undefined, newArrival: true }).content);
    expect(text).not.toContain("Scholars profile");
    expect(text).toContain("counted in your program's reports");
  });

  it("welcomes a new arrival and marks a reminder", () => {
    expect(renderText(orcidInviteEmail({ ...invite, newArrival: true }).content)).toContain("Welcome to Weill Cornell Medicine");
    const r = orcidInviteEmail({ ...invite, kind: "reminder", newArrival: true });
    expect(r.subject).toBe("Reminder: Confirm your ORCID iD in WCM Scholars");
    expect(renderText(r.content)).toContain("A month ago");
    expect(renderText(r.content)).not.toContain("Welcome");
  });
});

describe("buildRawMessage", () => {
  const { subject, content } = orcidInviteEmail(invite);
  const html = renderHtml(content);
  const text = renderText(content);
  const mail = { to: "jane@example.edu", subject, text, html, inlineImages: inlineImagesFor(html), fromName: "Scholars" };
  const raw = buildRawMessage(mail, "no-reply@scholars.example", "B").toString("utf8");

  it("carries the text, the HTML and each inline image once", () => {
    expect(raw).toContain('From: "Scholars" <no-reply@scholars.example>');
    expect(raw).toContain("To: jane@example.edu");
    expect(raw).toContain('Content-Type: multipart/alternative; boundary="alt-B"');
    expect(bodies(raw, "text/plain")).toEqual([text]);
    expect(bodies(raw, "text/html")).toEqual([html]);
    expect(raw.match(/Content-ID: <wcm-its-logo>/g)).toHaveLength(1);
    expect(raw.trimEnd().endsWith("--alt-B--")).toBe(true);
  });

  it("keeps base64 lines to 76 columns", () => {
    expect(raw.split("\r\n").every((l) => l.length <= 78)).toBe(true);
  });

  it("cannot be given an extra header through the subject, recipient or sender name", () => {
    const evil = buildRawMessage(
      { ...mail, to: "a@example.edu\r\nBcc: x@evil.example", subject: "Hi\r\nBcc: y@evil.example", fromName: 'S"\r\nBcc: z@evil.example' },
      "no-reply@scholars.example",
      "B",
    ).toString("utf8");
    const headers = evil.split("\r\n\r\n")[0].split("\r\n");
    expect(headers.filter((h) => /^bcc:/i.test(h))).toEqual([]);
    expect(headers).toHaveLength(5); // From, To, Subject, MIME-Version, Content-Type
  });

  it("encodes a non-ASCII subject", () => {
    const r = buildRawMessage({ ...mail, subject: "Votre iD — ORCID" }, "no-reply@scholars.example", "B").toString("utf8");
    expect(r).toMatch(/Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=/);
  });
});
