import { notFound } from "next/navigation";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { getRole } from "@/server/modules/roles/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { MODULES, ACTIONS } from "@/lib/permissions";
import { RoleEditor } from "./role-editor";

export const metadata = { title: "Role" };

export default async function RolePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const isNew = id === "new";
  const { auth, allowed } = await pageAccess("roles", isNew ? "CREATE" : "VIEW");
  if (!allowed) return <AccessDenied />;
  const role = isNew ? null : await getRole(id).catch(() => null);
  if (!isNew && !role) notFound();
  const readOnly = !!role?.locked || (!isNew && !can(auth, "roles", "EDIT"));
  const modules = Object.entries(MODULES).map(([key, m]) => ({ key, label: m.label, actions: [...m.actions] as string[] }));
  return (
    <>
      <PageHeader title={isNew ? "New role" : role!.name} description={role?.locked ? "The Super Admin role always holds every permission and cannot be edited." : "Tick the actions this role may perform in each module."} />
      <RoleEditor
        role={role ? { id: role.id, name: role.name, description: role.description ?? "", permissions: role.locked ? modules.flatMap((m) => m.actions.map((a) => `${m.key}:${a}`)) : role.permissions, isSystem: role.isSystem } : null}
        modules={modules}
        actions={[...ACTIONS]}
        readOnly={readOnly}
        canDelete={!!role && !role.isSystem && can(auth, "roles", "DELETE")}
      />
    </>
  );
}
