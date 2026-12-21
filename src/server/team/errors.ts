export type TeamErrorCode = "invalid" | "unauthorized" | "forbidden" | "not_found" | "conflict";

/** Same codes as the API error contract. Swap for the shared AppError once both tracks agree on one. */
export class TeamError extends Error {
  constructor(
    public code: TeamErrorCode,
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "TeamError";
  }
}

export function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
}
