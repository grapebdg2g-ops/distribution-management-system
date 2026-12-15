import { pageAccess } from "@/server/auth/current";
import { can } from "@/server/auth/session";
import { listUsers } from "@/server/modules/users/service";
import { prisma } from "@/server/db";
import { listQuery } from "@/server/http/handler";
import { AccessDenied, PageHeader } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Th, Td, SortTh, EmptyRow } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { SearchBox, FilterSelect } from "@/components/ui/filters";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";
import { CreateUserButton, UserRowActions } from "./user-dialogs";

export const metadata = { title: "Users" };

export default async function UsersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { auth, allowed } = await pageAccess("users");
  if (!allowed) return <AccessDenied />;
  const params = await searchParams;
  const q = listQuery.parse(params);
  const [{ rows, total }, roles] = await Promise.all([
    listUsers({ ...q, sort: q.sort ?? "createdAt", status: params.status, roleId: params.roleId }),
    prisma.role.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, code: true } }),
  ]);
  const assignable = roles.filter((r) => r.code !== "SUPER_ADMIN" || auth.isSuperAdmin);
  const canEdit = can(auth, "users", "EDIT");

  return (
    <>
      <PageHeader
        title="Users"
        description="Accounts that can sign in. Each user has one role; permissions come from the role."
        actions={can(auth, "users", "CREATE") && <CreateUserButton roles={assignable} />}
      />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 p-3">
          <SearchBox placeholder="Search name, username, email, mobile" />
          <FilterSelect name="status" label="Status" options={[{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} />
          <FilterSelect name="roleId" label="Role" options={roles.map((r) => ({ value: r.id, label: r.name }))} />
        </div>
        <Table>
          <THead>
            <tr>
              <SortTh label="Name" field="fullName" params={params} basePath="/users" />
              <SortTh label="Username" field="username" params={params} basePath="/users" />
              <Th>Role</Th>
              <Th>Contact</Th>
              <Th>Status</Th>
              <SortTh label="Last login" field="lastLoginAt" params={params} basePath="/users" />
              {canEdit && <Th align="right">Actions</Th>}
            </tr>
          </THead>
          <TBody>
            {rows.length === 0 && <EmptyRow colSpan={7}>No users match these filters.</EmptyRow>}
            {rows.map((u) => {
              const locked = u.isLocked;
              const protectedUser = u.role.code === "SUPER_ADMIN" && !auth.isSuperAdmin;
              return (
                <tr key={u.id}>
                  <Td className="font-medium text-zinc-900">{u.fullName}{u.id === auth.user.id && <span className="ml-1 text-xs text-zinc-500">(you)</span>}</Td>
                  <Td>{u.username}</Td>
                  <Td><Badge tone={u.role.code === "SUPER_ADMIN" ? "brand" : "gray"}>{u.role.name}</Badge></Td>
                  <Td className="text-xs">{u.email ?? "—"}<br />{u.mobile ?? ""}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={u.status === "ACTIVE" ? "green" : "gray"}>{u.status.toLowerCase()}</Badge>
                      {locked && <Badge tone="red">locked</Badge>}
                      {u.mustChangePassword && <Badge tone="amber">password change due</Badge>}
                    </div>
                  </Td>
                  <Td className="text-xs">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "Never"}</Td>
                  {canEdit && (
                    <Td align="right">
                      {protectedUser ? <span className="text-xs text-zinc-400">Super Admin only</span> : (
                        <UserRowActions
                          user={{ id: u.id, fullName: u.fullName, email: u.email ?? "", mobile: u.mobile ?? "", roleId: u.roleId, status: u.status, username: u.username }}
                          roles={assignable}
                          locked={locked}
                          self={u.id === auth.user.id}
                        />
                      )}
                    </Td>
                  )}
                </tr>
              );
            })}
          </TBody>
        </Table>
        <Pagination page={q.page} pageSize={q.pageSize} total={total} pageCount={Math.max(1, Math.ceil(total / q.pageSize))} params={params} basePath="/users" />
      </Card>
    </>
  );
}
