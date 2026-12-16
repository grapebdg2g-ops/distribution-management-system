import { Badge } from "@/components/ui/badge";

const TONE = { DRAFT: "gray", PENDING_APPROVAL: "amber", POSTED: "green", REVERSED: "red" } as const;
const TEXT = { DRAFT: "draft", PENDING_APPROVAL: "waiting for approval", POSTED: "posted", REVERSED: "reversed" } as const;

export function VoucherStatusBadge({ status }: { status: keyof typeof TONE }) {
  return <Badge tone={TONE[status]}>{TEXT[status]}</Badge>;
}
