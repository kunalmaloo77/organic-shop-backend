import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";
import { mockRes } from "./helpers.js";

const sendMail = vi.fn();
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail }) },
}));
vi.mock("../redis_connect.js", () => ({
  default: { get: vi.fn(), set: vi.fn(), del: vi.fn(), getDel: vi.fn() },
}));
vi.mock("../model/user.js", () => ({
  userModel: { findOne: vi.fn(), findByIdAndUpdate: vi.fn() },
}));
vi.mock("../utils/util.js", () => ({
  deleteRefreshToken: vi.fn(),
  revokeAllTokensOfUser: vi.fn(async () => {}),
  generateRefreshToken: vi.fn(),
}));
vi.mock("../openid_config.js", () => ({ googleConfig: {}, oidc: {} }));

process.env.FRONTEND_ENDPOINT = "http://front";
const client = (await import("../redis_connect.js")).default;
const { userModel } = await import("../model/user.js");
const { revokeAllTokensOfUser } = await import("../utils/util.js");
const { forgotPassword, resetPassword } = await import("../controller/auth.js");

const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("forgotPassword", () => {
  it("stores a hashed token with a 10 minute ttl and emails the raw token", async () => {
    userModel.findOne.mockResolvedValue({ _id: "u1" });
    client.get.mockResolvedValue(null);
    const res = mockRes();
    await forgotPassword({ body: { email: "a@b.com" } }, res);

    const token = sendMail.mock.calls[0][0].html.match(/reset-password\/([a-f0-9]+)/)[1];
    expect(client.set).toHaveBeenCalledWith("password_reset:" + sha(token), "u1", { EX: 600 });
    expect(token).not.toBe(sha(token));
  });

  it("invalidates the user's previous unused token", async () => {
    userModel.findOne.mockResolvedValue({ _id: "u1" });
    client.get.mockResolvedValue("oldhash");
    await forgotPassword({ body: { email: "a@b.com" } }, mockRes());
    expect(client.del).toHaveBeenCalledWith("password_reset:oldhash");
  });

  it("returns 404 for an unknown email and sends nothing", async () => {
    userModel.findOne.mockResolvedValue(null);
    const res = mockRes();
    await forgotPassword({ body: { email: "x@y.com" } }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe("resetPassword", () => {
  it("updates the password, consumes the token and revokes sessions", async () => {
    client.getDel.mockResolvedValue("u1");
    const res = mockRes();
    await resetPassword({ params: { token: "abc" }, body: { newPassword: "NewPass#1" } }, res);
    expect(client.getDel).toHaveBeenCalledWith("password_reset:" + sha("abc"));
    expect(userModel.findByIdAndUpdate).toHaveBeenCalledWith("u1", { password: "NewPass#1" });
    expect(revokeAllTokensOfUser).toHaveBeenCalledWith("u1");
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("rejects an invalid, expired or already used token", async () => {
    client.getDel.mockResolvedValue(null);
    const res = mockRes();
    await resetPassword({ params: { token: "abc" }, body: { newPassword: "NewPass#1" } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].errors[0].code).toBe("INVALID_RESET_TOKEN");
    expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("requires a new password without burning the token", async () => {
    const res = mockRes();
    await resetPassword({ params: { token: "abc" }, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(client.getDel).not.toHaveBeenCalled();
  });
});
