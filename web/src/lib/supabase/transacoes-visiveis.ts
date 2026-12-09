import type { SupabaseClient } from "@supabase/supabase-js";
import { espacoAtual } from "@/lib/espaco-servidor";
import { filtroLancamentosDoEspaco, noEspaco } from "@/lib/espacos";

/**
 * Filtro das transações do espaço aberto (Pessoal ou uma empresa) para quem
 * está logado: as das contas do espaço que a pessoa enxerga (próprias ou
 * compartilhadas por parceiro) e as transferências que chegam nelas de outro
 * espaço. Use com `.or(filtro)` nas consultas de `transacoes`.
 *
 * A regra de acesso do banco (RLS) continua valendo; o filtro explícito usa
 * os índices de conta (ver lib/transacoes-visiveis.ts e o teste de carga de
 * 02/10/2026 em docs/TESTES.md).
 */
export async function filtroTransacoesDoUsuario(supabase: SupabaseClient): Promise<string> {
  const [{ data: auth }, contas, { espaco }] = await Promise.all([
    supabase.auth.getClaims(),
    supabase.from("contas").select("id, empresa_id"),
    espacoAtual(),
  ]);
  const userId = auth?.claims.sub;
  // Sem sessão, nenhuma linha (ids são sempre positivos): a própria página
  // continua cuidando do redirecionamento para o login, como antes.
  if (typeof userId !== "string") return "id.eq.0";
  if (contas.error) throw new Error("Não foi possível carregar suas contas agora.");
  const ids = ((contas.data ?? []) as { id: number; empresa_id: number | null }[])
    .filter((conta) => noEspaco(conta, espaco))
    .map((conta) => conta.id);
  return filtroLancamentosDoEspaco(ids);
}
