import "server-only";
import { prisma, type Db } from "../../db";
import { notFound } from "../../errors";
import type { Action, Module } from "@/lib/permissions";

export async function listNotifications(userId: string, opts: { unreadOnly?: boolean; take?: number } = {}) {
  const where = { userId, ...(opts.unreadOnly ? { readAt: null } : {}) };
  const [rows, unread] = await Promise.all([
    prisma.notification.findMany({ where, orderBy: { createdAt: "desc" }, take: opts.take ?? 20 }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  return { rows, unread };
}

export async function markRead(userId: string, id: string) {
  const r = await prisma.notification.updateMany({ where: { id, userId, readAt: null }, data: { readAt: new Date() } });
  if (r.count === 0 && !(await prisma.notification.findFirst({ where: { id, userId } }))) throw notFound("Notification");
  return { id };
}

export async function markAllRead(userId: string) {
  const r = await prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
  return { updated: r.count };
}

/** Fan out a notification to every active user whose role holds the permission (Super Admins included). */
export async function notifyPermitted(db: Db, module: Module, action: Action, n: { type: string; title: string; body?: string; link?: string }) {
  const users = await db.user.findMany({
    where: {
      status: "ACTIVE",
      OR: [{ role: { code: "SUPER_ADMIN" } }, { role: { permissions: { some: { permission: { module, action } } } } }],
    },
    select: { id: true },
  });
  if (!users.length) return 0;
  await db.notification.createMany({ data: users.map((u) => ({ userId: u.id, type: n.type, title: n.title, body: n.body ?? null, link: n.link ?? null })) });
  return users.length;
}
