import { z } from "zod";
import { emailSchema, newPasswordSchema } from "../auth/schemas";
import { userRoles } from "../db/schema";

const role = z.enum(userRoles, { error: "Choose a valid role" });

export const inviteSchema = z.object({ email: emailSchema, role });
export const changeRoleSchema = z.object({ role });
export const acceptInviteSchema = z.object({ password: newPasswordSchema });

/** Ids from the URL. A malformed id is "not found", never a database error. */
export const idSchema = z.uuid();
