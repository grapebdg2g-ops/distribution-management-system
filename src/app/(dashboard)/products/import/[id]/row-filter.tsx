"use client";
import { usePathname, useRouter } from "next/navigation";
import { Select } from "@/components/ui/form";

export function RowFilter({ value }: { value: string }) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <Select aria-label="Rows to show" className="w-56" value={value} onChange={(e) => router.replace(`${pathname}?show=${e.target.value}`)}>
      <option value="problems">Rows with problems</option>
      <option value="valid">Valid rows</option>
      <option value="all">All rows</option>
    </Select>
  );
}
