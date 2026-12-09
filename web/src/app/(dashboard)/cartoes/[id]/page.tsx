import { notFound } from "next/navigation";
import { mesAtualEmSaoPaulo } from "@/lib/date";
import { createClient } from "@/lib/supabase/server";
import { filtroTransacoesDoUsuario } from "@/lib/supabase/transacoes-visiveis";
import { fetchAllRows } from "@/lib/supabase/pagination";
import type { Cartao, Categoria, Conta, FaturaItem, Transacao } from "@/lib/types";
import CartaoDetalheManager, { type PagamentoDaFatura } from "../cartao-detalhe-manager";
import type { FornecedorOpcao } from "../fornecedor-field";
import { espacoAtual, noEspacoDaConsulta } from "@/lib/espaco-servidor";

type CartaoDetalhePageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ fatura?: string | string[]; novaCompra?: string | string[] }>;
};

// Entrada limitada pelo banco e expressão ancorada; não há texto livre sem limite.
// eslint-disable-next-line security/detect-unsafe-regex
const MARCADOR_PAGAMENTO = /\[PagFatura:(\d+):(\d{4}-\d{2}):(total|parcial|saldo_transferido)(?::\d+)?\]\s*$/;

function mesValido(value: string | undefined): value is string {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value ?? "");
}

export default async function CartaoDetalhePage({ params, searchParams }: CartaoDetalhePageProps) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const cartaoId = Number(id);
  if (!Number.isInteger(cartaoId) || cartaoId <= 0) notFound();

  const mesAtual = mesAtualEmSaoPaulo();
  const faturaInformada = Array.isArray(query.fatura) ? query.fatura[0] : query.fatura;
  const mesSelecionado = mesValido(faturaInformada) ? faturaInformada : mesAtual;
  const supabase = await createClient();
  const { espaco } = await espacoAtual();
  // Filtro explícito das transações visíveis: o banco usa os índices em vez
  // de ler a tabela inteira (ver lib/transacoes-visiveis.ts).
  const filtroVisiveis = filtroTransacoesDoUsuario(supabase);
  // Se a página sair antes de usar o filtro (sessão inválida), a falha dele
  // não vira erro solto no servidor; quem usa o filtro continua recebendo o erro.
  filtroVisiveis.catch(() => undefined);

  const [
    { data: cartaoData, error: cartaoErro },
    { data: itensData, error: itensErro },
    { data: categoriasData, error: categoriasErro },
    { data: contasData, error: contasErro },
    { data: pagamentosData, error: pagamentosErro },
    { data: fornecedoresData },
  ] = await Promise.all([
    noEspacoDaConsulta(supabase
      .from("cartoes")
      .select("id, user_id, nome, cor, limite, dia_vencimento, dia_fechamento, ativo, version"), espaco)
      .eq("id", cartaoId)
      .maybeSingle(),
    fetchAllRows((from, to) => supabase
      .from("fatura_itens")
      .select("id, cartao_id, user_id, descricao, valor, data_compra, mes_fatura, parcela_atual, total_parcelas, categoria_id, pago, grupo_parcela_id, contato_id")
      .eq("cartao_id", cartaoId)
      .order("data_compra", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to)),
    noEspacoDaConsulta(supabase
      .from("categorias")
      .select("id, user_id, nome, cor, icone, tipo, ativa, version"), espaco)
      .in("tipo", ["despesa", "ambos"])
      .order("ativa", { ascending: false })
      .order("nome"),
    noEspacoDaConsulta(supabase
      .from("contas")
      .select("id, user_id, nome, cor, saldo_inicial, arquivado, compartilhado, version"), espaco)
      .eq("arquivado", false)
      .order("nome"),
    filtroVisiveis.then((filtro) => fetchAllRows((from, to) => supabase
      .from("transacoes")
      .select("id, user_id, conta_id, categoria_id, tipo, valor, descricao, data_vencimento, data_realizacao, status, version, transacao_pai_id")
      .or(filtro)
      .like("descricao", `%[PagFatura:${cartaoId}:%`)
      .order("data_realizacao", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to))),
    // Fornecedores só existem dentro de uma empresa.
    espaco.empresaId === null
      ? Promise.resolve({ data: null })
      : supabase.from("contatos").select("id, nome, tipo, arquivado").eq("empresa_id", espaco.empresaId).in("tipo", ["fornecedor", "ambos"]).order("nome"),
  ]);

  if (cartaoErro) throw new Error("Não foi possível carregar este cartão agora.");
  if (!cartaoData) notFound();
  if (itensErro || categoriasErro || contasErro || pagamentosErro) {
    throw new Error("Não foi possível carregar todos os dados desta fatura agora.");
  }

  const cartao = cartaoData as Cartao;
  const itens = (itensData ?? []) as FaturaItem[];
  const categorias = (categoriasData ?? []) as Categoria[];
  const contas = (contasData ?? []) as Conta[];
  const transacoes = (pagamentosData ?? []) as Transacao[];
  const contasPorId = new Map(contas.map((conta) => [conta.id, conta.nome]));
  const pagamentos: Array<PagamentoDaFatura & { mes: string }> = [];

  for (const transacao of transacoes) {
    const marcador = transacao.descricao.match(MARCADOR_PAGAMENTO);
    if (!marcador || Number(marcador[1]) !== cartaoId) continue;
    pagamentos.push({
      id: transacao.id,
      valor: Number(transacao.valor),
      data: transacao.data_realizacao || transacao.data_vencimento,
      conta: contasPorId.get(transacao.conta_id) ?? "Conta arquivada",
      modo: marcador[3] === "total"
        ? "Integral"
        : marcador[3] === "parcial"
          ? "Parcial"
          : "Saldo transferido",
      mes: marcador[2],
    });
  }

  return (
    <CartaoDetalheManager
      cartao={cartao}
      itens={itens}
      categorias={categorias}
      fornecedores={espaco.empresaId === null ? null : ((fornecedoresData ?? []) as FornecedorOpcao[])}
      contas={contas}
      pagamentos={pagamentos
        .filter((pagamento) => pagamento.mes === mesSelecionado)
        .map((pagamento) => ({
          id: pagamento.id,
          valor: pagamento.valor,
          data: pagamento.data,
          conta: pagamento.conta,
          modo: pagamento.modo,
        }))}
      mesSelecionado={mesSelecionado}
      abrirNovaCompra={(Array.isArray(query.novaCompra) ? query.novaCompra[0] : query.novaCompra) === "1"}
    />
  );
}
