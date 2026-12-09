import { redirect } from "next/navigation";
import { hojeEmSaoPaulo } from "@/lib/date";
import { createClient } from "@/lib/supabase/server";
import { filtroTransacoesDoUsuario } from "@/lib/supabase/transacoes-visiveis";
import { fetchAllRows } from "@/lib/supabase/pagination";
import { collectPaymentSummaryRows } from "@/lib/payment-summaries";
import type { Caixinha, Cartao, Categoria, Conta, FaturaItem, Transacao } from "@/lib/types";
import CalendarManager from "./calendar-manager";
import { cartoesDoEspaco, espacoAtual, noEspacoDaConsulta } from "@/lib/espaco-servidor";
import { itensDosCartoes } from "@/lib/espacos";

export default async function CalendarPage() {
  const supabase = await createClient();
  const { espaco } = await espacoAtual();
  // Filtro explícito das transações visíveis: o banco usa os índices em vez
  // de ler a tabela inteira (ver lib/transacoes-visiveis.ts).
  const filtroVisiveis = filtroTransacoesDoUsuario(supabase);
  // Se a página sair antes de usar o filtro (sessão inválida), a falha dele
  // não vira erro solto no servidor; quem usa o filtro continua recebendo o erro.
  filtroVisiveis.catch(() => undefined);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const [accountsResult, goalsResult, categoriesResult, transactionsResult, cardsResult, invoiceItemsResult] = await Promise.all([
    noEspacoDaConsulta(supabase.from("contas").select("id,user_id,nome,cor,saldo_inicial,arquivado,compartilhado,version"), espaco).order("nome"),
    noEspacoDaConsulta(supabase.from("caixinhas").select("id,user_id,nome,meta_valor,saldo_atual,cor,icone,compartilhado,data_prazo,arquivado,version"), espaco).order("nome"),
    fetchAllRows((from, to) => noEspacoDaConsulta(supabase.from("categorias").select("id,user_id,nome,cor,icone,tipo,ativa,bloqueado_plano,version"), espaco).order("nome").range(from, to)),
    filtroVisiveis.then((filtro) => fetchAllRows((from, to) => supabase.from("transacoes")
      .select("id,user_id,conta_id,categoria_id,tipo,valor,descricao,data_vencimento,data_realizacao,status,transacao_pai_id,version")
      .or(filtro)
      .is("transacao_pai_id", null).order("data_vencimento").range(from, to))),
    noEspacoDaConsulta(supabase.from("cartoes").select("id,user_id,nome,cor,limite,dia_vencimento,dia_fechamento,ativo,version"), espaco).order("nome"),
    fetchAllRows((from, to) => supabase.from("fatura_itens").select("id,cartao_id,user_id,descricao,valor,data_compra,mes_fatura,parcela_atual,total_parcelas,categoria_id,pago,grupo_parcela_id").order("id", { ascending: false }).range(from, to)),
  ]);
  if (accountsResult.error || goalsResult.error || categoriesResult.error || transactionsResult.error || cardsResult.error || invoiceItemsResult.error) throw new Error("Não foi possível carregar o calendário agora.");
  const transactions = (transactionsResult.data ?? []) as Transacao[];
  const summaryResults = await Promise.all(Array.from({ length: Math.ceil(transactions.length / 500) }, (_, index) =>
    supabase.rpc("list_transaction_payment_summaries", { p_transaction_ids: transactions.slice(index * 500, (index + 1) * 500).map((transaction) => transaction.id) })));
  const reconciledResult = await supabase.rpc("list_bank_reconciled_transaction_ids");
  if (summaryResults.some((result) => result.error) || (reconciledResult.error && reconciledResult.error.code !== "PGRST202")) throw new Error("Não foi possível carregar os detalhes dos agendamentos agora.");
  return <CalendarManager userId={user.id} today={hojeEmSaoPaulo()} accounts={(accountsResult.data ?? []) as Conta[]} goals={(goalsResult.data ?? []) as Caixinha[]} categories={(categoriesResult.data ?? []) as Categoria[]} cards={(cardsResult.data ?? []) as Cartao[]} invoiceItems={itensDosCartoes((invoiceItemsResult.data ?? []) as FaturaItem[], await cartoesDoEspaco())} transactions={transactions} paymentSummaryRows={collectPaymentSummaryRows(summaryResults)} reconciledTransactionIds={(reconciledResult.data ?? []).map((row: { transaction_id: number }) => Number(row.transaction_id))} />;
}
