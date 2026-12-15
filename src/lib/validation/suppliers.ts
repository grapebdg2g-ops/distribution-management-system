import { z } from "zod";
import { bdMobile, optionalCode, optionalEmail, optionalText, requiredText, statusField } from "./common";

export const supplierSchema = z.object({
  code: optionalCode,
  companyName: requiredText("Company name", 150),
  contactPerson: optionalText(100),
  mobile: bdMobile,
  email: optionalEmail,
  address: optionalText(300),
  status: statusField.default("ACTIVE"),
});
export type SupplierInput = z.infer<typeof supplierSchema>;
