// API completa do usuário pelo Muse: validação e tradução de cada ação (regras
// puras, sem Deno nem rede), testadas em scripts/run-muse-ingest-tests.cjs.
//
// Cada ação declara os campos que aceita; `montar` traduz o pedido para o
// formato que public.muse_executar (escritas) ou public.muse_consultar
// (leituras) espera. As cinco ações originais continuam em core.ts.
import { idempotencyUuid, mapDatabaseError, type MuseFailure, sha256Hex, todayInBrazil } from "./core.ts";

type Valores = Record<string, unknown>;
type Campo = { ler: (valor: unknown) => unknown; obrigatorio?: boolean; anulavel?: boolean };
type Campos = Record<string, Campo>;

const ERRO = Symbol("inválido");
const MAX_CENTAVOS = 99_999_999_999_999;

const fail = (status: number, code: string): MuseFailure => ({ ok: false, status, code });

// ---------------------------------------------------------------- tipos
const inteiro = (min: number, max: number): Campo => ({
  ler: (v) => (typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max ? v : ERRO),
});
const id = inteiro(1, Number.MAX_SAFE_INTEGER);
const centavos = inteiro(1, MAX_CENTAVOS);
const centavosOuZero = inteiro(0, MAX_CENTAVOS);
const booleano: Campo = { ler: (v) => (typeof v === "boolean" ? v : ERRO) };
const padrao = (regex: RegExp): Campo => ({ ler: (v) => (typeof v === "string" && regex.test(v) ? v : ERRO) });
const texto = (max: number, reservados = false): Campo => ({
  ler: (v) => {
    const limpo = typeof v === "string" ? v.trim() : "";
    return limpo && limpo.length <= max && !(reservados && /[[\]]/.test(limpo)) ? limpo : ERRO;
  },
});
const descricao = texto(100, true);
const cor = padrao(/^#[0-9A-Fa-f]{6}$/);
const mes = padrao(/^\d{4}-(0[1-9]|1[0-2])$/);
const uuid = padrao(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const data: Campo = {
  ler: (v) => {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return ERRO;
    const lida = new Date(`${v}T12:00:00Z`);
    return Number.isFinite(lida.getTime()) && lida.toISOString().slice(0, 10) === v ? v : ERRO;
  },
};
const email: Campo = {
  ler: (v) => (typeof v === "string" && v.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? v.trim().toLowerCase() : ERRO),
};
/** Opção em português → valor usado no banco. */
const opcao = (opcoes: Record<string, string>): Campo => ({
  ler: (v) => (typeof v === "string" && Object.hasOwn(opcoes, v) ? opcoes[v] : ERRO),
});
const igual = (...valores: string[]) => opcao(Object.fromEntries(valores.map((v) => [v, v])));
const ids = (max: number): Campo => ({
  ler: (v) => (Array.isArray(v) && v.length >= 1 && v.length <= max && new Set(v).size === v.length && v.every((x) => id.ler(x) !== ERRO) ? v : ERRO),
});
const objeto = (campos: Campos): Campo => ({
  ler: (v) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return ERRO;
    const lido = lerCampos(v as Valores, campos);
    return lido.ok ? lido.value : ERRO;
  },
});
const lista = (item: Campo, max: number): Campo => ({
  ler: (v) => {
    if (!Array.isArray(v) || v.length < 1 || v.length > max) return ERRO;
    const lidos = v.map(item.ler);
    return lidos.includes(ERRO) ? ERRO : lidos;
  },
});
const ob = (campo: Campo): Campo => ({ ...campo, obrigatorio: true });
/** Aceita null para limpar o campo. */
const ouNulo = (campo: Campo): Campo => ({ ...campo, anulavel: true });

function lerCampos(body: Valores, campos: Campos): { ok: true; value: Valores } | MuseFailure {
  if (Object.keys(body).some((chave) => !Object.hasOwn(campos, chave))) return fail(422, "MUSE_UNKNOWN_FIELD");
  const value: Valores = {};
  for (const [nome, campo] of Object.entries(campos)) {
    const bruto = body[nome];
    if (bruto === undefined || (bruto === null && !campo.anulavel)) {
      if (campo.obrigatorio) return fail(422, `MUSE_INVALID_${nome.toUpperCase()}`);
      continue;
    }
    const lido = bruto === null ? null : campo.ler(bruto);
    if (lido === ERRO) return fail(422, `MUSE_INVALID_${nome.toUpperCase()}`);
    value[nome] = lido;
  }
  return { ok: true, value };
}

// ------------------------------------------------------------- tradução
const reais = (v: unknown) => (v as number) / 100;

/** Copia só os campos enviados, trocando o nome e, em "*_centavos", a unidade. */
function copiar(v: Valores, nomes: Record<string, string>): Valores {
  const saida: Valores = {};
  for (const [de, para] of Object.entries(nomes)) {
    if (v[de] === undefined) continue;
    saida[para] = de.endsWith("_centavos") && v[de] !== null ? reais(v[de]) : v[de];
  }
  return saida;
}

/** Edição: um passo da RPC por campo enviado, como o site faz. */
function passosDeEdicao(v: Valores, base: Valores, nomes: Record<string, string>): Valores[] {
  return Object.entries(copiar(v, nomes)).map(([field, valor]) => ({ ...base, field, new_value: valor === null ? "clear" : valor }));
}

const FREQUENCIA = igual("unica", "parcelada", "semanal", "mensal", "anual");
const ALCANCE = opcao({ este: "one", serie: "open_series" });
const ALCANCE_EXCLUSAO = opcao({ este: "one", este_e_proximos: "current_and_future", serie: "open_series" });

const SERIE: Campos = {
  frequencia: FREQUENCIA,
  parcelas: inteiro(2, 120),
  periodicidade_parcelas: igual("semanal", "mensal", "anual"),
  valor_por_parcela: booleano,
};

/** Frequência, parcelas e situação, comuns a lançamento e transferência. */
function agenda(v: Valores): Valores | MuseFailure {
  const frequency = v.frequencia ?? "unica";
  const parcelada = frequency === "parcelada";
  if (parcelada && v.parcelas === undefined) return fail(422, "MUSE_INVALID_PARCELAS");
  if (!parcelada && (v.parcelas !== undefined || v.periodicidade_parcelas !== undefined || v.valor_por_parcela !== undefined)) {
    return fail(422, "MUSE_INSTALLMENT_FIELDS_NOT_ALLOWED");
  }
  // Série nasce sempre pendente, como no site.
  if (frequency !== "unica" && v.data_realizacao !== undefined) return fail(422, "MUSE_INVALID_DATA_REALIZACAO");
  const total = v.valor_por_parcela === true ? (v.valor_centavos as number) * (v.parcelas as number) : v.valor_centavos as number;
  if (total > MAX_CENTAVOS) return fail(422, "MUSE_INVALID_VALOR_CENTAVOS");
  return {
    value: reais(total),
    description: v.descricao,
    status: v.data_realizacao === undefined ? "pendente" : "paga",
    scheduled_date: v.data_vencimento,
    frequency,
    ...(v.data_realizacao === undefined ? {} : { realization_date: v.data_realizacao }),
    ...(parcelada ? { installments: v.parcelas } : {}),
    ...(parcelada && v.periodicidade_parcelas !== undefined && v.periodicidade_parcelas !== "mensal"
      ? { installment_frequency: v.periodicidade_parcelas } : {}),
    ...(v.valor_por_parcela === true ? { installment_value: reais(v.valor_centavos) } : {}),
  };
}
const falhou = (x: unknown): x is MuseFailure => (x as MuseFailure).ok === false;

type Contexto = { userId: string; key: string; hoje: string };
type Escrita = { campos: Campos; montar: (v: Valores, ctx: Contexto) => Valores | MuseFailure | Promise<Valores | MuseFailure> };

const porId = (campo: string, parametro?: string): Escrita => ({
  campos: { [campo]: ob(id) },
  montar: (v) => ({ id: v[campo], ...(parametro ? { passos: [{ [parametro]: v[campo] }] } : {}) }),
});

/** Edição de cadastro: ao menos um campo, um passo por campo. */
const editar = (campo: string, parametro: string, campos: Campos, nomes: Record<string, string>): Escrita => ({
  campos: { [campo]: ob(id), ...campos },
  montar: (v) => {
    const passos = passosDeEdicao(v, { [parametro]: v[campo] }, nomes);
    return passos.length ? { id: v[campo], passos } : fail(422, "MUSE_NOTHING_TO_CHANGE");
  },
});

/** Escrita direta nas colunas (contatos e empresas), com ao menos um campo na edição. */
const colunas = (campos: Campos, chave?: string): Escrita => ({
  campos: { ...(chave ? { [chave]: ob(id) } : {}), ...campos },
  montar: (v) => {
    if (!chave) return v;
    const { [chave]: alvo, ...resto } = v;
    return Object.keys(resto).length ? { id: alvo, ...resto } : fail(422, "MUSE_NOTHING_TO_CHANGE");
  },
});

const NOMES_CONTA = { nome: "name", saldo_inicial_centavos: "initial_balance", cor: "color" };
const NOMES_CATEGORIA = { nome: "name", cor: "color", icone: "icon", meta_mensal_centavos: "monthly_goal", limite_mensal_centavos: "monthly_limit" };
const NOMES_CARTAO = { nome: "name", limite_centavos: "value", cor: "color", dia_vencimento: "due_day", dia_fechamento: "closing_day" };
const NOMES_OBJETIVO = { nome: "name", meta_centavos: "target_amount", cor: "color", icone: "icon", data_prazo: "target_date" };
const dia = inteiro(1, 31);
const nome = texto(100);
const icone = texto(50);

// ---------------------------------------------------------- conciliação
const MOVIMENTO = objeto({
  data: ob(data),
  descricao: ob(texto(180)),
  tipo: ob(igual("receita", "despesa")),
  valor_centavos: ob(centavos),
  id_origem: texto(100),
  ocorrencia: inteiro(1, 5_000),
});

const normalizado = (valor: string) =>
  valor.trim().toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ");

/**
 * Impressão digital do movimento, idêntica à do site (web/src/lib/bank-statement.ts):
 * o que foi conciliado ou ignorado por aqui também aparece assim quando o mesmo
 * extrato é importado lá.
 */
export async function impressaoDoMovimento(contaId: number, movimento: Valores): Promise<string> {
  const base = `${movimento.id_origem ?? ""}|${movimento.data}|${reais(movimento.valor_centavos).toFixed(2)}|${normalizado(movimento.descricao as string)}`;
  return await sha256Hex(`finflow:v1:${contaId}:${base}|${movimento.ocorrencia ?? 1}`);
}

async function dadosDoMovimento(v: Valores): Promise<Valores> {
  const movimento = v.movimento as Valores;
  return {
    conta_id: v.conta_id,
    impressao: await impressaoDoMovimento(v.conta_id as number, movimento),
    data: movimento.data,
    tipo: movimento.tipo,
    valor: reais(movimento.valor_centavos),
  };
}

// -------------------------------------------------------------- escritas
const ESCRITAS: Record<string, Escrita> = {
  // Lançamentos
  criar_lancamento: {
    campos: {
      tipo: ob(igual("receita", "despesa")), valor_centavos: ob(centavos), descricao: ob(descricao), data_vencimento: ob(data),
      data_realizacao: data, conta_id: ob(id), categoria_id: ob(id), ...SERIE, contato_id: id, incerta: booleano,
    },
    montar: (v) => {
      const comum = agenda(v);
      if (falhou(comum)) return comum;
      if (v.incerta === true && (comum.frequency !== "unica" || comum.status === "paga")) return fail(422, "MUSE_UNCERTAIN_REQUIRES_PENDING");
      return {
        passos: [{ ...comum, type: v.tipo, account_id: v.conta_id, category_id: v.categoria_id }],
        ...copiar(v, { contato_id: "contato_id" }),
        ...(v.incerta === true ? { incerta: true } : {}),
      };
    },
  },
  editar_lancamento: {
    campos: {
      transacao_id: ob(id), alcance: ob(ALCANCE), descricao, valor_centavos: centavos, data_vencimento: data,
      conta_id: id, categoria_id: id, contato_id: ouNulo(id), incerta: booleano,
    },
    montar: (v) => {
      const passos = passosDeEdicao(v, { transaction_id: v.transacao_id, series_scope: v.alcance }, {
        descricao: "description", valor_centavos: "value", data_vencimento: "scheduled_date", conta_id: "account_id", categoria_id: "category_id",
      });
      const extras = copiar(v, { contato_id: "contato_id", incerta: "incerta" });
      if (!passos.length && !Object.keys(extras).length) return fail(422, "MUSE_NOTHING_TO_CHANGE");
      return { id: v.transacao_id, alcance: v.alcance, passos, ...extras };
    },
  },
  excluir_lancamento: {
    campos: { transacao_id: ob(id), alcance: ob(ALCANCE_EXCLUSAO) },
    montar: (v) => ({ id: v.transacao_id, alcance: v.alcance, passos: [{ transaction_id: v.transacao_id, series_scope: v.alcance }] }),
  },
  encerrar_lancamento_fixo: porId("transacao_id"),
  concluir_lancamento: {
    campos: {
      transacao_id: ob(id), data_realizacao: data, valor_esperado_centavos: centavos, valor_realizado_centavos: centavos,
      juros_centavos: centavos, desconto_centavos: centavos,
    },
    montar: (v) => {
      if (v.juros_centavos !== undefined && v.desconto_centavos !== undefined) return fail(422, "MUSE_INVALID_DESCONTO_CENTAVOS");
      return {
        id: v.transacao_id,
        ...copiar(v, {
          data_realizacao: "data_realizacao", valor_esperado_centavos: "valor_esperado", valor_realizado_centavos: "valor_realizado",
          juros_centavos: "juros", desconto_centavos: "desconto",
        }),
      };
    },
  },
  reabrir_lancamento: porId("transacao_id", "transaction_id"),
  estornar_pagamento: {
    campos: { transacao_id: ob(id), pagamento_id: ob(uuid) },
    montar: (v) => ({ id: v.transacao_id, pagamento_id: v.pagamento_id }),
  },
  transferir: {
    campos: {
      conta_origem_id: ob(id), conta_destino_id: ob(id), valor_centavos: ob(centavos), descricao: ob(descricao),
      data_vencimento: ob(data), data_realizacao: data, ...SERIE,
    },
    montar: (v) => {
      if (v.conta_origem_id === v.conta_destino_id) return fail(422, "MUSE_INVALID_CONTA_DESTINO_ID");
      const comum = agenda(v);
      return falhou(comum) ? comum : { passos: [{ ...comum, account_id: v.conta_origem_id, destination_account_id: v.conta_destino_id }] };
    },
  },

  // Cartão e fatura
  criar_fatura_parcelada: {
    campos: {
      descricao: ob(descricao), valor_centavos: ob(centavos), valor_por_parcela: booleano, parcelas: ob(inteiro(2, 48)),
      data_compra: ob(data), cartao_id: ob(id), categoria_id: ob(id), contato_id: id,
    },
    montar: (v, ctx) => {
      if ((v.data_compra as string) > ctx.hoje) return fail(422, "MUSE_FUTURE_PURCHASE_DATE");
      const total = v.valor_por_parcela === true ? (v.valor_centavos as number) * (v.parcelas as number) : v.valor_centavos as number;
      if (total > MAX_CENTAVOS) return fail(422, "MUSE_INVALID_VALOR_CENTAVOS");
      return {
        passos: [{
          card_id: v.cartao_id, category_id: v.categoria_id, description: v.descricao, value: reais(total), purchase_date: v.data_compra,
          frequency: "parcelada", installments: v.parcelas,
          ...(v.valor_por_parcela === true ? { installment_value: reais(v.valor_centavos) } : {}),
        }],
        ...copiar(v, { contato_id: "contato_id" }),
      };
    },
  },
  editar_fatura_item: {
    campos: { fatura_item_id: ob(id), alcance: ob(ALCANCE), descricao, categoria_id: id, contato_id: ouNulo(id) },
    montar: (v) => {
      const passos = passosDeEdicao(v, { purchase_id: v.fatura_item_id, series_scope: v.alcance }, { descricao: "description", categoria_id: "category_id" });
      if (!passos.length && v.contato_id === undefined) return fail(422, "MUSE_NOTHING_TO_CHANGE");
      return { id: v.fatura_item_id, alcance: v.alcance, passos, ...copiar(v, { contato_id: "contato_id" }) };
    },
  },
  excluir_fatura_item: {
    campos: { fatura_item_id: ob(id), alcance: ob(ALCANCE_EXCLUSAO) },
    montar: (v) => ({ id: v.fatura_item_id, alcance: v.alcance, passos: [{ purchase_id: v.fatura_item_id, series_scope: v.alcance }] }),
  },
  pagar_fatura: {
    campos: {
      cartao_id: ob(id), mes_fatura: ob(mes), conta_id: ob(id), valor_centavos: ob(centavos),
      restante: opcao({ total: "full", manter_aberto: "keep_open", proxima_fatura: "carry" }),
      juros_centavos: centavosOuZero, juros_percentual: { ler: (v) => (typeof v === "number" && v >= 0 && v <= 1000 ? v : ERRO) },
    },
    montar: (v) => {
      const modo = v.restante ?? "full";
      if (modo !== "carry" && (v.juros_centavos !== undefined || v.juros_percentual !== undefined)) return fail(422, "MUSE_INTEREST_NOT_ALLOWED");
      if (v.juros_centavos !== undefined && v.juros_percentual !== undefined) return fail(422, "MUSE_INVALID_JUROS_PERCENTUAL");
      return {
        passos: [{
          card_id: v.cartao_id, invoice_month: v.mes_fatura, account_id: v.conta_id, payment_amount: reais(v.valor_centavos), remainder_mode: modo,
          ...copiar(v, { juros_centavos: "interest_value", juros_percentual: "interest_percent" }),
        }],
      };
    },
  },
  estornar_fatura: porId("transacao_id", "transaction_id"),

  // Contas
  criar_conta: {
    campos: { nome: ob(nome), saldo_inicial_centavos: centavosOuZero, cor, empresa_id: id, compartilhado: booleano },
    montar: (v) => ({ passos: [copiar(v, NOMES_CONTA)], ...copiar(v, { empresa_id: "empresa_id", compartilhado: "compartilhado" }) }),
  },
  editar_conta: editar("conta_id", "account_id", { nome, saldo_inicial_centavos: centavosOuZero, cor }, NOMES_CONTA),
  arquivar_conta: porId("conta_id", "account_id"),
  reativar_conta: porId("conta_id", "account_id"),
  excluir_conta: porId("conta_id", "account_id"),

  // Categorias
  criar_categoria: {
    campos: {
      nome: ob(nome), tipo: ob(igual("receita", "despesa")), cor, icone, meta_mensal_centavos: centavos, limite_mensal_centavos: centavos, empresa_id: id,
    },
    montar: (v) => ({ passos: [{ type: v.tipo, ...copiar(v, NOMES_CATEGORIA) }], ...copiar(v, { empresa_id: "empresa_id" }) }),
  },
  editar_categoria: editar("categoria_id", "category_id", {
    nome, cor, icone, meta_mensal_centavos: ouNulo(centavos), limite_mensal_centavos: ouNulo(centavos),
  }, NOMES_CATEGORIA),
  arquivar_categoria: porId("categoria_id", "category_id"),
  reativar_categoria: porId("categoria_id", "category_id"),
  excluir_categoria: porId("categoria_id", "category_id"),

  // Cartões
  criar_cartao: {
    campos: { nome: ob(nome), limite_centavos: ob(centavos), dia_vencimento: ob(dia), dia_fechamento: ob(dia), cor, empresa_id: id },
    montar: (v) => ({ passos: [copiar(v, NOMES_CARTAO)], ...copiar(v, { empresa_id: "empresa_id" }) }),
  },
  editar_cartao: editar("cartao_id", "card_id", { nome, limite_centavos: centavos, cor, dia_vencimento: dia, dia_fechamento: dia }, NOMES_CARTAO),
  arquivar_cartao: porId("cartao_id", "card_id"),
  reativar_cartao: porId("cartao_id", "card_id"),
  excluir_cartao: porId("cartao_id", "card_id"),

  // Objetivos (caixinhas)
  criar_objetivo: {
    campos: {
      nome: ob(nome), meta_centavos: ob(centavos), saldo_inicial_centavos: centavosOuZero, cor, icone, data_prazo: data, empresa_id: id, compartilhado: booleano,
    },
    montar: (v) => ({
      passos: [copiar(v, { ...NOMES_OBJETIVO, saldo_inicial_centavos: "initial_balance" })],
      ...copiar(v, { empresa_id: "empresa_id", compartilhado: "compartilhado" }),
    }),
  },
  editar_objetivo: editar("objetivo_id", "goal_id", { nome, meta_centavos: centavos, cor, icone, data_prazo: ouNulo(data) }, NOMES_OBJETIVO),
  arquivar_objetivo: porId("objetivo_id", "goal_id"),
  reativar_objetivo: porId("objetivo_id", "goal_id"),
  excluir_objetivo: porId("objetivo_id", "goal_id"),
  // Conclusão: retrato do saldo na data (padrão: hoje, no banco). Data futura
  // é recusada aqui, antes de chegar ao banco.
  concluir_objetivo: {
    campos: { objetivo_id: ob(id), data },
    montar: (v, ctx) => {
      if (v.data !== undefined && (v.data as string) > ctx.hoje) return fail(422, "MUSE_FUTURE_COMPLETION_DATE");
      return { id: v.objetivo_id, ...copiar(v, { data: "data" }) };
    },
  },
  reabrir_objetivo: porId("objetivo_id"),
  movimentar_objetivo: {
    campos: {
      operacao: ob(opcao({ aporte: "guardar", resgate: "resgatar" })), objetivo_id: ob(id), conta_id: ob(id), valor_centavos: ob(centavos),
      descricao: ob(descricao), data: ob(data), frequencia: igual("unica", "semanal", "mensal", "anual"),
    },
    montar: (v, ctx) => {
      const frequency = v.frequencia ?? "unica";
      // Único até hoje: já feito, nasce concluído. Único no futuro: agendado,
      // nasce pendente e só move conta e objetivo ao ser concluído.
      const feito = frequency === "unica" && (v.data as string) <= ctx.hoje;
      return {
        passos: [{
          operation: v.operacao, goal_id: v.objetivo_id, account_id: v.conta_id, value: reais(v.valor_centavos), description: v.descricao, frequency,
          ...(feito ? { realization_date: v.data } : { scheduled_date: v.data }),
        }],
      };
    },
  },
  registrar_rendimento: {
    campos: { objetivo_ids: ob(ids(50)), saldo_real_centavos: ob(centavos), data },
    montar: (v) => copiar(v, { objetivo_ids: "objetivo_ids", saldo_real_centavos: "saldo_real", data: "data" }),
  },

  // Compartilhamento e espaços
  compartilhar_recurso: {
    campos: { recurso: ob(igual("conta", "objetivo")), recurso_id: ob(id), compartilhado: ob(booleano) },
    montar: (v) => ({ id: v.recurso_id, recurso: v.recurso, compartilhado: v.compartilhado }),
  },
  mover_para_espaco: {
    campos: { recurso: ob(igual("conta", "categoria", "cartao", "objetivo")), recurso_id: ob(id), empresa_id: ob(ouNulo(id)) },
    montar: (v) => ({ id: v.recurso_id, recurso: v.recurso, empresa_id: v.empresa_id }),
  },

  // Contatos e empresas
  criar_contato: colunas({
    empresa_id: ob(id), tipo: ob(igual("cliente", "fornecedor", "ambos")), nome: ob(nome), documento: texto(20), email, telefone: texto(30), observacao: texto(300),
  }),
  editar_contato: colunas({
    tipo: igual("cliente", "fornecedor", "ambos"), nome, documento: ouNulo(texto(20)), email: ouNulo(email), telefone: ouNulo(texto(30)), observacao: ouNulo(texto(300)),
  }, "contato_id"),
  arquivar_contato: porId("contato_id"),
  reativar_contato: porId("contato_id"),
  excluir_contato: porId("contato_id"),
  criar_empresa: colunas({ nome: ob(texto(80)), documento: texto(20), cor }),
  editar_empresa: colunas({ nome: texto(80), documento: ouNulo(texto(20)), cor }, "empresa_id"),
  arquivar_empresa: porId("empresa_id"),
  reativar_empresa: porId("empresa_id"),

  // Parceria
  convidar_parceiro: colunas({ email: ob(email) }),
  aceitar_convite: porId("parceria_id"),
  recusar_convite: porId("parceria_id"),
  dissolver_parceria: porId("parceria_id"),
  decidir_conta_da_parceria: {
    campos: { decisao_id: ob(id), manter: ob(booleano) },
    montar: (v) => ({ id: v.decisao_id, manter: v.manter }),
  },
  decidir_objetivo_da_parceria: {
    campos: { decisao_id: ob(id), manter: ob(booleano), saldo_centavos: centavosOuZero },
    montar: (v) => ({ id: v.decisao_id, ...copiar(v, { manter: "manter", saldo_centavos: "saldo" }) }),
  },
  confirmar_resumo_da_parceria: porId("resumo_id"),

  marcar_notificacao_lida: porId("notificacao_id"),

  // Conciliação do extrato enviado no pedido
  conciliar_lancamentos: {
    campos: { conta_id: ob(id), movimento: ob(MOVIMENTO), transacao_ids: ob(ids(50)), excesso_como_juros: booleano, conciliacao_id: id },
    montar: async (v) => {
      const varios = (v.transacao_ids as number[]).length > 1;
      if (varios && (v.conciliacao_id !== undefined || v.excesso_como_juros === true)) return fail(422, "MUSE_INVALID_TRANSACAO_IDS");
      return {
        ...await dadosDoMovimento(v),
        ...copiar(v, { transacao_ids: "transacao_ids", excesso_como_juros: "excesso_como_juros", conciliacao_id: "conciliacao_id" }),
      };
    },
  },
  conciliar_novo: {
    campos: {
      conta_id: ob(id), movimento: ob(MOVIMENTO),
      lancamentos: ob(lista(objeto({ categoria_id: ob(id), descricao: ob(descricao), valor_centavos: ob(centavos) }), 50)),
    },
    montar: async (v) => {
      const lancamentos = v.lancamentos as Valores[];
      const soma = lancamentos.reduce((total, item) => total + (item.valor_centavos as number), 0);
      if (soma !== (v.movimento as Valores).valor_centavos) return fail(422, "MUSE_TOTAL_MISMATCH");
      return {
        ...await dadosDoMovimento(v),
        lancamentos: lancamentos.map((item) => copiar(item, { categoria_id: "category_id", descricao: "description", valor_centavos: "value" })),
      };
    },
  },
  conciliar_fatura: {
    campos: { conta_id: ob(id), movimento: ob(MOVIMENTO), cartao_id: ob(id), mes_fatura: ob(mes) },
    montar: async (v) => {
      if ((v.movimento as Valores).tipo !== "despesa") return fail(422, "MUSE_INVALID_MOVIMENTO");
      return { ...await dadosDoMovimento(v), cartao_id: v.cartao_id, mes_fatura: v.mes_fatura };
    },
  },
  ignorar_movimentos: {
    campos: { conta_id: ob(id), movimentos: ob(lista(MOVIMENTO, 100)) },
    montar: async (v, ctx) => ({
      conta_id: v.conta_id,
      movimentos: await Promise.all((v.movimentos as Valores[]).map(async (movimento, indice) => ({
        fingerprint: await impressaoDoMovimento(v.conta_id as number, movimento),
        entry_date: movimento.data,
        entry_type: movimento.tipo,
        entry_amount: reais(movimento.valor_centavos),
        idempotency_key: await idempotencyUuid(ctx.userId, `${ctx.key}:${indice}`),
      }))),
    }),
  },
};

// -------------------------------------------------------------- leituras
const PAGINA: Campos = { limite: inteiro(1, 100), pagina: inteiro(1, 10_000) };
const PERIODO: Campos = { inicio: data, fim: data };
const ESPACO: Campos = { empresa_id: ouNulo(id) };
const ARQUIVADOS: Campos = { incluir_arquivados: booleano };

/** Filtros de cada consulta; `id` é o nome do filtro que vira o alvo. */
const LEITURAS: Record<string, { campos: Campos; alvo?: string }> = {
  consultar_contas: { campos: { ...ESPACO, ...ARQUIVADOS } },
  consultar_categorias: { campos: { tipo: igual("receita", "despesa"), ...ESPACO, ...ARQUIVADOS } },
  consultar_cartoes: { campos: { ...ESPACO, ...ARQUIVADOS } },
  consultar_fatura: { campos: { cartao_id: ob(id), mes_fatura: ob(mes) }, alvo: "cartao_id" },
  consultar_faturas: { campos: { cartao_id: ob(id), ...PERIODO, ...PAGINA }, alvo: "cartao_id" },
  consultar_lancamentos: {
    campos: {
      transacao_id: id, ...PERIODO, data: opcao({ vencimento: "vencimento", realizacao: "realizacao" }), status: igual("pendente", "paga"),
      tipo: igual("receita", "despesa"), natureza: igual("comum", "transferencia", "objetivo", "pagamento_fatura"),
      conta_id: id, categoria_id: id, contato_id: id, texto: texto(100), ordem: igual("asc", "desc"), ...ESPACO, ...PAGINA,
    },
    alvo: "transacao_id",
  },
  consultar_historico_pagamento: { campos: { transacao_id: ob(id) }, alvo: "transacao_id" },
  consultar_objetivos: { campos: { ...ESPACO, ...ARQUIVADOS } },
  consultar_rendimentos: { campos: { objetivo_id: id, ...PERIODO, ...PAGINA }, alvo: "objetivo_id" },
  consultar_contatos: { campos: { empresa_id: id, texto: texto(100), ...ARQUIVADOS, ...PAGINA } },
  consultar_empresas: { campos: ARQUIVADOS },
  consultar_parceria: { campos: {} },
  consultar_resumo: { campos: { inicio: ob(data), fim: ob(data), ...ESPACO } },
  consultar_notificacoes: { campos: {} },
  consultar_plano: { campos: {} },
  consultar_conciliacao: { campos: {} },
};

export const MUSE_API_WRITES = Object.keys(ESCRITAS);
export const MUSE_API_READS = Object.keys(LEITURAS);

const COMUNS = ["acao", "idempotency_key", "origem", "confirmado_pelo_usuario"];
/** Campos que o leitor do corpo deixa passar; cada ação confere os seus. */
export const MUSE_API_FIELDS = [...new Set([
  ...COMUNS,
  ...Object.values(ESCRITAS).flatMap((item) => Object.keys(item.campos)),
  ...Object.values(LEITURAS).flatMap((item) => Object.keys(item.campos)),
])];

export type MuseApiRequest =
  | { ok: true; leitura: true; consulta: string; filtros: Valores }
  | { ok: true; leitura: false; acao: string; idempotencyKey: string; dados: Valores }
  | MuseFailure;

const CHAVE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$/;

/** Valida o pedido inteiro antes de falar com o banco; null se a ação não é desta API. */
export async function readMuseApiRequest(body: Valores, userId: string, hoje = todayInBrazil()): Promise<MuseApiRequest | null> {
  const acao = typeof body.acao === "string" ? body.acao : "";

  if (Object.hasOwn(LEITURAS, acao)) {
    const { campos, alvo } = LEITURAS[acao];
    // Leitura não grava nada: dispensa confirmação e chave.
    const { acao: _acao, origem, ...filtros } = body;
    if (origem !== undefined && origem !== "muse") return fail(422, "MUSE_INVALID_ORIGIN");
    const lido = lerCampos(filtros, campos);
    if (!lido.ok) return lido;
    const { inicio, fim } = lido.value as { inicio?: string; fim?: string };
    if (inicio && fim && inicio > fim) return fail(422, "MUSE_INVALID_FIM");
    if (alvo && lido.value[alvo] !== undefined) lido.value.id = lido.value[alvo];
    return { ok: true, leitura: true, consulta: acao.slice("consultar_".length), filtros: lido.value };
  }

  if (!Object.hasOwn(ESCRITAS, acao)) return null;
  const { acao: _acao, idempotency_key: key, origem, confirmado_pelo_usuario: confirmado, ...resto } = body;
  // Sem confirmação explícita do dono, nada é gravado.
  if (confirmado !== true) return fail(403, "MUSE_CONFIRMATION_REQUIRED");
  if (origem !== "muse") return fail(422, "MUSE_INVALID_ORIGIN");
  if (typeof key !== "string" || !CHAVE.test(key)) return fail(422, "MUSE_INVALID_IDEMPOTENCY_KEY");
  const lido = lerCampos(resto, ESCRITAS[acao].campos);
  if (!lido.ok) return lido;
  const dados = await ESCRITAS[acao].montar(lido.value, { userId, key, hoje });
  if (falhou(dados)) return dados;
  return { ok: true, leitura: false, acao, idempotencyKey: key, dados };
}

// -------------------------------------------------------------- resposta
const NOMES_RESPOSTA: Record<string, string> = {
  id: "id", transaction_id: "transacao_id", transaction_ids: "transacao_ids", purchase_id: "fatura_item_id", purchase_ids: "fatura_item_ids",
  group_id: "grupo_parcela_id", first_invoice: "primeiro_mes_fatura", invoice_month: "mes_fatura", occurrences: "quantidade_itens",
  updated_count: "itens_alterados", deleted_count: "itens_removidos", deleted: "excluido", archived: "arquivado", reactivated: "reativado",
  payment_transaction_id: "pagamento_transacao_id", payment_id: "pagamento_id", card_id: "cartao_id", goal_id: "objetivo_id", goal_ids: "objetivo_ids",
  remaining_transaction_id: "transacao_restante_id", shared: "compartilhado", status: "status", conciliacao_id: "conciliacao_id",
  requested_count: "movimentos_enviados", inserted_count: "movimentos_ignorados", concluido_em: "concluido_em", valor_concluido: "valor_concluido_centavos",
  paid: "pago_centavos", remaining: "restante_centavos", interest: "juros_centavos", realized_value: "pago_centavos", remaining_value: "restante_centavos",
};

/** Só os campos conhecidos saem na resposta; valores em centavos. */
export function museApiResult(resultado: Valores): Valores {
  const saida: Valores = {};
  for (const [de, para] of Object.entries(NOMES_RESPOSTA)) {
    const valor = resultado[de];
    if (valor === undefined || valor === null) continue;
    saida[para] = para.endsWith("_centavos") ? Math.round(Number(valor) * 100) : valor;
  }
  return saida;
}

// ----------------------------------------------------------------- erros
const ERROS: [RegExp, number, string][] = [
  [/IDEMPOTENCY_CONFLICT/, 409, "MUSE_IDEMPOTENCY_CONFLICT"],
  [/FINFLOW_TETO_SEGURANCA|FINFLOW_EMPRESAS_LIMITE|FINFLOW_SHARED_LINK_LIMIT|RATE_LIMITED|AI_SAFETY_LIMIT_REACHED|AI_PLAN_RESOURCE_LIMIT|AI_DAILY_QUOTA_EXCEEDED|plan limit reached/i, 429, "MUSE_LIMIT_REACHED"],
  [/MUSE_PLAN_REQUIRED|AI_ANALYTICS_PLAN_REQUIRED|FINFLOW_SUBSCRIPTION_REQUIRED/, 403, "MUSE_PLAN_REQUIRED"],
  [/FINFLOW_PROFILE_REQUIRED|MUSE_USER_NOT_FOUND/, 403, "MUSE_ACCOUNT_NOT_READY"],
  [/MUSE_(?:CONTACT|COMPANY|PARTNERSHIP|NOTIFICATION|RESOURCE|INVOICE_ITEM|CARD)_NOT_FOUND/, 404, "$&"],
  [/AI_CARD_PURCHASE_NOT_FOUND|FINFLOW_COMPRA_INVALIDA/, 404, "MUSE_INVOICE_ITEM_NOT_FOUND"],
  [/(?:^|[^A-Z_])TRANSACTION_NOT_FOUND|AI_PAYMENT_TRANSACTION_NOT_FOUND|AI_NOT_AN_INVOICE_PAYMENT/, 404, "MUSE_TRANSACTION_NOT_FOUND"],
  [/FINFLOW_RECURSO_NAO_ENCONTRADO|(?:^|[^A-Z_])RESOURCE_NOT_FOUND/, 404, "MUSE_RESOURCE_NOT_FOUND"],
  [/AI_GOAL_NOT_FOUND|FINFLOW_GOAL_REFERENCE_INVALID|FINFLOW_GOAL_NOT_FOUND/, 403, "MUSE_GOAL_NOT_ALLOWED"],
  [/FINFLOW_GOAL_ARCHIVED/, 422, "MUSE_GOAL_ARCHIVED"],
  [/FINFLOW_GOAL_ALREADY_COMPLETED/, 422, "MUSE_GOAL_ALREADY_COMPLETED"],
  [/FINFLOW_GOAL_NOT_COMPLETED/, 422, "MUSE_GOAL_NOT_COMPLETED"],
  [/FINFLOW_GOAL_FUTURE_DATE/, 422, "MUSE_FUTURE_COMPLETION_DATE"],
  [/RECONCILIATION_ACCOUNT_DENIED/, 403, "MUSE_ACCOUNT_NOT_ALLOWED"],
  [/FINFLOW_EMPRESA_INVALIDA|FINFLOW_EMPRESAS_NAO_LIBERADAS/, 403, "MUSE_COMPANY_NOT_ALLOWED"],
  [/FINFLOW_CONTATO_INVALIDO/, 403, "MUSE_CONTACT_NOT_ALLOWED"],
  [/finflow_invitee_not_found/i, 422, "MUSE_INVITEE_NOT_FOUND"],
  [/AI_USE_INVOICE_REVERSAL|MUSE_USE_INVOICE_REVERSAL|AI_INVOICE_PAYMENT_ITEM_REQUIRES_REVERSAL/, 422, "MUSE_USE_INVOICE_REVERSAL"],
  [/TRANSACTION_ALREADY_COMPLETED/, 422, "MUSE_TRANSACTION_ALREADY_COMPLETED"],
  [/TRANSACTION_NOT_COMPLETED/, 422, "MUSE_TRANSACTION_NOT_COMPLETED"],
  [/TRANSACTION_VALUE_CHANGED/, 422, "MUSE_TRANSACTION_VALUE_CHANGED"],
  [/TRANSACTION_REALIZED_VALUE_TOO_HIGH|AI_INVALID_REALIZED_VALUE/, 422, "MUSE_VALUE_TOO_HIGH"],
  [/ADJUSTMENT_NOT_ALLOWED/, 422, "MUSE_ADJUSTMENT_NOT_ALLOWED"],
  [/PARTIAL_NOT_SUPPORTED|AI_INTERNAL_TRANSACTION_REQUIRES_FULL_VALUE/, 422, "MUSE_PARTIAL_NOT_SUPPORTED"],
  [/PAYMENT_LEDGER|TRANSACTION_HAS_PAYMENT_HISTORY|TRANSACTION_PAYMENT_NOT_LATEST/, 422, "MUSE_REVERSE_PAYMENTS_FIRST"],
  [/MUSE_PAYMENT_CHILD|TRANSACTION_PAYMENT_CHILD/, 422, "MUSE_USE_MAIN_TRANSACTION"],
  [/AI_INVOICE_ALREADY_SETTLED/, 422, "MUSE_INVOICE_ALREADY_PAID"],
  [/AI_PAYMENT_ABOVE_INVOICE|AI_TOTAL_PAYMENT_MISMATCH|AI_PARTIAL_PAYMENT_MISMATCH|RECONCILIATION_INVOICE_AMOUNT_MISMATCH/, 422, "MUSE_PAYMENT_VALUE_MISMATCH"],
  [/AI_CARD_PURCHASE_ALREADY_PAID|FINANCE_INVOICE_PAID/, 422, "MUSE_INVOICE_ITEM_PAID"],
  [/AI_INSUFFICIENT_GOAL_BALANCE/, 422, "MUSE_INSUFFICIENT_GOAL_BALANCE"],
  [/FINFLOW_CONTATO_TIPO|FINFLOW_CONTATO_SO_RECEITA_DESPESA/, 422, "MUSE_CONTACT_TYPE_MISMATCH"],
  [/FINFLOW_ESPACO_COM_LANCAMENTOS/, 422, "MUSE_SPACE_HAS_ENTRIES"],
  [/FINFLOW_EMPRESA_SEM_COMPARTILHAMENTO/, 422, "MUSE_COMPANY_NOT_SHAREABLE"],
  [/EXACTLY_ONE_ACCEPTED_PARTNERSHIP_REQUIRED|AI_PARTNERSHIP_NOT_FOUND/, 422, "MUSE_PARTNERSHIP_REQUIRED"],
  [/FINFLOW_PARTNERSHIP_ALREADY_ACTIVE|MUSE_PARTNERSHIP_EXISTS/, 422, "MUSE_PARTNERSHIP_EXISTS"],
  [/FINFLOW_YIELD_|FINFLOW_INVALID_YIELD/, 422, "MUSE_INVALID_YIELD"],
  [/RECONCILIATION_(?:TRANSACTION|INVOICE|PARTIAL|TRANSFER_SIDE)[A-Z_]*/, 422, "MUSE_RECONCILIATION_UNAVAILABLE"],
  [/RECONCILIATION_[A-Z_]*(?:MISMATCH|EXCEEDS|EXCESS|EXACT)[A-Z_]*/, 422, "MUSE_RECONCILIATION_VALUE_MISMATCH"],
  [/MUSE_(?:TRANSACTION_VALUE_CHANGED|CONTACT_TYPE_IN_USE|CONTACT_IN_USE|UNCERTAIN_REQUIRES_PENDING)/, 422, "$&"],
];

/** Traduz o erro do banco em status HTTP, sem expor detalhes internos. */
export function mapApiError(message: string, sqlState = ""): MuseFailure {
  for (const [padraoDoErro, status, code] of ERROS) {
    const achado = padraoDoErro.exec(message ?? "");
    if (achado) return fail(status, code === "$&" ? achado[0] : code);
  }
  const conhecido = mapDatabaseError(message);
  if (conhecido.status < 500) return conhecido.code === "MUSE_INVALID_TRANSACTION" ? fail(422, "MUSE_OPERATION_REJECTED") : conhecido;
  // Regra de negócio ou restrição do banco sem tradução própria: recusa, não falha.
  if (sqlState === "42501") return fail(403, "MUSE_NOT_ALLOWED");
  if (sqlState === "P0001" || sqlState === "P0002" || /^(?:22|23)/.test(sqlState)) return fail(422, "MUSE_OPERATION_REJECTED");
  return conhecido;
}
