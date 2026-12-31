/** `sendMail`: HTML without images stays off the raw path, which the app's role may not use. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("@aws-sdk/client-sesv2", () => ({
  SESv2Client: class {
    send = send;
  },
  SendEmailCommand: class {
    constructor(public input: object) {}
  },
}));
import { sendMail } from "@/lib/edit/mailer";

beforeEach(() => {
  send.mockReset().mockResolvedValue({ MessageId: "m1" });
  vi.stubEnv("SCHOLARS_MAIL_FROM", "no-reply@example.org");
});
const input = () => send.mock.calls[0][0].input;
const mail = { to: "a@example.org", subject: "Hi", text: "Hello" };

describe("sendMail", () => {
  it("sends HTML with a sender name and a reply address", async () => {
    await sendMail({ ...mail, html: "<p>Hello</p>", fromName: 'Ada "A"\r\nBcc: x@example.org', replyTo: "ada@example.org\r\nBcc: y@example.org" });
    expect(input()).toMatchObject({
      FromEmailAddress: '"Ada A Bcc: x@example.org" <no-reply@example.org>',
      ReplyToAddresses: ["ada@example.org Bcc: y@example.org"],
      Content: { Simple: { Body: { Text: { Data: "Hello" }, Html: { Data: "<p>Hello</p>" } } } },
    });
  });
  it("sends plain text as before, and images as raw", async () => {
    await sendMail(mail);
    expect(input()).toEqual({
      FromEmailAddress: "no-reply@example.org",
      Destination: { ToAddresses: ["a@example.org"] },
      Content: { Simple: { Subject: { Data: "Hi", Charset: "UTF-8" }, Body: { Text: { Data: "Hello", Charset: "UTF-8" } } } },
    });
    send.mockClear();
    await sendMail({ ...mail, html: "<img>", inlineImages: [{ cid: "c", filename: "f.png", content: Buffer.from("x") }] });
    expect(input().Content.Raw).toBeTruthy();
  });
});
