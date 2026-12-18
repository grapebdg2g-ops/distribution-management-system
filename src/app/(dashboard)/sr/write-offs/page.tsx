import { AdjustmentsPage } from "../adjustments-page";

export const metadata = { title: "Shortage write-offs" };

export default function WriteOffsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  return <AdjustmentsPage kind="writeOff" searchParams={searchParams} />;
}
