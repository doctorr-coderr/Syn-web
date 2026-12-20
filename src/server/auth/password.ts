// Password hashing with Argon2id (SDS section 8). Plain passwords are never stored or logged.
import { hash, verify } from "@node-rs/argon2";
import { InvalidError } from "../http/errors";

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128; // stops someone sending a huge string to burn CPU

// Argon2id settings from the OWASP guidance (19 MiB memory, 2 passes, 1 lane).
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

/** Returns a self-describing hash string ("$argon2id$..."). Throws InvalidError if too short or too long. */
export async function hashPassword(plain: string): Promise<string> {
  if (plain.length < MIN_PASSWORD_LENGTH) {
    throw new InvalidError("Password is too short", {
      password: `Use at least ${MIN_PASSWORD_LENGTH} characters`,
    });
  }
  if (plain.length > MAX_PASSWORD_LENGTH) {
    throw new InvalidError("Password is too long", {
      password: `Use at most ${MAX_PASSWORD_LENGTH} characters`,
    });
  }
  return hash(plain, OPTIONS);
}

/** True only when the password matches. A malformed stored hash counts as "no match", never as an error. */
export async function verifyPassword(plain: string, passwordHash: string): Promise<boolean> {
  if (plain.length > MAX_PASSWORD_LENGTH) return false;
  try {
    return await verify(passwordHash, plain);
  } catch {
    return false;
  }
}
