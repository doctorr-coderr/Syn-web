// Email sits behind a tiny interface (SDS 2.2) so tests can capture messages and a real
// provider (the Mailtrap sandbox) can replace the console version later without touching callers.

export type EmailMessage = { to: string; subject: string; text: string };

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/** Development default: prints the email to the terminal where `npm run dev` is running. */
export class ConsoleEmailSender implements EmailSender {
  async send(message: EmailMessage): Promise<void> {
    console.log(`\n--- email to ${message.to} ---\nSubject: ${message.subject}\n\n${message.text}\n---\n`);
  }
}

let sender: EmailSender = new ConsoleEmailSender();

export function setEmailSender(next: EmailSender): void {
  sender = next;
}

export function sendEmail(message: EmailMessage): Promise<void> {
  return sender.send(message);
}
