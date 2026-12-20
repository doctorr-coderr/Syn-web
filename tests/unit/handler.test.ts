import { describe, expect, it, vi } from "vitest";
import {
  ConflictError,
  ForbiddenError,
  InvalidError,
  NotFoundError,
  UnauthorizedError,
} from "../../src/server/http/errors";
import { withErrorHandling } from "../../src/server/http/handler";

const req = new Request("http://localhost/api/v1/test");

async function run(thrower: () => never | Response) {
  const res = await withErrorHandling(async () => thrower())(req, undefined);
  return { status: res.status, body: await res.json() };
}

describe("withErrorHandling", () => {
  it("passes a normal response through", async () => {
    const res = await withErrorHandling(async () => Response.json({ ok: true }))(req, undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it.each([
    [() => new InvalidError("Bad", { email: "Required" }), 400, "invalid", { email: "Required" }],
    [() => new UnauthorizedError(), 401, "unauthorized", {}],
    [() => new ForbiddenError(), 403, "forbidden", {}],
    [() => new NotFoundError(), 404, "not_found", {}],
    [() => new ConflictError(), 409, "conflict", {}],
  ])("maps typed errors to the standard shape (%#)", async (make, status, code, fields) => {
    const { status: s, body } = await run(() => {
      throw make();
    });
    expect(s).toBe(status);
    expect(body).toEqual({ error: { code, message: expect.any(String), fields } });
  });

  it("turns a Zod-shaped error into an invalid response with fields", async () => {
    const { status, body } = await run(() => {
      throw Object.assign(new Error("zod"), {
        name: "ZodError",
        issues: [
          { path: ["email"], message: "Invalid email" },
          { path: ["amount", "cents"], message: "Too small" },
        ],
      });
    });
    expect(status).toBe(400);
    expect(body.error.code).toBe("invalid");
    expect(body.error.fields).toEqual({ email: "Invalid email", "amount.cents": "Too small" });
  });

  it("hides unknown errors behind a 500 and does not leak the message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { status, body } = await run(() => {
      throw new Error("secret database detail");
    });
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(body.error.code).toBe("internal");
    spy.mockRestore();
  });
});
