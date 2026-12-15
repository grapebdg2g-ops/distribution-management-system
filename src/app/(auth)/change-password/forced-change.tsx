"use client";
import { useRouter } from "next/navigation";
import { ChangePasswordForm } from "@/components/forms/change-password-form";

export function ForcedChange() {
  const router = useRouter();
  return <ChangePasswordForm onDone={() => { router.replace("/"); router.refresh(); }} />;
}
