import { describe, it, expect, vi } from "vitest";
import jwt from "jsonwebtoken";
import { mockRes } from "./helpers.js";

vi.mock("../redis_connect.js", () => ({ default: {} }));
vi.mock("../model/user.js", () => ({ userModel: {} }));
vi.mock("../utils/util.js", () => ({
  deleteRefreshToken: vi.fn(),
  revokeAllTokensOfUser: vi.fn(),
}));

process.env.JWT_ACCESS_SECRET = "access-secret";
const { authMiddleware, verifyAdminAccess } = await import("../middleware/auth.js");

describe("authMiddleware", () => {
  it("returns NO_TOKEN without a bearer header", () => {
    const res = mockRes();
    const next = vi.fn();
    authMiddleware({ headers: {} }, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json.mock.calls[0][0].errors[0].code).toBe("NO_TOKEN");
    expect(next).not.toHaveBeenCalled();
  });

  it("returns INVALID_TOKEN for a bad token", () => {
    const res = mockRes();
    authMiddleware({ headers: { authorization: "Bearer nope" } }, res, vi.fn());
    expect(res.json.mock.calls[0][0].errors[0].code).toBe("INVALID_TOKEN");
  });

  it("sets req.user and calls next for a valid token", () => {
    const token = jwt.sign({ id: "u1", role: "user" }, "access-secret");
    const req = { headers: { authorization: `Bearer ${token}` } };
    const next = vi.fn();
    authMiddleware(req, mockRes(), next);
    expect(req.user).toMatchObject({ id: "u1", role: "user" });
    expect(next).toHaveBeenCalled();
  });
});

describe("verifyAdminAccess", () => {
  it("allows admins and blocks everyone else", () => {
    const next = vi.fn();
    verifyAdminAccess({ user: { role: "admin" } }, mockRes(), next);
    expect(next).toHaveBeenCalledTimes(1);

    const res = mockRes();
    verifyAdminAccess({ user: { role: "user" } }, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
