// Rules for a custom domain name. Pure: no database, no network.
import { InvalidError } from "../http/errors";

/** The host part of Syn's own address (APP_URL), lower-case, without the port. */
export function appHost(appUrl = process.env.APP_URL ?? "http://localhost:3000"): string {
  try { return new URL(appUrl).hostname.toLowerCase(); } catch { return "localhost"; }
}

/**
 * Turn what an admin typed into a clean host name, or throw InvalidError({hostname}).
 * Accepts "Give.Example.org" and "give.example.org." ; refuses a scheme, path, port, IP address, single label,
 * localhost, ".local"/".internal" names, Syn's own host and anything under it.
 */
export function normaliseHostname(raw: unknown, ownHost = appHost()): string {
  const fail = (msg: string): never => { throw new InvalidError("Check the domain name", { hostname: msg }); };
  if (typeof raw !== "string") return fail("Enter a domain name, like give.example.org");
  let h = raw.trim().toLowerCase();
  if (h.endsWith(".")) h = h.slice(0, -1);
  if (!h) return fail("Enter a domain name, like give.example.org");
  if (h.length > 253) return fail("That name is too long");
  if (/[/:?#@\s]/.test(h)) return fail("Enter only the name, like give.example.org (no https://, path or port)");
  if (/^\d+(\.\d+){3}$/.test(h) || h.includes("[")) return fail("Use a domain name, not an IP address");
  const labels = h.split(".");
  if (labels.length < 2) return fail("A domain needs at least two parts, like give.example.org");
  for (const l of labels) {
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) return fail("Use letters, digits and hyphens only");
  }
  if (!/^[a-z]{2,63}$/.test(labels[labels.length - 1])) return fail("The last part must be letters, like .org");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".test") || h.endsWith(".invalid")) {
    return fail("That name cannot be used");
  }
  if (ownHost && (h === ownHost || h.endsWith(`.${ownHost}`))) return fail("That is Syn's own address");
  return h;
}

/** Where the admin must publish the proof. */
export const verificationRecordName = (hostname: string) => `_syn-verify.${hostname}`;
