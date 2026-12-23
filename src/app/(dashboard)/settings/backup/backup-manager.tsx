"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { DatabaseBackup, Download } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Table, THead, TBody, Th, Td, EmptyRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/dates";

type B = { name: string; sizeBytes: number; createdAt: string };
type Made = B & { files: number; problems: string[] };
const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function BackupManager({ initial }: { initial: B[] }) {
  const router = useRouter();
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "warning" | "error"; text: string } | null>(null);
  async function create() {
    setBusy(true); setMsg(null);
    try {
      const b = await api<Made>("/api/v1/backups", { method: "POST" });
      setRows([b, ...rows]);
      router.refresh(); // the warnings above
      setMsg(b.problems.length
        ? { tone: "warning", text: `Backup ${b.name} created, but ${b.problems.length} stored file(s) are missing or changed: ${b.problems.join("; ")}. An older backup may still hold them.` }
        : { tone: "success", text: `Backup ${b.name} created (${size(b.sizeBytes)}, database and ${b.files} file(s)).` });
    } catch (e) { setMsg({ tone: "error", text: (e as Error).message }); }
    finally { setBusy(false); }
  }
  return (
    <Card>
      <div className="flex items-center justify-between gap-2 border-b border-zinc-100 p-3">
        <p className="text-sm text-zinc-600">{rows.length} backup file(s)</p>
        <Button onClick={create} loading={busy}><DatabaseBackup className="h-4 w-4" />Back up now</Button>
      </div>
      {msg && <div className="p-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <Table>
        <THead><tr><Th>File</Th><Th>Created</Th><Th align="right">Size</Th><Th align="right"> </Th></tr></THead>
        <TBody>
          {rows.length === 0 && <EmptyRow colSpan={4}>No backups yet.</EmptyRow>}
          {rows.map((b) => (
            <tr key={b.name}>
              <Td className="font-mono text-xs">{b.name}</Td>
              <Td className="text-xs">{formatDateTime(b.createdAt)}</Td>
              <Td align="right">{size(b.sizeBytes)}</Td>
              <Td align="right"><a href={`/api/v1/backups/${b.name}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline"><Download className="h-4 w-4" />Download</a></Td>
            </tr>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}
