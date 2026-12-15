import { handler } from "@/server/http/handler";
import { MODULES } from "@/lib/permissions";

export const GET = handler({ permission: ["roles", "VIEW"] }, async () =>
  Object.entries(MODULES).map(([key, m]) => ({ module: key, label: m.label, actions: m.actions })),
);
