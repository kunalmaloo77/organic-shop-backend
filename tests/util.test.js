import { describe, it, expect, vi, beforeEach } from "vitest";
import bcrypt from "bcrypt";

vi.mock("../redis_connect.js", () => ({
  default: {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    sAdd: vi.fn(),
    sRem: vi.fn(),
    expire: vi.fn(),
    sMembers: vi.fn(),
    multi: vi.fn(),
  },
}));

const client = (await import("../redis_connect.js")).default;
const { hashedPassword, storeRefreshToken, deleteRefreshToken, revokeAllTokensOfUser } =
  await import("../utils/util.js");
const { successResponse, errorResponse } = await import("../utils/response.js");

beforeEach(() => vi.clearAllMocks());

describe("password hashing", () => {
  it("produces a hash that bcrypt can verify", async () => {
    const hash = await hashedPassword("secret");
    expect(hash).not.toBe("secret");
    expect(await bcrypt.compare("secret", hash)).toBe(true);
  });
});

describe("refresh token store", () => {
  it("stores the token with a 7 day ttl and tracks it per user", async () => {
    await storeRefreshToken("u1", "t1");
    expect(client.set).toHaveBeenCalledWith("refresh_token:t1", "u1", { EX: 604800 });
    expect(client.sAdd).toHaveBeenCalledWith("user:u1:refresh_tokens", "t1");
  });

  it("deletes a known token and removes it from the user's set", async () => {
    client.get.mockResolvedValue("u1");
    await deleteRefreshToken("t1");
    expect(client.del).toHaveBeenCalledWith("refresh_token:t1");
    expect(client.sRem).toHaveBeenCalledWith("user:u1:refresh_tokens", "t1");
  });

  it("revokes every token of a user", async () => {
    const pipeline = { del: vi.fn(), sRem: vi.fn(), exec: vi.fn() };
    client.sMembers.mockResolvedValue(["a", "b"]);
    client.multi.mockReturnValue(pipeline);
    await revokeAllTokensOfUser("u1");
    expect(pipeline.del).toHaveBeenCalledWith("refresh_token:a");
    expect(pipeline.del).toHaveBeenCalledWith("refresh_token:b");
    expect(pipeline.exec).toHaveBeenCalled();
  });
});

describe("response helpers", () => {
  it("builds success and error envelopes", () => {
    expect(successResponse("ok", { a: 1 })).toMatchObject({ success: true, data: { a: 1 }, errors: null });
    expect(errorResponse("bad", [{ code: "X" }])).toMatchObject({ success: false, errors: [{ code: "X" }] });
  });
});
