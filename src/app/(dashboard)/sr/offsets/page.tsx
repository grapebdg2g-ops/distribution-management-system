import { AdjustmentsPage } from "../adjustments-page";

export const metadata = { title: "Commission offsets" };

export default function OffsetsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  return <AdjustmentsPage kind="offset" searchParams={searchParams} />;
}
