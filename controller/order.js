import {
  validatePaymentVerification,
  validateWebhookSignature,
} from "razorpay/dist/utils/razorpay-utils.js";
import { instance } from "../api/app.js";
import { OrderModel } from "../model/order.js";
import { productModel } from "../model/product.js";
import { successResponse, errorResponse } from "../utils/response.js";

// give reserved stock back to the products
const restoreStock = async (items) => {
  for (const item of items) {
    await productModel.updateOne(
      { _id: item.productId },
      { $inc: { stock: item.quantity } },
    );
  }
};

// Full refund of a captured payment through the Razorpay Refunds API
// (POST /v1/payments/:id/refund). Razorpay answers with status "pending"
// (being processed), "processed" or "failed"; the refund.processed and
// refund.failed webhooks deliver the final result for pending refunds.
// Returns the order status the refund leaves the order in.
const refundPayment = async (order) => {
  if (!order.razorpayPaymentId) return "REFUND_PENDING";
  try {
    const refund = await instance.payments.refund(order.razorpayPaymentId, {
      amount: order.amount, // already in paise
      speed: "normal",
      receipt: `refund_${order._id}`,
      notes: { orderId: String(order._id), reason: "Order cancelled by customer" },
    });
    await OrderModel.updateOne(
      { _id: order._id },
      { razorpayRefundId: refund.id },
    );
    return refund.status === "processed" ? "REFUNDED" : "REFUND_PENDING";
  } catch (error) {
    // e.g. network error or payment not refundable; keep the order flagged
    // as REFUND_PENDING so the refund is not lost and can be retried
    console.error("Razorpay refund failed:", error?.error || error);
    return "REFUND_PENDING";
  }
};


// atomically reserve stock for all items again; all or nothing
const reserveStock = async (items) => {
  const reserved = [];
  for (const item of items) {
    const product = await productModel.findOneAndUpdate(
      { _id: item.productId, status: "active", stock: { $gte: item.quantity } },
      { $inc: { stock: -item.quantity } },
    );
    if (!product) {
      await restoreStock(reserved);
      return false;
    }
    reserved.push(item);
  }
  return true;
};

//create order
export const createOrder = async (req, res) => {
  // every item added here has its stock already reserved, released again if the order fails
  const orderItems = [];
  try {
    const userId = req.user.id;
    const { currency, items, paymentMethod, billingDetails } = req.body;

    let totalAmount = 0;
    for (const rawItem of items) {
      // carts edited in the UI may hold the quantity as a numeric string
      const item = { ...rawItem, quantity: Number(rawItem.quantity) };
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        await restoreStock(orderItems);
        return res.status(400).json(
          errorResponse("Invalid quantity", [
            {
              code: "INVALID_QUANTITY",
              detail: `Quantity for product ${item.productId} must be a positive integer`,
            },
          ]),
        );
      }
      // reserve stock atomically so concurrent orders cannot oversell
      const product = await productModel.findOneAndUpdate(
        {
          _id: item.productId,
          status: "active",
          stock: { $gte: item.quantity },
        },
        { $inc: { stock: -item.quantity } },
        { new: true },
      );
      if (!product) {
        await restoreStock(orderItems);
        const existing = await productModel.findById(item.productId);
        if (!existing) {
          return res.status(404).json(
            errorResponse("Product not found", [
              {
                code: "PRODUCT_NOT_FOUND",
                detail: `No product found with id ${item.productId}`,
              },
            ]),
          );
        }
        const available = existing.status === "active" ? existing.stock : 0;
        return res.status(409).json(
          errorResponse(`${existing.name} is out of stock`, [
            {
              code: "OUT_OF_STOCK",
              detail: `Only ${available} of ${existing.name} available`,
              productId: existing._id,
              available,
            },
          ]),
        );
      }
      // same rule the cart uses; not effective_price, which can be stale
      const unitPrice =
        product.sale && product.sale_price ? product.sale_price : product.price;
      totalAmount += unitPrice * item.quantity;
      orderItems.push({
        productId: product._id,
        quantity: item.quantity,
        name: product.name,
        price: unitPrice,
      });
    }

    let razorpayOrderId;
    if (paymentMethod === "online") {
      const options = {
        amount: Math.round(totalAmount * 100),
        currency: currency,
      };
      const razorpayOrder = await instance.orders.create(options);
      razorpayOrderId = razorpayOrder.id;
    }
    const dbOrder = await OrderModel.create({
      userId,
      razorpayOrderId,
      amount: Math.round(totalAmount * 100),
      items: orderItems,
      billingDetails,
      status: paymentMethod === "cash" ? "PAYMENT_PENDING" : "CREATED",
      paymentMethod,
    });
    res
      .status(201)
      .json(successResponse("Order created successfully", { order: dbOrder }));
  } catch (error) {
    console.error(error);
    await restoreStock(orderItems).catch((e) =>
      console.error("Failed to restore stock:", e),
    );
    res
      .status(500)
      .json(
        errorResponse("Error creating order", [
          { code: "CREATE_ORDER_FAILED", detail: error.message },
        ]),
      );
  }
};

// Fetch all orders of a specific user
export const getOrdersByUser = async (req, res) => {
  try {
    const userId = req.user.id;
    const orders = await OrderModel.find({ userId })
      .populate("items.productId")
      .sort({ createdAt: -1 });

    // Convert amount from paise to rupees for each order
    const ordersWithConvertedAmount = orders.map((order) => {
      const orderObj = order.toObject();
      orderObj.amount = orderObj.amount / 100;
      return orderObj;
    });
    res
      .status(200)
      .json(
        successResponse(
          "Orders fetched successfully",
          { orders: ordersWithConvertedAmount },
          { count: ordersWithConvertedAmount.length },
        ),
      );
  } catch (error) {
    console.error("Error fetching orders:", error);
    res
      .status(500)
      .json(
        errorResponse("Failed to fetch orders", [
          { code: "FETCH_ORDERS_FAILED", detail: error.message },
        ]),
      );
  }
};

// Fetch order by id
export const getOrder = async (req, res) => {
  try {
    const userId = req.user.id;
    const orderId = req.params.id;
    const order = await OrderModel.findOne({ _id: orderId, userId }).populate(
      "items.productId",
    );
    if (!order) {
      return res.status(404).json(
        errorResponse("Order not found", [
          {
            code: "ORDER_NOT_FOUND",
            field: "id",
            detail: `No order found with id ${orderId}`,
          },
        ]),
      );
    }
    const orderObj = order.toObject();
    orderObj.amount = orderObj.amount / 100;
    res
      .status(200)
      .json(successResponse("Order fetched successfully", { order: orderObj }));
  } catch (error) {
    console.error("Error fetching order:", error);
    res
      .status(500)
      .json(
        errorResponse("Failed to fetch order", [
          { code: "FETCH_ORDER_FAILED", detail: error.message },
        ]),
      );
  }
};

export const verifyOrder = async (req, res) => {
  try {
    const { razorpay_payment_id, razorpay_order_id, razorpay_signature } =
      req.body;

    const secret = process.env.RAZOR_PAY_API_SECRET;

    const isValid = validatePaymentVerification(
      { order_id: razorpay_order_id, payment_id: razorpay_payment_id },
      razorpay_signature,
      secret,
    );

    if (!isValid) {
      console.log("Payment Verification Failed");
      return res
        .status(400)
        .json(
          errorResponse("Invalid signature", [{ code: "INVALID_SIGNATURE" }]),
        );
    }
    // The signature proves the customer paid, but only the webhook confirms
    // the capture. Until then a cash-on-delivery order moves from
    // PAYMENT_PENDING to CREATED (payment submitted); the webhook then sets
    // PAYMENT_SUCCESS. Never touches an order the webhook already settled.
    await OrderModel.updateOne(
      {
        razorpayOrderId: razorpay_order_id,
        userId: req.user.id,
        paymentMethod: "cash",
        status: "PAYMENT_PENDING",
      },
      { status: "CREATED", razorpayPaymentId: razorpay_payment_id },
    );
    return res.status(200).json(successResponse("Client Payment Verified"));
  } catch (error) {
    console.error("Error Verifying Payment", error);
    res
      .status(500)
      .json(
        errorResponse("Internal Server Error", [
          { code: "VERIFY_PAYMENT_FAILED", detail: error.message },
        ]),
      );
  }
};

// Lets a customer settle a cash-on-delivery order online (Razorpay) any time
// before it is delivered. Returns the Razorpay order to open checkout with;
// the webhook marks the order PAYMENT_SUCCESS once the payment is captured.
export const payCodOrderOnline = async (req, res) => {
  try {
    const order = await OrderModel.findOne({
      _id: req.params.id,
      userId: req.user.id,
    });
    if (!order) {
      return res
        .status(404)
        .json(errorResponse("Order not found", [{ code: "ORDER_NOT_FOUND" }]));
    }
    if (order.paymentMethod !== "cash" || order.status !== "PAYMENT_PENDING") {
      return res.status(409).json(
        errorResponse("This order cannot be paid online", [
          { code: "ORDER_NOT_PAYABLE" },
        ]),
      );
    }
    if (!order.razorpayOrderId) {
      const razorpayOrder = await instance.orders.create({
        amount: order.amount,
        currency: "INR",
        receipt: String(order._id),
      });
      order.razorpayOrderId = razorpayOrder.id;
      await order.save();
    }
    res.status(200).json(
      successResponse("Payment initiated", {
        razorpayOrderId: order.razorpayOrderId,
        amount: order.amount,
      }),
    );
  } catch (error) {
    console.error("Error initiating COD online payment:", error);
    res.status(500).json(
      errorResponse("Failed to start payment", [
        { code: "PAY_ONLINE_FAILED", detail: error.message },
      ]),
    );
  }
};

export const cancelOrder = async (req, res) => {
  try {
    const userId = req.user.id;
    const orderId = req.body.id;

    // only orders that have not been delivered, cancelled or refunded can be
    // cancelled; the previous document tells whether stock is still reserved
    const previousOrder = await OrderModel.findOneAndUpdate(
      {
        _id: orderId,
        userId,
        status: {
          $in: ["CREATED", "PAYMENT_PENDING", "PAYMENT_SUCCESS", "PAYMENT_FAILED"],
        },
      },
      { status: "CANCELLED" },
    );
    if (!previousOrder) {
      const exists = await OrderModel.exists({ _id: orderId, userId });
      if (!exists) {
        return res.status(404).json(
          errorResponse("Order not found", [
            {
              code: "ORDER_NOT_FOUND",
              field: "id",
              detail: `No order found with id ${orderId}`,
            },
          ]),
        );
      }
      return res.status(409).json(
        errorResponse("Order cannot be cancelled", [
          { code: "ORDER_NOT_CANCELLABLE", field: "id" },
        ]),
      );
    }
    // PAYMENT_FAILED orders already had their stock restored
    if (previousOrder.status !== "PAYMENT_FAILED") {
      await restoreStock(previousOrder.items);
    }
    // read the old status before mutating: updatedOrder is the same object
    const wasPaid = previousOrder.status === "PAYMENT_SUCCESS";
    const updatedOrder = previousOrder;
    updatedOrder.status = "CANCELLED";
    // a paid online order must give the customer their money back
    let message = "Order cancelled successfully";
    if (wasPaid) {
      const refundStatus = await refundPayment(previousOrder);
      await OrderModel.updateOne(
        { _id: previousOrder._id },
        { status: refundStatus },
      );
      updatedOrder.status = refundStatus;
      message =
        refundStatus === "REFUNDED"
          ? "Order cancelled and refund processed"
          : "Order cancelled, refund initiated (5-7 working days)";
    }
    res.json(successResponse(message, { order: updatedOrder }));
  } catch (error) {
    console.error("Error cancelling order:", error);
    res
      .status(500)
      .json(
        errorResponse("Failed to cancel order", [
          { code: "CANCEL_ORDER_FAILED", detail: error.message },
        ]),
      );
  }
};

// POST: /webhook
// Webhook for verifying orders
/**
 * 
 * @param {*} req 
 * @param {*} res 
 * @returns {
 *  "entity":"event",
 *  "account_id":"acc_PwdWCJ83A6vIWL",
 *  "event":"payment.captured",
 *  "contains":["payment"],
 *  "payload":{
 *    "payment":{
 *      "entity": {
 *        "id":"pay_TuWsXANzwEiUxp",
 *        "entity":"payment",
 *        "amount":12900,
 *        "currency":"INR",
 *        "status":"captured",
 *        "order_id": "order_TuWsADJR5XnTrS",
 *        "invoice_id":null,
 *        "international":false,
 *        "method":"netbanking",
 *        "amount_refunded":0,
 *        "refund_status":null,
 *        "captured":true,
 *        "description":"Order Payment",
 *        "card_id":null,
 *        "bank":"BARB_R",
 *        "wallet":null,
 *        "vpa":null,
 *        "email":"9abc@gmail.com",
 *        "contact":"+919188448855",
 *        "notes":[],
 *        "fee":304,
 *        "tax":46,
 *        "error_code":null,
 *        "error_description":null,
 *        "error_source":null,
 *        "error_step":null,
 *        "error_reason":null,
 *        "acquirer_data":{
 *          "bank_transaction_id":"7004562"
 *        },
 *        "created_at":1793452745,
 *        "reward":null,
 *        "base_amount":12900
 *      }
 *     }
 *    },
 *  "created_at":1793452752
 * }
 */
export const razorpayWebhook = async (req, res) => {
  try {
    const webhook_secret = process.env.RAZOR_PAY_WEBHOOK_SECRET;
    const webhook_signature = req.headers["x-razorpay-signature"];
    // express.raw (see api/app.js) leaves the exact bytes Razorpay signed
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";

    const is_valid =
      Boolean(webhook_signature) &&
      validateWebhookSignature(rawBody, webhook_signature, webhook_secret);

    if (!is_valid) {
      return res.status(400).json({ error: "Invalid webhook signature" });
    }

    const event = JSON.parse(rawBody);

    // refund.processed / refund.failed settle refunds that were still pending
    const refund = event.payload?.refund?.entity;
    if (refund) {
      if (event.event === "refund.processed") {
        await OrderModel.updateOne(
          { razorpayPaymentId: refund.payment_id, status: "REFUND_PENDING" },
          { status: "REFUNDED", razorpayRefundId: refund.id },
        );
      } else if (event.event === "refund.failed") {
        await OrderModel.updateOne(
          { razorpayPaymentId: refund.payment_id },
          { status: "REFUND_PENDING", razorpayRefundId: refund.id },
        );
      }
      return res.status(200).json({ received: true });
    }

    const payment = event.payload?.payment?.entity;
    // events without a payment (e.g. refunds) are acknowledged and ignored
    if (!payment) {
      return res.status(200).json({ received: true });
    }

    if (payment.status === "captured") {
      // a late success can still rescue an order whose earlier attempt failed
      const previousOrder = await OrderModel.findOneAndUpdate(
        {
          razorpayOrderId: payment.order_id,
          status: { $in: ["CREATED", "PAYMENT_PENDING", "PAYMENT_FAILED"] },
        },
        { razorpayPaymentId: payment.id, status: "PAYMENT_SUCCESS" },
      );
      // a failed order already gave its stock back, so take it again; if it
      // was sold meanwhile, flag the paid order for a refund
      if (
        previousOrder?.status === "PAYMENT_FAILED" &&
        !(await reserveStock(previousOrder.items))
      ) {
        await OrderModel.updateOne(
          { _id: previousOrder._id },
          { status: "REFUND_PENDING" },
        );
      }
    } else if (payment.status === "failed") {
      // only fail orders still waiting on payment, so a failed retry can never
      // overwrite a successful payment, and stock is released exactly once
      const failedOrder = await OrderModel.findOneAndUpdate(
        {
          razorpayOrderId: payment.order_id,
          // a failed pay-now attempt on a cash-on-delivery order must not fail
          // the order: the customer can still pay on delivery or retry
          paymentMethod: "online",
          status: { $in: ["CREATED", "PAYMENT_PENDING"] },
        },
        { razorpayPaymentId: payment.id, status: "PAYMENT_FAILED" },
      );
      if (failedOrder) {
        await restoreStock(failedOrder.items);
      }
    }
    // other statuses (e.g. "authorized", "created") are not final, ignore them

    // always answer 200 so Razorpay stops retrying
    res.status(200).json({ received: true });
  } catch (error) {
    res
      .status(500)
      .json(
        errorResponse("Failed to verify order", [
          { code: "ORDER_VERIFICATION_FAILED", detail: error.message },
        ]),
      );
  }
};
