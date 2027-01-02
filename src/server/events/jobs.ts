// Job handlers owned by events (Phase 8 Track B). The worker spreads this object into its handler table.
import type { JobHandler } from "../jobs/types";

export const eventJobHandlers: Record<string, JobHandler> = {};
