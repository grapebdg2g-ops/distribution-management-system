import { requireAuth } from "@/server/auth/current";
import { ForcedChange } from "./forced-change";

export const metadata = { title: "Change password" };

export default async function ChangePasswordPage() {
  const auth = await requireAuth({ allowPasswordChange: true });
  return (
    <div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-2xl">
      <h1 className="text-lg font-semibold text-zinc-900">Set a new password</h1>
      <p className="mb-5 mt-1 text-sm text-zinc-500">
        {auth.user.mustChangePassword
          ? `Welcome, ${auth.user.fullName}. For security you must replace the temporary password before continuing.`
          : "Change your password."}
      </p>
      <ForcedChange />
    </div>
  );
}
