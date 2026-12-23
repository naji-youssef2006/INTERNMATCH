"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { deleteAccount } from "@/lib/account";

export async function deleteMyAccount(fd: FormData) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (fd.get("confirm") !== "SUPPRIMER") redirect("/settings/privacy?error=confirm");
  const res = await deleteAccount(createAdminClient(), user.id);
  if (!res.ok) redirect(`/settings/privacy?error=${encodeURIComponent(res.error)}`);
  await supabase.auth.signOut();
  redirect("/?deleted=1");
}
