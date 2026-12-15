import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { hasVerifiedFactor } from "@/lib/auth/mfa";
import type { MuseConexao } from "@/lib/muse-conexao";
import { createClient } from "@/lib/supabase/server";
import MusePanel from "./muse-panel";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Conectar o Muse",
  description: "Conecte o assistente Muse à sua conta FinFlow.",
};

export default async function ConectarMusePage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email) redirect("/login");
  const { data, error } = await supabase.rpc("listar_conexoes_muse");
  return (
    <MusePanel
      email={user.email}
      exigeCodigo={hasVerifiedFactor(user)}
      conexoesIniciais={error ? null : (data ?? []) as MuseConexao[]}
      supabaseUrl={process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""}
    />
  );
}
