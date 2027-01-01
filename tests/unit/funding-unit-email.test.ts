/** The grant emails: what the dates may say, what the reader is told, and the Scholars page. */
import { describe, expect, it } from "vitest";

import { type EmailGrant, emailBody, grantEmail, grantEmailParts, grantText } from "@/lib/funding/unit-email";

const grant = (o: Partial<EmailGrant> = {}): EmailGrant => ({
  title: "Example Imaging Award", sponsor: "Example Agency for Health (EX-H)", url: "https://www.example.org/call?a=1&b=2",
  due: "2027-01-19", dueKind: null, forecast: false, allYear: false, about: "Imaging of example tissue.", who: "",
  amount: null, wcmLimit: null, wcmDeadline: null, ...o,
});
const sender = { name: "Sam Sender", dept: "Example Library" };
const email = (g: Partial<EmailGrant> = {}, o: object = {}) =>
  grantEmail({ grants: [grant(g)], person: "Ann Q. Example", sender, ...o });

describe("dates", () => {
  it.each([
    [{}, "EX-H funding due Jan 19: Example Imaging Award", "Due: Tue, Jan 19, 2027. Check what is due"],
    [{ dueKind: "application" }, "EX-H funding due Jan 19: ", "Application due: Tue, Jan 19, 2027\n"],
    [{ dueKind: "letter of intent" }, "EX-H funding, letter of intent due Jan 19: ", "Letter of intent: Tue, Jan 19, 2027. Due before the full"],
    // Not deadlines, so never in the subject.
    [{ dueKind: "closing" }, "EX-H funding: ", "Listing closes: Tue, Jan 19, 2027. The deadline may be earlier."],
    [{ forecast: true }, "EX-H funding: ", "Expected: Tue, Jan 19, 2027. Not open yet."],
    [{ due: null, allYear: true }, "EX-H funding: ", "Deadline: Open all year"],
    [{ due: null }, "EX-H funding: ", "Deadline: See the call"],
    // Ours comes first when it is sooner.
    [{ wcmDeadline: "2027-01-05" }, "EX-H funding, Weill Cornell deadline Jan 5: ", "Weill Cornell deadline: Tue, Jan 5, 2027"],
  ])("%j", (o, subject, line) => {
    expect(email(o).subject).toContain(subject);
    expect(grantText([grant(o)])).toContain(line);
  });
});

describe("the message", () => {
  const work = [{ kind: "Leads grant", title: "Example cohort" }, { kind: "Paper", title: "A <b>paper</b>" }];

  it("gives our reason, then the reader's own work", () => {
    expect(email({}, { why: "Trials of example imaging (last author)", work }).after).toBe(
      "Why I thought of you:\nTrials of example imaging\n• Your grant “Example cohort”\n• Your paper “A <b>paper</b>”\n\n" +
        "If it’s not a fit, just reply and tell me what would be.\n\nBest regards,\nSam Sender\nExample Library, Weill Cornell Medicine",
    );
  });
  it.each(["Runs an example cohort", "Trials show their interest", "Leads imaging work"])(
    "leaves out a reason written about the reader: %s",
    (why) => expect(email({}, { why, work }).after).not.toContain(why),
  );
  it("gives a group no reason and no name", () => {
    const w = grantEmail({ grants: [grant()], person: null, why: "Trials of imaging", sender });
    expect(w.before).toMatch(/^Dear colleague,/);
    expect(w.after).not.toContain("Trials");
  });
  it("says what a letter of intent is", () => {
    expect(email({ dueKind: "letter of intent" }).before).toContain("The first step is a letter of intent");
    expect(email().before).toBe("Dear Dr. Example,\n\nThis EX-H call may fit your work.");
  });
});

describe("the page Scholars sends", () => {
  const w = email({}, { work: [{ kind: "Paper", title: "A <b>paper</b>" }] });
  const { html, text } = grantEmailParts({ ...w, before: "Hi <script>x</script>" }, [grant()], sender.name);

  it("escapes everything, needs no image, and names where the button goes", () => {
    expect(html).not.toMatch(/<script|<b>paper|<img|cid:/);
    expect(html).toContain('<a href="https://www.example.org/call?a=1&amp;b=2"');
    expect(html).toContain("View the call on example.org");
    expect(html).toContain("<strong>Why I thought of you:</strong>");
  });
  it("says the same in plain text", () => {
    expect(text).toContain(emailBody({ before: "Hi <script>x</script>", after: w.after }, [grant()]));
    expect(text).toMatch(/Replies go to Sam Sender\.$/);
  });
  it("has no button without a web address", () => {
    expect(grantEmailParts(w, [grant({ url: null })], "").html).not.toContain("View the call");
  });
});
