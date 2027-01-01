/**
 * SESv2 mailer for the self-edit "Request a change" server send (#160 Phase 2,
 * `docs/self-edit-request-change-server-mailer-plan.md`).
 *
 * Dormant until the flag is on AND a verified sender identity is configured —
 * exactly as the CloudFront invalidation in `lib/edit/revalidation.ts` is dormant
 * without its distribution id. While dormant the endpoint returns `500` and the
 * dialog falls back to the Phase-1 client `mailto:` (#494), so nothing changes
 * for users until ops verify the identity, exit the SES sandbox, and flip the
 * flag on.
 *
 * Header-injection guard (SPEC § 6): CR/LF is stripped from the subject and every
 * recipient before the command is built. The body is the only multi-line field
 * and is SESv2 `Simple` text content, which cannot inject headers.
 */
import { randomUUID } from "node:crypto";

import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";

/** Strip CR/LF so a value can't break out of its header (RFC 5322 guard). */
function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

/**
 * The server send is live only when it is both **enabled** (`SELF_EDIT_REQUEST_
 * CHANGE_SEND=on`) and **configured** (a verified `SCHOLARS_MAIL_FROM` identity).
 * Off ⇒ the endpoint `500`s `send_disabled` and the client uses the `mailto:`.
 */
export function isMailerConfigured(): boolean {
  return (
    process.env.SELF_EDIT_REQUEST_CHANGE_SEND === "on" &&
    typeof process.env.SCHOLARS_MAIL_FROM === "string" &&
    process.env.SCHOLARS_MAIL_FROM.length > 0
  );
}

let _client: SESv2Client | null = null;
function client(): SESv2Client {
  // Region + credentials resolve from the default chain (AWS_REGION / the ECS
  // task role), mirroring `new CloudFrontClient({})` in lib/edit/revalidation.ts.
  _client ??= new SESv2Client({});
  return _client;
}

/** An image the HTML part shows by `cid:` reference (a logo). */
export type InlineImage = { cid: string; filename: string; content: Buffer };

export type OutboundMail = {
  to: string;
  cc?: string;
  subject: string;
  /** Plain-text body — the message content, not a header. Always sent. */
  text: string;
  /** HTML alternative. With `inlineImages` too, the message goes out as raw MIME (below). */
  html?: string;
  /** PNGs the HTML references as `cid:<cid>`. Used only with `html`. */
  inlineImages?: InlineImage[];
  /** Display name beside the From address (`Scholars <no-reply@…>`). Used only with `html`. */
  fromName?: string;
  /** Where replies go. Not used with `inlineImages`. */
  replyTo?: string;
};

const CRLF = "\r\n";

/** Base64, wrapped at 76 columns (RFC 2045). */
function b64(data: Buffer | string): string {
  return (Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8")).toString("base64").replace(/(.{76})/g, `$1${CRLF}`);
}

/** An RFC 2047 encoded-word when the value is not plain ASCII.
 *  ponytail: one encoded-word, so a non-ASCII value must stay under ~45 bytes;
 *  split into several words if a long non-ASCII subject is ever needed. */
function headerText(value: string): string {
  const v = sanitizeHeader(value);
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`;
}

/**
 * The raw MIME message for a mail with an HTML part: multipart/alternative of
 * the plain text and a multipart/related holding the HTML plus its inline
 * images. SES `Simple` content cannot carry `cid:` images, hence raw.
 * Every header value is CR/LF-stripped.
 */
export function buildRawMessage(mail: OutboundMail, from: string, boundary: string = randomUUID()): Buffer {
  const alt = `alt-${boundary}`;
  const rel = `rel-${boundary}`;
  const fromAddr = sanitizeHeader(from);
  const fromName = mail.fromName ? sanitizeHeader(mail.fromName).replace(/["\\]/g, "") : "";
  const part = (type: string, body: string, extra: string[] = []) =>
    [`Content-Type: ${type}`, "Content-Transfer-Encoding: base64", ...extra, "", body].join(CRLF);
  const images = (mail.inlineImages ?? []).map((i) => {
    const name = sanitizeHeader(i.filename).replace(/["\\]/g, "");
    return part(`image/png; name="${name}"`, b64(i.content), [
      `Content-ID: <${sanitizeHeader(i.cid)}>`,
      `Content-Disposition: inline; filename="${name}"`,
    ]);
  });
  const lines = [
    `From: ${fromName ? `"${headerText(fromName)}" <${fromAddr}>` : fromAddr}`,
    `To: ${sanitizeHeader(mail.to)}`,
    ...(mail.cc ? [`Cc: ${sanitizeHeader(mail.cc)}`] : []),
    `Subject: ${headerText(mail.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    "",
    `--${alt}`,
    part("text/plain; charset=utf-8", b64(mail.text)),
    `--${alt}`,
    `Content-Type: multipart/related; boundary="${rel}"`,
    "",
    `--${rel}`,
    part("text/html; charset=utf-8", b64(mail.html ?? "")),
    ...images.flatMap((i) => [`--${rel}`, i]),
    `--${rel}--`,
    `--${alt}--`,
    "",
  ];
  return Buffer.from(lines.join(CRLF), "utf8");
}

/**
 * Send one email via SESv2: plain text, plus `html` when set. With inline images it
 * goes as raw MIME, which needs `ses:SendRawEmail`: the ETL role has it, the app's doesn't. Throws on a send failure; the caller maps
 * that to the HTTP status (the endpoint returns `500 send_failed`). The subject
 * and recipients are CR/LF-stripped before the command is built.
 */
export async function sendMail(mail: OutboundMail): Promise<{ messageId: string }> {
  const from = process.env.SCHOLARS_MAIL_FROM;
  if (!from) throw new Error("SCHOLARS_MAIL_FROM is not set");

  const fromName = mail.html && mail.fromName ? sanitizeHeader(mail.fromName).replace(/["\\]/g, "") : "";
  const ccAddresses = mail.cc ? [sanitizeHeader(mail.cc)] : undefined;
  const out = await client().send(
    new SendEmailCommand({
      FromEmailAddress: fromName ? `"${headerText(fromName)}" <${sanitizeHeader(from)}>` : sanitizeHeader(from),
      ...(mail.replyTo ? { ReplyToAddresses: [sanitizeHeader(mail.replyTo)] } : {}),
      Destination: {
        ToAddresses: [sanitizeHeader(mail.to)],
        ...(ccAddresses ? { CcAddresses: ccAddresses } : {}),
      },
      Content: mail.html && mail.inlineImages?.length
        ? { Raw: { Data: buildRawMessage(mail, from) } }
        : {
            Simple: {
              Subject: { Data: sanitizeHeader(mail.subject), Charset: "UTF-8" },
              Body: {
                Text: { Data: mail.text, Charset: "UTF-8" },
                ...(mail.html ? { Html: { Data: mail.html, Charset: "UTF-8" } } : {}),
              },
            },
          },
    }),
  );
  return { messageId: out.MessageId ?? "" };
}
