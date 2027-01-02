// SMS sits behind a tiny interface like email does. In this project no SMS provider is set up, so the only
// adapter is a SIMULATED one: it prints the message and reports "simulated". Nothing leaves the machine.
// A real provider (Twilio, Africa's Talking ...) would implement SmsSender and be chosen in defaultSender().
export type SmsMessage = { to: string; text: string };
export type SmsResult = { status: "sent" | "simulated"; providerRef?: string };

export interface SmsSender {
  send(message: SmsMessage): Promise<SmsResult>;
}

export class SimulatedSmsSender implements SmsSender {
  async send(message: SmsMessage): Promise<SmsResult> {
    console.log(`\n--- SMS (simulated) to ${message.to} ---\n${message.text}\n---\n`);
    return { status: "simulated" };
  }
}

let sender: SmsSender | null = null;

export function setSmsSender(next: SmsSender | null): void {
  sender = next;
}

export function sendSms(message: SmsMessage): Promise<SmsResult> {
  sender ??= new SimulatedSmsSender();
  return sender.send(message);
}
