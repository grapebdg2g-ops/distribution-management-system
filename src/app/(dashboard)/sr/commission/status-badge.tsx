import { Badge } from "@/components/ui/badge";

const TONE = { DRAFT: "gray", SUBMITTED: "amber", POSTED: "green" } as const;

export function StatementStatusBadge({ status }: { status: keyof typeof TONE }) {
  return <Badge tone={TONE[status]}>{status.toLowerCase()}</Badge>;
}
