import { Badge } from "@/components/ui/badge";

const TONES = { UPLOADED: "gray", VALIDATED: "blue", COMMITTED: "green", FAILED: "red", CANCELLED: "gray" } as const;
const LABELS = { UPLOADED: "uploaded", VALIDATED: "ready to import", COMMITTED: "imported", FAILED: "nothing to import", CANCELLED: "cancelled" } as const;

export function ImportStatusBadge({ status }: { status: string }) {
  return <Badge tone={TONES[status as keyof typeof TONES] ?? "gray"}>{LABELS[status as keyof typeof LABELS] ?? status.toLowerCase()}</Badge>;
}
