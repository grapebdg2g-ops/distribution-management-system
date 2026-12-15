import { Badge } from "@/components/ui/badge";

const TONES = { DRAFT: "amber", CONFIRMED: "blue", PARTIALLY_INVOICED: "brand", INVOICED: "green", CANCELLED: "red" } as const;

export function OrderStatusBadge({ status }: { status: string }) {
  return <Badge tone={TONES[status as keyof typeof TONES] ?? "gray"}>{status.toLowerCase().replace("_", " ")}</Badge>;
}
