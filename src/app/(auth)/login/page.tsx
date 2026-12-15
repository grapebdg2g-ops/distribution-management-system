import { redirect } from "next/navigation";
import { getAuth } from "@/server/auth/current";
import { prisma } from "@/server/db";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const auth = await getAuth();
  if (auth) redirect(auth.user.mustChangePassword ? "/change-password" : "/");
  const { next } = await searchParams;
  const company = await prisma.company.findFirst({ select: { name: true } });
  // Only allow same-site relative redirects.
  const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
  return (
    <div className="w-full max-w-sm rounded-2xl bg-white p-8 shadow-2xl">
      <div className="mb-6 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-brand-700 text-xl font-bold text-white">D</div>
        <h1 className="text-lg font-semibold text-zinc-900">{company?.name ?? "Distribution Management System"}</h1>
        <p className="text-sm text-zinc-500">Sign in to continue</p>
      </div>
      <LoginForm next={safeNext} />
    </div>
  );
}
