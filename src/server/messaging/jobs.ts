// Job handlers owned by messaging (Phase 8 Track A). The worker spreads this object into its handler table.
import type { JobHandler } from "../jobs/types";

export const messagingJobHandlers: Record<string, JobHandler> = {};
