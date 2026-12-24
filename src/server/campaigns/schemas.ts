// Input rules for campaigns. Money is always integer cents, never a float (SDS D-06).
import { z } from "zod";

const MAX_CENTS = 2_000_000_000; // fits a Postgres integer (about $20 million)

export const slugSchema = z
  .string()
  .min(3, { error: "Use at least 3 characters" })
  .max(60, { error: "Use at most 60 characters" })
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: "Use lower-case letters, digits and single dashes" });

const amountsSchema = z
  .array(z.number().int({ error: "Amounts must be whole cents" }).min(100, { error: "Each amount must be at least $1" }).max(MAX_CENTS))
  .max(8, { error: "Use at most 8 suggested amounts" })
  // Sorted and without duplicates, so the donation page always lists them in order.
  .transform((list) => [...new Set(list)].sort((a, b) => a - b));

export const createCampaignSchema = z.object({
  title: z.string({ error: "Enter a title" }).trim().min(1, { error: "Enter a title" }).max(120, { error: "Title is too long" }),
  story: z.string().max(10_000, { error: "Story is too long" }).default(""),
  goalCents: z.number().int({ error: "Goal must be whole cents" }).min(0).max(MAX_CENTS).default(0),
  suggestedAmountsCents: amountsSchema.default([]),
  allowCoverFees: z.boolean().default(true),
});

// A change request: every field optional. "slug" may be edited only until the first publish.
export const updateCampaignSchema = z
  .object({
    title: z.string().trim().min(1, { error: "Enter a title" }).max(120, { error: "Title is too long" }),
    story: z.string().max(10_000, { error: "Story is too long" }),
    goalCents: z.number().int({ error: "Goal must be whole cents" }).min(0).max(MAX_CENTS),
    suggestedAmountsCents: amountsSchema,
    allowCoverFees: z.boolean(),
    slug: slugSchema,
  })
  .partial();

export type CreateCampaignInput = z.input<typeof createCampaignSchema>;
export type UpdateCampaignInput = z.input<typeof updateCampaignSchema>;
