import { Badge } from "@/components/ui/badge";

const TONE = { PENDING: "amber", POSTED: "green", CANCELLED: "gray", REVERSED: "red", REJECTED: "gray" } as const;

export function SrStatusBadge({ status }: { status: keyof typeof TONE }) {
  return <Badge tone={TONE[status]}>{status.toLowerCase()}</Badge>;
}
