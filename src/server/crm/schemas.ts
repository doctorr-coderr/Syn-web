// Input rules for donors (Phase 3, Track A).
import { z } from "zod";

/** Tags are small lower-case labels: trimmed, no duplicates, at most 20 per donor. */
const tagsSchema = z
  .array(z.string().trim().toLowerCase().min(1, { error: "A tag cannot be empty" }).max(30, { error: "A tag can have at most 30 characters" }))
  .max(20, { error: "Use at most 20 tags" })
  .transform((list) => [...new Set(list)]);

/** An empty box means "no email". Emails are stored in lower case so matching never depends on letter case. */
const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, { error: "Email is too long" })
  .refine((v) => v === "" || z.email().safeParse(v).success, { error: "Enter a valid email address" })
  .nullable()
  .transform((v) => v || null);

const phoneSchema = z
  .string()
  .trim()
  .max(30, { error: "Phone number is too long" })
  .nullable()
  .transform((v) => (v ? v : null));

export const createDonorSchema = z.object({
  name: z.string({ error: "Enter a name" }).trim().min(1, { error: "Enter a name" }).max(120, { error: "Name is too long" }),
  email: emailSchema.default(null),
  phone: phoneSchema.default(null),
  tags: tagsSchema.default([]),
  consentEmail: z.boolean().default(false),
  consentSms: z.boolean().default(false),
});

// A change request: every field optional.
export const updateDonorSchema = z
  .object({
    name: z.string().trim().min(1, { error: "Enter a name" }).max(120, { error: "Name is too long" }),
    email: emailSchema,
    phone: phoneSchema,
    tags: tagsSchema,
    consentEmail: z.boolean(),
    consentSms: z.boolean(),
  })
  .partial();

export const listDonorsSchema = z.object({
  q: z.string().trim().max(100).optional(),
  tag: z.string().trim().toLowerCase().max(30).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type CreateDonorInput = z.input<typeof createDonorSchema>;
export type UpdateDonorInput = z.input<typeof updateDonorSchema>;
export type ListDonorsInput = z.input<typeof listDonorsSchema>;
