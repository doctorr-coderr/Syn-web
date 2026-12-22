// Sign-up: creates an organisation and its first administrator in one transaction (FR-005).
import { randomBytes } from "node:crypto";
import type { z } from "zod";
import { db } from "../db/client";
import { organizations, users } from "../db/schema";
import { ConflictError } from "../http/errors";
import { hashPassword } from "./password";
import { signUpSchema } from "./schemas";

/** "Hope Water Initiative" -> "hope-water-initiative". Never empty. */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "organisation";
}

/** True for a PostgreSQL "unique constraint" error, however the driver wraps it. */
export function isUniqueViolation(e: unknown): boolean {
  const code = (x: unknown) => (typeof x === "object" && x !== null ? (x as { code?: unknown }).code : undefined);
  return code(e) === "23505" || code((e as { cause?: unknown } | null)?.cause) === "23505";
}

export async function signUp(input: z.input<typeof signUpSchema>) {
  const data = signUpSchema.parse(input);
  const passwordHash = await hashPassword(data.password); // slow on purpose, so do it before the transaction

  try {
    return await db.transaction(async (tx) => {
      const base = slugify(data.organisationName);
      let organization: typeof organizations.$inferSelect | undefined;
      for (let attempt = 0; attempt < 5 && !organization; attempt++) {
        const slug = attempt === 0 ? base : `${base}-${randomBytes(2).toString("hex")}`;
        [organization] = await tx
          .insert(organizations)
          .values({ name: data.organisationName, slug })
          .onConflictDoNothing({ target: organizations.slug })
          .returning();
      }
      if (!organization) throw new ConflictError("Could not create a unique address for this organisation. Try again.");

      const [user] = await tx
        .insert(users)
        .values({
          organizationId: organization.id,
          email: data.email,
          passwordHash,
          role: "admin",
          status: "active",
        })
        .returning();

      return {
        organization: { id: organization.id, name: organization.name, slug: organization.slug },
        user: {
          id: user.id,
          organizationId: user.organizationId,
          email: user.email,
          role: user.role,
          status: user.status,
        },
      };
    });
  } catch (e) {
    // Emails are unique across the whole system. The transaction is rolled back, so no half-made organisation stays.
    if (isUniqueViolation(e)) {
      throw new ConflictError("An account with this email already exists", {
        email: "An account with this email already exists",
      });
    }
    throw e;
  }
}
