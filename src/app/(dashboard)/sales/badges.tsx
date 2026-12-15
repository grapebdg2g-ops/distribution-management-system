import { Badge } from "@/components/ui/badge";
export { StatusBadge, PaymentBadge } from "../purchases/badges";

export function DeliveryBadge({ status }: { status: string }) {
  const tone = status === "DELIVERED" ? "green" : status === "PENDING" ? "gray" : "blue";
  return <Badge tone={tone}>{status.toLowerCase()}</Badge>;
}
