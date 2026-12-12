import mongoose from "mongoose";
import { hashedPassword } from "../utils/util.js";
const { Schema } = mongoose;

const addressSchema = new Schema({
  firstName: { type: String, required: true, trim: true },
  lastName: { type: String, required: true, trim: true },
  address: { type: String, required: true, trim: true },
  addressOptional: { type: String, trim: true, default: "" },
  pincode: { type: String, required: true, match: /^\d{6}$/ },
  city: { type: String, required: true, trim: true },
  state: { type: String, required: true, trim: true },
  phone: { type: String, required: true, match: /^\d{10}$/ },
  email: { type: String, trim: true },
  isDefault: { type: Boolean, default: false },
});

const userSchema = new Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: false },
    provider: {
      type: String,
      required: true,
      enum: ["local", "google"],
      default: "local",
    },
    role: {
      type: String,
      required: true,
      enum: ["user", "admin"],
      default: "user",
    },
    addresses: { type: [addressSchema], default: [] },
  },
  { timestamps: true }
);

userSchema.pre("save", async function (next) {
  const user = this;
  if (!user.password) {
    return next();
  }

  if (this.isModified("password") || this.isNew) {
    try {
      const hashpass = await hashedPassword(user.password);
      user.password = hashpass;
    } catch (error) {
      return next(error);
    }
  }
  return next();
});

userSchema.pre("findOneAndUpdate", async function (next) {
  const update = this.getUpdate();

  if (update.password) {
    const hashed = await hashedPassword(update.password);
    this.setUpdate({ ...update, password: hashed });
  }

  next();
});

export const userModel = mongoose.model("User", userSchema);
