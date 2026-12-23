export const ROLES = ["admin", "finance", "fundraiser", "viewer"] as const;
export type RoleName = (typeof ROLES)[number];

export const ROLE_LABELS: Record<RoleName, { name: string; hint: string }> = {
  admin: { name: "Admin", hint: "everything, including team and settings" },
  finance: { name: "Finance", hint: "gifts, refunds, exports, reports" },
  fundraiser: { name: "Fundraiser", hint: "donors, campaigns, offline gifts" },
  viewer: { name: "Viewer", hint: "read only" },
};
