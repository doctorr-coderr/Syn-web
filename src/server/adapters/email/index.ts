// Email sits behind a tiny interface (SDS 2.2) so tests can capture messages and a real
// provider (the Mailtrap sandbox) can replace the console version without touching callers.
import nodemailer, { type Transporter } from "nodemailer";

export type EmailAttachment = { filename: string; content: Buffer; contentType: string };
export type EmailMessage = {
  to: string; subject: string; text: string; attachments?: EmailAttachment[];
  /** Extra mail headers, for example List-Unsubscribe on marketing email. */
  headers?: Record<string, string>;
};

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/** Development default: prints the email to the terminal where `npm run dev` is running. */
export class ConsoleEmailSender implements EmailSender {
  async send(message: EmailMessage): Promise<void> {
    const files = (message.attachments ?? []).map((a) => `${a.filename} (${a.content.length} bytes)`);
    const headers = Object.entries(message.headers ?? {}).map(([k, v]) => `${k}: ${v}\n`).join("");
    console.log(
      `\n--- email to ${message.to} ---\nSubject: ${message.subject}\n${headers}\n${message.text}\n` +
        (files.length ? `\nAttachments: ${files.join(", ")}\n` : "") +
        "---\n",
    );
  }
}

/** Sends through a real SMTP server (a Mailtrap sandbox inbox is fine). Used only when SMTP_URL is set. */
export class SmtpEmailSender implements EmailSender {
  private transport: Transporter;
  constructor(smtpUrl: string, private from: string) {
    this.transport = nodemailer.createTransport(smtpUrl);
  }
  async send(message: EmailMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      headers: message.headers,
      attachments: message.attachments?.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
    });
  }
}

function defaultSender(): EmailSender {
  const url = process.env.SMTP_URL?.trim();
  return url ? new SmtpEmailSender(url, process.env.EMAIL_FROM?.trim() || "Syn <no-reply@syn.local>") : new ConsoleEmailSender();
}

let sender: EmailSender | null = null;

export function setEmailSender(next: EmailSender | null): void {
  sender = next;
}

export function sendEmail(message: EmailMessage): Promise<void> {
  sender ??= defaultSender();
  return sender.send(message);
}
