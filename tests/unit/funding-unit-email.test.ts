/** The grant emails: what the dates may say, what the reader is told, and the Scholars page. */
import { describe, expect, it } from "vitest";

import { type EmailGrant, emailBody, grantEmail, grantEmailParts, grantText } from "@/lib/funding/unit-email";

const grant = (o: Partial<EmailGrant> = {}): EmailGrant => ({
  title: "Example Imaging Award", sponsor: "Example Agency for Health (EX-H)", url: "https://www.example.org/call?a=1&b=2",
  due: "2027-01-19", dueKind: null, dueStep: null, dueTime: null, dueRequired: null, subject: null, forecast: false, allYear: false, about: "Imaging of example tissue.", who: "",
  amount: null, wcmLimit: null, wcmDeadline: null, ...o,
});
const sender = { name: "Sam Sender", dept: "Example Library" };
const email = (g: Partial<EmailGrant> = {}, o: object = {}) =>
  grantEmail({ grants: [grant(g)], person: "Ann Q. Example", sender, ...o });

const SUMMARY = { subject: "narcolepsy", dueKind: "pre-proposal", dueStep: "Solution Summary", dueTime: "3:00 PM ET", dueRequired: true };

describe("dates", () => {
  it.each([
    [{}, "EX-H funding due Jan 19: Example Imaging Award", "Due: Tue, Jan 19, 2027. Check what is due"],
    [SUMMARY, "EX-H narcolepsy funding: solution summary due Jan 19", "Solution summary due: Tue, Jan 19, 2027, 3:00 PM ET. Required before the full"],
    [{ subject: "narcolepsy" }, "EX-H narcolepsy funding: due Jan 19", "Due: "],
    [{ subject: "narcolepsy", due: null }, "EX-H narcolepsy funding: Example Imaging Award", "Deadline: See the call"],
    [{ dueKind: "application" }, "EX-H funding, application due Jan 19: ", "Application due: Tue, Jan 19, 2027\n"],
    [{ dueKind: "letter of intent" }, "EX-H funding, letter of intent due Jan 19: ", "Letter of intent due: Tue, Jan 19, 2027. Due before the full"],
    [{ dueKind: "letter of intent", dueStep: "LOI" }, "EX-H funding, LOI due Jan 19: ", "LOI due: "],
    // Not deadlines, so never in the subject.
    [{ dueKind: "closing" }, "EX-H funding: ", "Listing closes: Tue, Jan 19, 2027. The deadline may be earlier."],
    [{ forecast: true }, "EX-H funding: ", "Expected: Tue, Jan 19, 2027. Not open yet."],
    [{ due: null, allYear: true }, "EX-H funding: ", "Deadline: Open all year"],
    // Ours comes first when it is sooner.
    [{ wcmDeadline: "2027-01-05" }, "EX-H funding, Weill Cornell deadline Jan 5: ", "Weill Cornell deadline: Tue, Jan 5, 2027"],
  ])("%j", (o, subject, line) => {
    expect(email(o).subject).toContain(subject);
    expect(`${grantText([grant(o)])}\n`).toContain(line);
  });
  it("shows an award size only when we know it", () => {
    expect(grantText([grant()])).not.toContain("Award size");
    expect(grantText([grant({ amount: 50_000 })])).toContain("Award size: Up to $50");
  });
});

describe("the message", () => {
  const work = [{ kind: "Leads grant", title: "Example cohort" }, { kind: "Paper", title: "A <b>paper</b>" }];

  it("opens with our reason, and lists the work behind it after the grant", () => {
    const w = email(SUMMARY, { why: "Trials of example imaging (last author).", work });
    expect(w.before).toBe(
      "Dear Dr. Example,\n\nThis EX-H narcolepsy call made me think of your work on trials of example imaging. " +
        "The first step is a solution summary, not a full application.",
    );
    expect(w.after).toBe(
      "Why I thought of you:\n• Your grant “Example cohort”\n• Your paper “A <b>paper</b>”\n\n" +
        "If it’s not a fit, just reply and tell me what would be.\n\nBest regards,\nSam Sender\nExample Library, Weill Cornell Medicine",
    );
  });
  it.each([
    ["Ewing sarcoma genomics", "on Ewing sarcoma genomics."],
    ["Alzheimer’s disease imaging", "on Alzheimer’s disease imaging."],
    ["HIV prevention trials", "on HIV prevention trials."],
  ])("keeps the capital of a name: %s", (why, end) => expect(email({}, { why }).before).toContain(end));
  it.each(["Runs an example cohort", "Trials show their interest", "Leads imaging work"])(
    "leaves out a reason written about the reader: %s",
    (why) => expect(email({}, { why, work }).before).toBe("Dear Dr. Example,\n\nThis EX-H call may fit your work."),
  );
  it("has no reasons section when no work backs it", () => expect(email({}, { why: "Trials" }).after).toMatch(/^If it’s/));
  it("gives a group no reason and no name", () => {
    const w = grantEmail({ grants: [grant()], person: null, why: "Trials of imaging", work, sender });
    expect(w.before).toBe("Dear colleague,\n\nThis EX-H call may fit your work.");
    expect(w.after).not.toContain("cohort");
  });
});

describe("the page Scholars sends", () => {
  const w = email(SUMMARY, { work: [{ kind: "Paper", title: "A <b>paper</b>" }] });
  const { html, text } = grantEmailParts({ ...w, before: "Hi <script>x</script>" }, [grant(SUMMARY)], sender.name);

  it("escapes everything, needs no image, and names where the button goes", () => {
    expect(html).not.toMatch(/<script|<b>paper|<img|cid:|<style/i);
    expect(html).toContain('<a href="https://www.example.org/call?a=1&amp;b=2" style="display:inline-block;padding:');
    expect(html).toContain("View the call on example.org");
    expect(html).toContain("<strong>Why I thought of you:</strong>");
  });
  it("starts with the topic and deadline, for the inbox's preview", () => {
    expect(html).toMatch(/<body[^>]*><div style="display:none;[^"]*">Narcolepsy\. Solution summary due: Tue, Jan 19, 2027, 3:00 PM ET\./);
  });
  it("says the same in plain text", () => {
    expect(text).toContain(emailBody({ before: "Hi <script>x</script>", after: w.after }, [grant(SUMMARY)]));
    expect(text).toMatch(/Replies go to Sam Sender\.$/);
  });
  it("has no button without a web address", () => {
    expect(grantEmailParts(w, [grant({ url: null })], "").html).not.toContain("View the call");
  });
});
