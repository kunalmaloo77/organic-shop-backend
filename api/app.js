import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import "dotenv/config";
import morgan from "morgan";
import cookieParser from "cookie-parser";
import Razorpay from "razorpay";
import client from "../redis_connect.js";
import router from "../routes/index.js";

export const instance = new Razorpay({
  key_id: process.env.RAZOR_PAY_API_KEY,
  key_secret: process.env.RAZOR_PAY_API_SECRET,
});


async function main() {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log("Database connected successfully");
  } catch (error) {
    console.error("Database connection error ->", error);
  }
}

main().catch((error) => {
  console.error("Promise error ->", error);
});

const app = express();

// Razorpay signs the raw request body, so the webhook must see the untouched
// bytes. This has to be registered before the JSON body parser below.
app.use("/orders/webhook", express.raw({ type: "application/json" }));

app.use(express.json({ limit: "5mb" }));

app.use(express.urlencoded({ extended: true }));

app.use(morgan("dev"));

const corsOptions = {
  origin: process.env.FRONTEND_ENDPOINT,
  credentials: true,
};

app.use(cors(corsOptions));

// Ensure preflight requests are handled
app.options("*", cors(corsOptions));

app.set("trust proxy", 1);

app.use(cookieParser());

// Health check endpoint for Docker
app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
});

app.use(router);

const httpServer = app.listen(process.env.PORT, () => {
  console.log(`server started on port ${process.env.PORT}`);
});

async function shutdown(signal) {
  console.log(`Received ${signal}, closing server...`);
  try {
    if (httpServer && typeof httpServer.close === "function") {
      await new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
      console.log("HTTP server closed");
    }
    await client.quit().catch((e) => console.error("Redis quit error:", e));
    await mongoose.disconnect();
    console.log("Disconnected from Redis and MongoDB, exiting.");
    process.exit(0);
  } catch (err) {
    console.error("Shutdown error:", err);
    process.exit(1);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
