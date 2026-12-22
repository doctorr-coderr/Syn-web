// Input rules for the sign-up, sign-in and reset requests. Anything from outside the app
// is parsed with these before use (implementation conventions: "parse with Zod").
import { z } from "zod";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "./password";

/** Emails are compared in lower case everywhere, and are unique across the whole system. */
export const emailSchema = z
  .string({ error: "Enter your email address" })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: "Enter a valid email address" }))
  .pipe(z.string().max(254, { error: "Email is too long" }));

export const newPasswordSchema = z
  .string({ error: "Enter a password" })
  .min(MIN_PASSWORD_LENGTH, { error: `Use at least ${MIN_PASSWORD_LENGTH} characters` })
  .max(MAX_PASSWORD_LENGTH, { error: `Use at most ${MAX_PASSWORD_LENGTH} characters` });

export const signUpSchema = z.object({
  organisationName: z
    .string({ error: "Enter your organisation's name" })
    .trim()
    .min(2, { error: "Enter your organisation's name" })
    .max(120, { error: "Name is too long" }),
  email: emailSchema,
  password: newPasswordSchema,
});

export const signInSchema = z.object({
  email: emailSchema,
  // No length rule here: a wrong password should look the same whatever its length.
  password: z.string({ error: "Enter your password" }).min(1, { error: "Enter your password" }).max(MAX_PASSWORD_LENGTH),
});

export const forgotPasswordSchema = z.object({ email: emailSchema });

export const resetPasswordSchema = z.object({
  token: z.string({ error: "This link is not valid" }).min(1, { error: "This link is not valid" }).max(200),
  password: newPasswordSchema,
});

export type SignUpInput = z.infer<typeof signUpSchema>;
export type SignInInput = z.infer<typeof signInSchema>;
