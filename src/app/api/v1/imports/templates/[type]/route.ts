import { handler } from "@/server/http/handler";
import { templateCsv } from "@/server/modules/imports/service";

export const GET = handler({ permission: ["imports", "VIEW"] }, async ({ params }) => {
  const { fileName, csv } = templateCsv(params.type);
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "no-store" } });
});
