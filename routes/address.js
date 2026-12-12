import express from "express";
import * as addressController from "../controller/address.js";
import { authMiddleware } from "../middleware/auth.js";

const addressRouter = express.Router();

addressRouter.use(authMiddleware);
addressRouter.get("/", addressController.listAddresses);
addressRouter.post("/", addressController.addAddress);
addressRouter.put("/:id", addressController.updateAddress);
addressRouter.delete("/:id", addressController.deleteAddress);

export { addressRouter };
