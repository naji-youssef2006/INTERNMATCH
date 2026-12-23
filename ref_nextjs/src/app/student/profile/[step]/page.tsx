import { redirect } from "next/navigation";

const ADD: Record<string, string> = { "1": "info", "2": "certification", "3": "project", "4": "experience" };

/** Anciennes URL par étape : redirigées vers la vue profil, avec le tiroir correspondant ouvert. */
export default async function LegacyProfileStep({ params }: { params: Promise<{ step: string }> }) {
  const { step } = await params;
  redirect(step === "1" || !ADD[step] ? "/student/profile" : `/student/profile?add=${ADD[step]}`);
}
