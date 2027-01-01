import { redirect } from "next/navigation";
import { mesAtualEmSaoPaulo, hojeEmSaoPaulo } from "@/lib/date";
import { createClient } from "@/lib/supabase/server";
import { filtroTransacoesDoUsuario } from "@/lib/supabase/transacoes-visiveis";
import { fetchAllRows } from "@/lib/supabase/pagination";
import type { Caixinha, Cartao, Categoria, Conta, FaturaItem, Transacao } from "@/lib/types";
import HomeDashboard from "./home-dashboard";
import { cartoesDoEspaco, espacoAtual, noEspacoDaConsulta } from "@/lib/espaco-servidor";
import { itensDosCartoes } from "@/lib/espacos";

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const parameters = await searchParams;
  const month = parameters.month && MONTH_PATTERN.test(parameters.month) ? parameters.month : mesAtualEmSaoPaulo();
  const supabase = await createClient();
  const { espaco } = await espacoAtual();
  // Filtro explícito das transações visíveis: o banco usa os índices em vez
  // de ler a tabela inteira (ver lib/transacoes-visiveis.ts).
  const filtroVisiveis = filtroTransacoesDoUsuario(supabase);
  // Se a página sair antes de usar o filtro (sessão inválida), a falha dele
  // não vira erro solto no servidor; quem usa o filtro continua recebendo o erro.
  filtroVisiveis.catch(() => undefined);
  const [{ data: authData }, accountsResult, goalsResult, transactionsResult, categoriesResult, invoiceItemsResult, cardsResult] = await Promise.all([
    supabase.auth.getUser(),
    noEspacoDaConsulta(supabase.from("contas").select("id, user_id, nome, cor, saldo_inicial, arquivado, compartilhado, version"), espaco).order("id"),
    noEspacoDaConsulta(supabase.from("caixinhas").select("id,user_id,nome,meta_valor,saldo_atual,cor,icone,compartilhado,data_prazo,arquivado,version,status"), espaco).order("nome"),
    filtroVisiveis.then((filtro) => fetchAllRows((from, to) => supabase
      .from("transacoes")
      .select("id, user_id, conta_id, categoria_id, tipo, valor, descricao, data_vencimento, data_realizacao, status, transacao_pai_id, version")
      .or(filtro)
      .order("id")
      .range(from, to))),
    fetchAllRows((from, to) => noEspacoDaConsulta(supabase.from("categorias").select("id, user_id, nome, cor, icone, tipo, ativa, bloqueado_plano, version"), espaco).range(from, to)),
    fetchAllRows((from, to) => supabase
      .from("fatura_itens")
      .select("id, cartao_id, user_id, descricao, valor, data_compra, mes_fatura, parcela_atual, total_parcelas, categoria_id, pago, grupo_parcela_id")
      .eq("mes_fatura", month)
      .order("id")
      .range(from, to)),
    noEspacoDaConsulta(supabase.from("cartoes").select("id, user_id, nome, cor, limite, dia_vencimento, dia_fechamento, ativo, version"), espaco).eq("ativo", true).order("nome"),
  ]);
  if (!authData.user) redirect("/login");
  const queryErrors = [
    ["accounts", accountsResult.error],
    ["goals", goalsResult.error],
    ["transactions", transactionsResult.error],
    ["categories", categoriesResult.error],
    ["invoice_items", invoiceItemsResult.error],
    ["cards", cardsResult.error],
  ] as const;
  const failedQueries = queryErrors
    .filter((entry) => entry[1])
    .map(([query, error]) => ({ query, code: error?.code ?? "unknown" }));
  if (failedQueries.length > 0) {
    console.error("[dashboard-load] Supabase query failed", failedQueries);
    throw new Error("Não foi possível carregar seu painel agora.");
  }
  const metadata = authData.user.user_metadata as Record<string, unknown>;
  const displayName = typeof metadata.nome_usuario === "string" && metadata.nome_usuario.trim()
    ? metadata.nome_usuario.trim()
    : typeof metadata.full_name === "string" && metadata.full_name.trim()
      ? metadata.full_name.trim()
      : authData.user.email?.split("@")[0] ?? "Usuário";
  const hour = Number(new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", hour12: false, timeZone: "America/Sao_Paulo" }).format(new Date()));
  const greeting = hour < 12 ? "Bom dia" : hour < 18 ? "Boa tarde" : "Boa noite";
  return <HomeDashboard userId={authData.user.id} displayName={displayName} greeting={greeting} month={month} today={hojeEmSaoPaulo()} accounts={(accountsResult.data ?? []) as Conta[]} cards={(cardsResult.data ?? []) as Cartao[]} goals={(goalsResult.data ?? []) as Caixinha[]} transactions={(transactionsResult.data ?? []) as Transacao[]} categories={(categoriesResult.data ?? []) as Categoria[]} invoiceItems={itensDosCartoes((invoiceItemsResult.data ?? []) as FaturaItem[], await cartoesDoEspaco())} />;
}
