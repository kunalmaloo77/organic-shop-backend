import { userModel } from "../model/user.js";
import { successResponse, errorResponse } from "../utils/response.js";

const FIELDS = [
  "firstName",
  "lastName",
  "address",
  "addressOptional",
  "pincode",
  "city",
  "state",
  "phone",
  "email",
];
const MAX_ADDRESSES = 10;

const pick = (body = {}) =>
  Object.fromEntries(
    FIELDS.filter((f) => body[f] !== undefined).map((f) => [f, body[f]])
  );

const validationError = (res, error) =>
  res
    .status(400)
    .json(
      errorResponse("Invalid address", [
        { code: "INVALID_ADDRESS", detail: error.message },
      ])
    );

const sorted = (addresses) =>
  [...addresses].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));

export const listAddresses = async (req, res) => {
  const user = await userModel.findById(req.user.id).select("addresses");
  if (!user) return res.status(404).json(errorResponse("User not found"));
  res.json(successResponse("Addresses fetched", sorted(user.addresses)));
};

export const addAddress = async (req, res) => {
  try {
    const user = await userModel.findById(req.user.id);
    if (!user) return res.status(404).json(errorResponse("User not found"));
    if (user.addresses.length >= MAX_ADDRESSES) {
      return res
        .status(400)
        .json(errorResponse(`You can save up to ${MAX_ADDRESSES} addresses`));
    }
    const makeDefault = Boolean(req.body.isDefault) || !user.addresses.length;
    if (makeDefault) user.addresses.forEach((a) => (a.isDefault = false));
    user.addresses.push({ ...pick(req.body), isDefault: makeDefault });
    await user.save();
    res
      .status(201)
      .json(successResponse("Address saved", sorted(user.addresses)));
  } catch (error) {
    if (error.name === "ValidationError") return validationError(res, error);
    res.status(500).json(errorResponse("Failed to save address"));
  }
};

export const updateAddress = async (req, res) => {
  try {
    const user = await userModel.findById(req.user.id);
    const addr = user?.addresses.id(req.params.id);
    if (!addr) return res.status(404).json(errorResponse("Address not found"));
    addr.set(pick(req.body));
    if (req.body.isDefault) {
      user.addresses.forEach((a) => (a.isDefault = false));
      addr.isDefault = true;
    }
    await user.save();
    res.json(successResponse("Address updated", sorted(user.addresses)));
  } catch (error) {
    if (error.name === "ValidationError") return validationError(res, error);
    res.status(500).json(errorResponse("Failed to update address"));
  }
};

export const deleteAddress = async (req, res) => {
  try {
    const user = await userModel.findById(req.user.id);
    const addr = user?.addresses.id(req.params.id);
    if (!addr) return res.status(404).json(errorResponse("Address not found"));
    const wasDefault = addr.isDefault;
    addr.deleteOne();
    if (wasDefault && user.addresses.length) user.addresses[0].isDefault = true;
    await user.save();
    res.json(successResponse("Address removed", sorted(user.addresses)));
  } catch (error) {
    res.status(500).json(errorResponse("Failed to remove address"));
  }
};
