import { describe, expect, it } from "vitest";
import { ACTIONS, PermissionError, assertCan, can } from "../../src/server/permissions";

describe("can(role, action)", () => {
  it("admin may do everything", () => {
    for (const a of ACTIONS) expect(can("admin", a)).toBe(true);
  });

  const table: [string, string, boolean][] = [
    ["finance", "gift.refund", true],
    ["finance", "donor.export", true],
    ["finance", "donor.edit", false],
    ["finance", "team.invite", false],
    ["fundraiser", "donor.edit", true],
    ["fundraiser", "campaign.edit", true],
    ["fundraiser", "gift.refund", false],
    ["fundraiser", "donor.export", false],
    ["viewer", "donor.view", true],
    ["viewer", "donor.edit", false],
    ["viewer", "gift.record_offline", false],
    ["viewer", "team.view", false],
  ];
  it.each(table)("%s / %s -> %s", (role, action, expected) => {
    expect(can(role, action as never)).toBe(expected);
  });

  it("only admin may manage team, settings and billing", () => {
    for (const role of ["finance", "fundraiser", "viewer"]) {
      for (const a of ["team.view", "team.invite", "team.change_role", "team.deactivate", "settings.edit", "billing.manage"] as const) {
        expect(can(role, a)).toBe(false);
      }
    }
  });

  it("denies an unknown role", () => {
    expect(can("superuser", "donor.view")).toBe(false);
    expect(can("", "donor.view")).toBe(false);
  });
});

describe("assertCan", () => {
  it("401 when nobody is signed in", () => {
    expect(() => assertCan(null, "donor.view")).toThrowError(PermissionError);
    try { assertCan(undefined, "donor.view"); } catch (e) { expect((e as PermissionError).code).toBe("unauthorized"); }
  });
  it("treats a deactivated user as signed out", () => {
    try { assertCan({ role: "admin", status: "deactivated" }, "donor.view"); expect.unreachable(); }
    catch (e) { expect((e as PermissionError).code).toBe("unauthorized"); }
  });
  it("403 when the role lacks the permission", () => {
    try { assertCan({ role: "viewer", status: "active" }, "donor.edit"); expect.unreachable(); }
    catch (e) { expect((e as PermissionError).code).toBe("forbidden"); }
  });
  it("passes when allowed", () => {
    expect(() => assertCan({ role: "fundraiser", status: "active" }, "donor.edit")).not.toThrow();
  });
});
