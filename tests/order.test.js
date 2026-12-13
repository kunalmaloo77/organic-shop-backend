import { describe, it, expect, vi, beforeEach } from "vitest";
import { mockRes } from "./helpers.js";

vi.mock("../api/app.js", () => ({
  instance: {
    orders: { create: vi.fn() },
    payments: { refund: vi.fn() },
  },
}));
vi.mock("../model/order.js", () => ({
  OrderModel: {
    create: vi.fn(),
    findOneAndUpdate: vi.fn(),
    exists: vi.fn(),
    updateOne: vi.fn(),
  },
}));
vi.mock("../model/product.js", () => ({
  productModel: {
    findOneAndUpdate: vi.fn(),
    findById: vi.fn(),
    updateOne: vi.fn(),
  },
}));

const { instance } = await import("../api/app.js");
const { OrderModel } = await import("../model/order.js");
const { productModel } = await import("../model/product.js");
const { createOrder, cancelOrder } = await import("../controller/order.js");

const items = [{ productId: "p1", quantity: 2 }];
const product = { _id: "p1", name: "Honey", price: 100, effective_price: 100 };

beforeEach(() => vi.resetAllMocks());

describe("createOrder", () => {
  it("reserves stock and stores the amount in paise", async () => {
    productModel.findOneAndUpdate.mockResolvedValue(product);
    OrderModel.create.mockImplementation(async (o) => o);
    const res = mockRes();
    await createOrder(
      { user: { id: "u1" }, body: { items, paymentMethod: "cash", currency: "INR" } },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(201);
    const created = OrderModel.create.mock.calls[0][0];
    expect(created.amount).toBe(20000);
    expect(created.status).toBe("PAYMENT_PENDING");
    expect(instance.orders.create).not.toHaveBeenCalled();
  });

  it("charges the sale price even if effective_price is stale", async () => {
    productModel.findOneAndUpdate.mockResolvedValue({
      ...product,
      price: 179,
      sale: true,
      sale_price: 159,
      effective_price: 179,
    });
    OrderModel.create.mockImplementation(async (o) => o);
    await createOrder(
      { user: { id: "u1" }, body: { items, paymentMethod: "cash" } },
      mockRes(),
    );
    const created = OrderModel.create.mock.calls[0][0];
    expect(created.amount).toBe(31800);
    expect(created.items[0].price).toBe(159);
  });

  it("creates a Razorpay order for online payments", async () => {
    productModel.findOneAndUpdate.mockResolvedValue(product);
    instance.orders.create.mockResolvedValue({ id: "order_1" });
    OrderModel.create.mockImplementation(async (o) => o);
    const res = mockRes();
    await createOrder(
      { user: { id: "u1" }, body: { items, paymentMethod: "online", currency: "INR" } },
      res,
    );
    expect(instance.orders.create).toHaveBeenCalledWith({ amount: 20000, currency: "INR" });
    expect(OrderModel.create.mock.calls[0][0]).toMatchObject({
      razorpayOrderId: "order_1",
      status: "CREATED",
    });
  });

  it("returns 409 and restores earlier reservations when out of stock", async () => {
    productModel.findOneAndUpdate
      .mockResolvedValueOnce(product)
      .mockResolvedValueOnce(null);
    productModel.findById.mockResolvedValue({ _id: "p2", name: "Ghee", status: "active", stock: 0 });
    const res = mockRes();
    await createOrder(
      {
        user: { id: "u1" },
        body: {
          items: [items[0], { productId: "p2", quantity: 1 }],
          paymentMethod: "cash",
        },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(productModel.updateOne).toHaveBeenCalledWith(
      { _id: "p1" },
      { $inc: { stock: 2 } },
    );
    expect(OrderModel.create).not.toHaveBeenCalled();
  });

  it("rejects an invalid quantity", async () => {
    const res = mockRes();
    await createOrder(
      { user: { id: "u1" }, body: { items: [{ productId: "p1", quantity: 0 }], paymentMethod: "cash" } },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("returns 404 for an unknown product", async () => {
    productModel.findOneAndUpdate.mockResolvedValue(null);
    productModel.findById.mockResolvedValue(null);
    const res = mockRes();
    await createOrder({ user: { id: "u1" }, body: { items, paymentMethod: "cash" } }, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});

describe("cancelOrder", () => {
  const req = { user: { id: "u1" }, body: { id: "o1" } };
  const base = { _id: "o1", amount: 20000, items, razorpayPaymentId: "pay_1" };

  it("cancels an unpaid order, restores stock, no refund", async () => {
    OrderModel.findOneAndUpdate.mockResolvedValue({ ...base, status: "CREATED" });
    const res = mockRes();
    await cancelOrder(req, res);
    expect(productModel.updateOne).toHaveBeenCalledTimes(1);
    expect(instance.payments.refund).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0].data.order.status).toBe("CANCELLED");
  });

  it("refunds a paid order in paise and marks REFUNDED when processed", async () => {
    OrderModel.findOneAndUpdate.mockResolvedValue({ ...base, status: "PAYMENT_SUCCESS" });
    instance.payments.refund.mockResolvedValue({ id: "rfnd_1", status: "processed" });
    const res = mockRes();
    await cancelOrder(req, res);
    expect(instance.payments.refund).toHaveBeenCalledWith(
      "pay_1",
      expect.objectContaining({ amount: 20000 }),
    );
    expect(OrderModel.updateOne).toHaveBeenCalledWith({ _id: "o1" }, { status: "REFUNDED" });
    expect(res.json.mock.calls[0][0].data.order.status).toBe("REFUNDED");
  });

  it("marks REFUND_PENDING when the refund is still pending", async () => {
    OrderModel.findOneAndUpdate.mockResolvedValue({ ...base, status: "PAYMENT_SUCCESS" });
    instance.payments.refund.mockResolvedValue({ id: "rfnd_1", status: "pending" });
    const res = mockRes();
    await cancelOrder(req, res);
    expect(res.json.mock.calls[0][0].data.order.status).toBe("REFUND_PENDING");
  });

  it("still cancels and flags REFUND_PENDING when the refund API throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    OrderModel.findOneAndUpdate.mockResolvedValue({ ...base, status: "PAYMENT_SUCCESS" });
    instance.payments.refund.mockRejectedValue(new Error("network"));
    const res = mockRes();
    await cancelOrder(req, res);
    expect(res.json.mock.calls[0][0].data.order.status).toBe("REFUND_PENDING");
  });

  it("does not restore stock again for a PAYMENT_FAILED order", async () => {
    OrderModel.findOneAndUpdate.mockResolvedValue({ ...base, status: "PAYMENT_FAILED" });
    await cancelOrder(req, mockRes());
    expect(productModel.updateOne).not.toHaveBeenCalled();
  });

  it("returns 409 when the order is not cancellable", async () => {
    OrderModel.findOneAndUpdate.mockResolvedValue(null);
    OrderModel.exists.mockResolvedValue({ _id: "o1" });
    const res = mockRes();
    await cancelOrder(req, res);
    expect(res.status).toHaveBeenCalledWith(409);
  });

  it("returns 404 when the order does not exist", async () => {
    OrderModel.findOneAndUpdate.mockResolvedValue(null);
    OrderModel.exists.mockResolvedValue(null);
    const res = mockRes();
    await cancelOrder(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });
});
