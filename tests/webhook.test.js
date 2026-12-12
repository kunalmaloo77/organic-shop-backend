import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";
import { mockRes } from "./helpers.js";

vi.mock("../api/app.js", () => ({ instance: {} }));
vi.mock("../model/order.js", () => ({
  OrderModel: { findOneAndUpdate: vi.fn(), updateOne: vi.fn() },
}));
vi.mock("../model/product.js", () => ({
  productModel: { findOneAndUpdate: vi.fn(), updateOne: vi.fn() },
}));

process.env.RAZOR_PAY_WEBHOOK_SECRET = "whsec";
const { OrderModel } = await import("../model/order.js");
const { productModel } = await import("../model/product.js");
const { razorpayWebhook } = await import("../controller/order.js");

const items = [{ productId: "p1", quantity: 1 }];
const send = async (event, { sign = true } = {}) => {
  const body = JSON.stringify(event);
  const signature = crypto.createHmac("sha256", "whsec").update(body).digest("hex");
  const res = mockRes();
  await razorpayWebhook(
    {
      body: Buffer.from(body),
      headers: sign ? { "x-razorpay-signature": signature } : {},
    },
    res,
  );
  return res;
};
const paymentEvent = (event, status) => ({
  event,
  payload: { payment: { entity: { id: "pay_1", order_id: "order_1", status } } },
});

beforeEach(() => vi.resetAllMocks());

describe("razorpayWebhook", () => {
  it("rejects a missing or bad signature", async () => {
    const res = await send(paymentEvent("payment.captured", "captured"), { sign: false });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(OrderModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("marks the order PAYMENT_SUCCESS on payment.captured", async () => {
    OrderModel.findOneAndUpdate.mockResolvedValue({ status: "CREATED", items });
    const res = await send(paymentEvent("payment.captured", "captured"));
    expect(OrderModel.findOneAndUpdate.mock.calls[0][1]).toEqual({
      razorpayPaymentId: "pay_1",
      status: "PAYMENT_SUCCESS",
    });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("flags REFUND_PENDING when a late capture cannot re-reserve stock", async () => {
    OrderModel.findOneAndUpdate.mockResolvedValue({ _id: "o1", status: "PAYMENT_FAILED", items });
    productModel.findOneAndUpdate.mockResolvedValue(null);
    await send(paymentEvent("payment.captured", "captured"));
    expect(OrderModel.updateOne).toHaveBeenCalledWith({ _id: "o1" }, { status: "REFUND_PENDING" });
  });

  it("restores stock once on payment.failed", async () => {
    OrderModel.findOneAndUpdate.mockResolvedValue({ status: "CREATED", items });
    await send(paymentEvent("payment.failed", "failed"));
    expect(productModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it("sets REFUNDED on refund.processed", async () => {
    await send({
      event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_1", payment_id: "pay_1" } } },
    });
    expect(OrderModel.updateOne).toHaveBeenCalledWith(
      { razorpayPaymentId: "pay_1", status: "REFUND_PENDING" },
      { status: "REFUNDED", razorpayRefundId: "rfnd_1" },
    );
  });

  it("sets REFUND_PENDING on refund.failed", async () => {
    await send({
      event: "refund.failed",
      payload: { refund: { entity: { id: "rfnd_1", payment_id: "pay_1" } } },
    });
    expect(OrderModel.updateOne.mock.calls[0][1].status).toBe("REFUND_PENDING");
  });
});
