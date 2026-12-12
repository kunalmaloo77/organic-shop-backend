import mongoose from "mongoose";

const orderSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  razorpayOrderId: { type: String },
  razorpayPaymentId: { type: String },
  razorpayRefundId: { type: String },
  amount: { type: Number, required: true },
  status: {
    type: String,
    enum: [
      "CREATED",
      "PAYMENT_PENDING",
      "PAYMENT_SUCCESS",
      "PAYMENT_FAILED",
      "REFUND_PENDING",
      "DELIVERED",
      "CANCELLED",
      "REFUNDED",
    ],
    default: "CREATED",
  },
  items: [
    {
      productId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Product",
        required: true,
      },
      quantity: { type: Number, required: true },
      name: { type: String },
      price: { type: Number },
    },
  ],
  createdAt: { type: Date, default: Date.now },
  paymentMethod: { type: String, enum: ["online", "cash"], required: true },
  billingDetails: {
    firstName: { type: String },
    lastName: { type: String },
    companyName: { type: String },
    address: { type: String },
    addressOptional: { type: String },
    pincode: { type: String },
    city: { type: String },
    state: { type: String },
    phone: { type: String },
    email: { type: String },
  },
});

export const OrderModel = mongoose.model("Order", orderSchema);
