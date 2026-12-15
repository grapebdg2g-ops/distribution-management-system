import { Badge } from "@/components/ui/badge";

export function StatusBadge({ status }: { status: string }) {
  const tone = status === "POSTED" ? "green" : status === "DRAFT" ? "amber" : status === "REVERSED" ? "red" : "gray";
  return <Badge tone={tone}>{status.toLowerCase()}</Badge>;
}

export function PaymentBadge({ status }: { status: string }) {
  const tone = status === "PAID" ? "green" : status === "PARTIAL" ? "blue" : "gray";
  return <Badge tone={tone}>{status === "PARTIAL" ? "partly paid" : status.toLowerCase()}</Badge>;
}
