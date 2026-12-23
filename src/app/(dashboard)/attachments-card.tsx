import { Paperclip } from "lucide-react";
import type { AttachmentEntity } from "@/lib/attachments";
import type { AuthContext } from "@/server/auth/session";
import { attachmentRights, listAttachments } from "@/server/modules/attachments/service";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { AttachmentList } from "@/components/attachments/attachment-list";

/** The files of a document on its own page (Phase 6 Step 4). Not printed. */
export async function AttachmentsCard({ auth, entity, entityId, status }: { auth: AuthContext; entity: AttachmentEntity; entityId: string; status: string }) {
  const rows = await listAttachments(auth, entity, [entityId]);
  return (
    <Card className="mt-4 print:hidden">
      <CardHeader title="Attachments" icon={<Paperclip className="h-4 w-4" />} />
      <CardBody><AttachmentList entity={entity} entityId={entityId} rows={rows} {...attachmentRights(auth, entity, status)} /></CardBody>
    </Card>
  );
}
