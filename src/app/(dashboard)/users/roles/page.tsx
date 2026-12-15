import Link from "next/link";
import { Lock, Plus } from "lucide-react";
import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listRoles } from "@/server/modules/roles/service";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { allPermissionKeys } from "@/lib/permissions";

export const metadata = { title: "Roles & Permissions" };

export default async function RolesPage() {
  const { auth, allowed } = await pageAccess("roles");
  if (!allowed) return <AccessDenied />;
  const roles = await listRoles();
  const totalPerms = allPermissionKeys().length;
  return (
    <>
      <PageHeader
        title="Roles & Permissions"
        description="Permissions are module × action (View, Create, Edit, Post, Approve, Delete, Export, Print). Changes apply on the user's next request."
        actions={can(auth, "roles", "CREATE") && <Link href="/users/roles/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-700 px-4 text-sm font-medium text-white hover:bg-brand-800"><Plus className="h-4 w-4" />New role</Link>}
      />
      <Card>
        <Table>
          <THead><tr><Th>Role</Th><Th>Description</Th><Th align="right">Users</Th><Th align="right">Permissions</Th><Th align="right"> </Th></tr></THead>
          <TBody>
            {roles.map((r) => (
              <tr key={r.id}>
                <Td className="font-medium text-zinc-900">
                  <span className="flex items-center gap-2">{r.name}{r.locked && <Lock className="h-3.5 w-3.5 text-zinc-400" aria-label="Locked" />}{r.isSystem && <Badge tone="brand">default</Badge>}</span>
                </Td>
                <Td className="max-w-md text-xs">{r.description}</Td>
                <Td align="right">{r.userCount}</Td>
                <Td align="right">{r.locked ? `All (${totalPerms})` : `${r.permissionCount} / ${totalPerms}`}</Td>
                <Td align="right"><Link href={`/users/roles/${r.id}`} className="text-sm font-medium text-brand-700 hover:underline">{r.locked || !can(auth, "roles", "EDIT") ? "View" : "Edit"}</Link></Td>
              </tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
