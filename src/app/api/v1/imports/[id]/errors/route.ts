import { handler } from "@/server/http/handler";
import { errorReport } from "@/server/modules/imports/service";

export const GET = handler({ permission: ["imports", "VIEW"] }, async ({ params }) => {
  const { fileName, csv } = await errorReport(params.id);
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "no-store" } });
});
