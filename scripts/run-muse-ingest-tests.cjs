// Testes da ingestão do Muse (supabase/functions/muse-ingest): validação do
// payload, token por hash, chave de idempotência, payload da RPC canônica e
// tradução dos erros do banco em HTTP. A parte do banco (conta de outra
// pessoa, categoria, replay e conflito) está em supabase/tests/ingestao_muse.test.sql.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const equal = (actual, expected, message) => assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "finflow-muse-"));
const modulePath = path.join(tempDir, "core.cjs");
fs.writeFileSync(modulePath, ts.transpileModule(read("supabase/functions/muse-ingest/core.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText);
const core = require(modulePath);
fs.writeFileSync(path.join(tempDir, "api.cjs"), ts.transpileModule(read("supabase/functions/muse-ingest/api.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText.replace('require("./core.ts")', 'require("./core.cjs")'));
const api = require(path.join(tempDir, "api.cjs"));

const userId = "f0000000-0000-4000-8000-0000000000aa";
const base = {
  idempotency_key: "muse-2026-12-06-0f1e2d3c",
  tipo: "despesa",
  valor_centavos: 2490,
  data_vencimento: "2026-12-06",
  data_realizacao: "2026-12-06",
  descricao: "Crunchyroll",
  conta_id: 12,
  categoria_id: 34,
  incerta: false,
  origem: "muse",
  confirmado_pelo_usuario: true,
};

/** API completa (api.ts): os exemplos da documentação são os pedidos dos testes. */
async function testarApiCompleta(index) {
  const doc = read("docs/INTEGRACAO_MUSE.md");
  const secao = doc.slice(doc.indexOf("## API completa"), doc.indexOf("## Teste com curl"));
  const matriz = secao.slice(secao.indexOf("### Matriz de funções"), secao.indexOf("### Consultas"));
  const exemplos = [...secao.matchAll(/```json\n([\s\S]*?)```/g)].map((bloco) => JSON.parse(bloco[1]));
  const pgtap = read("supabase/tests/muse_api_completa.test.sql");
  const hoje = "2027-12-31";
  const ler = (body, dia = hoje) => api.readMuseApiRequest(body, userId, dia);
  const recusa = async (body, status, code, label) => {
    const lido = await ler(body);
    assert(lido && !lido.ok && lido.status === status && lido.code === code, `${label}: esperado ${status} ${code}, veio ${JSON.stringify(lido)}`);
  };
  const exemplo = (acao) => exemplos.find((item) => item.acao === acao);

  for (const acao of [...api.MUSE_API_READS, ...api.MUSE_API_WRITES]) {
    const body = exemplo(acao);
    assert(body, `${acao} tem exemplo na documentação`);
    assert(matriz.includes(`\`${acao}\``), `${acao} está na matriz`);
    const noBanco = acao.startsWith("consultar_") ? `, '${acao.slice(10)}'` : `, '${acao}', `;
    assert(pgtap.includes(noBanco), `${acao} tem teste no banco`);
    await recusa({ ...body, campo_estranho: 1 }, 422, "MUSE_UNKNOWN_FIELD", `${acao} com campo desconhecido`);
  }
  for (const body of exemplos) {
    const lido = await ler(body);
    assert(lido && lido.ok, `exemplo de ${body.acao} precisa passar: ${JSON.stringify(lido)}`);
    assert(Object.keys(body).every((campo) => api.MUSE_API_FIELDS.includes(campo)), `o leitor do corpo deixa passar os campos de ${body.acao}`);
    equal(lido, await ler(body), `${body.acao} é estável (mesmo pedido, mesmo recibo)`);
  }
  for (const acao of api.MUSE_API_WRITES) {
    const body = exemplo(acao);
    await recusa({ ...body, confirmado_pelo_usuario: false }, 403, "MUSE_CONFIRMATION_REQUIRED", `${acao} sem confirmação`);
    await recusa({ ...body, origem: "outro" }, 422, "MUSE_INVALID_ORIGIN", `${acao} com outra origem`);
    await recusa({ ...body, idempotency_key: "x" }, 422, "MUSE_INVALID_IDEMPOTENCY_KEY", `${acao} com chave curta`);
    for (const campo of Object.keys(body).filter((nome) => nome.endsWith("_id"))) {
      if (body[campo] !== null) await recusa({ ...body, [campo]: "1 or 1=1" }, 422, `MUSE_INVALID_${campo.toUpperCase()}`, `${acao} com ${campo} inválido`);
    }
  }
  equal(await ler({ ...base }), null, "pedido original segue para core.ts");
  for (const acao of ["criar", "excluir", "criar_fatura_item", "criar_fatura_fixa", "encerrar_fatura_fixa", "toString", "__proto__", 1]) {
    equal(await ler({ acao }), null, `${acao} não é da API nova`);
  }

  // Tradução para as RPCs, nos casos que movem dinheiro.
  const dados = async (acao, patch = {}) => (await ler({ ...exemplo(acao), ...patch })).dados;
  equal(await dados("criar_lancamento"), { passos: [{ value: 1500, description: "Aluguel", status: "pendente", scheduled_date: "2027-01-05", frequency: "mensal", type: "despesa", account_id: 12, category_id: 34 }] }, "lançamento fixo");
  equal((await dados("criar_lancamento", { frequencia: "parcelada", parcelas: 3, valor_centavos: 3333, valor_por_parcela: true, periodicidade_parcelas: "semanal" })).passos[0],
    { value: 99.99, description: "Aluguel", status: "pendente", scheduled_date: "2027-01-05", frequency: "parcelada", installments: 3, installment_frequency: "semanal", installment_value: 33.33, type: "despesa", account_id: 12, category_id: 34 }, "valor por parcela vira total");
  equal(await dados("concluir_lancamento"), { id: 910, data_realizacao: "2027-01-10", valor_esperado: 300 }, "marcar como recebida");
  equal(await dados("pagar_fatura"), { passos: [{ card_id: 4, invoice_month: "2027-01", account_id: 12, payment_amount: 110, remainder_mode: "full" }] }, "pagar fatura");
  equal(await dados("estornar_fatura"), { id: 950, passos: [{ transaction_id: 950 }] }, "estornar fatura");
  equal((await dados("transferir")).passos[0], { value: 500, description: "Reserva", status: "paga", scheduled_date: "2027-01-12", frequency: "unica", realization_date: "2027-01-12", account_id: 12, destination_account_id: 15 }, "transferência concluída");
  equal(await dados("editar_categoria"), { id: 120, passos: [{ category_id: 120, field: "monthly_limit", new_value: "clear" }] }, "null limpa o limite");
  equal((await dados("movimentar_objetivo")).passos[0], { operation: "guardar", goal_id: 7, account_id: 12, value: 200, description: "Aporte", frequency: "unica", realization_date: "2027-01-03" }, "aporte");
  // Único no futuro fica agendado (pendente); hoje ou antes, concluído.
  const agendado = exemplos.find((item) => item.acao === "movimentar_objetivo" && item.data > hoje);
  assert(agendado, "a documentação tem exemplo de aporte agendado");
  equal((await ler(agendado)).dados, { passos: [{ operation: "guardar", goal_id: 9, account_id: 12, value: 1110, description: "Férias", frequency: "unica", scheduled_date: "2028-03-10" }] }, "aporte agendado");
  equal((await ler({ ...agendado, operacao: "resgate" })).dados.passos[0].operation, "resgatar", "resgate agendado");
  equal((await ler(agendado, "2028-03-10")).dados.passos[0].realization_date, "2028-03-10", "no próprio dia, já feito");
  equal((await ler(agendado, "2028-03-09")).dados.passos[0].scheduled_date, "2028-03-10", "na véspera, agendado");
  equal((await ler({ ...agendado, frequencia: "mensal" })).dados.passos[0].scheduled_date, "2028-03-10", "fixo continua agendado");
  await recusa({ ...agendado, confirmado_pelo_usuario: false }, 403, "MUSE_CONFIRMATION_REQUIRED", "agendado sem confirmação");
  await recusa({ ...agendado, data_realizacao: "2028-03-10" }, 422, "MUSE_UNKNOWN_FIELD", "agendado com campo desconhecido");
  assert(!api.MUSE_API_READS.includes("movimentar_objetivo"), "token só consultar não movimenta objetivo");
  equal(api.museApiResult({ transaction_id: 5, goal_id: 9, status: "pendente" }), { transacao_id: 5, objetivo_id: 9, status: "pendente" }, "resposta diz se ficou pendente");
  // Objetivo concluído: retrato do saldo na data (padrão hoje, no banco); reabrir só explícito.
  const conclusoes = exemplos.filter((item) => item.acao === "concluir_objetivo");
  const semData = conclusoes.find((item) => item.data === undefined);
  const comData = conclusoes.find((item) => item.data !== undefined);
  assert(semData && comData, "a documentação tem conclusão com e sem data");
  equal((await ler(semData)).dados, { id: 9 }, "concluir sem data deixa o banco usar hoje");
  equal((await ler(comData)).dados, { id: 7, data: "2027-01-15" }, "concluir com data");
  equal((await ler({ ...semData, data: "2027-01-20" }, "2027-01-20")).dados, { id: 9, data: "2027-01-20" }, "concluir no próprio dia");
  await recusa({ ...semData, data: "2028-01-01" }, 422, "MUSE_FUTURE_COMPLETION_DATE", "conclusão com data futura");
  equal((await ler({ ...semData, data: "2027-01-21" }, "2027-01-20")).code, "MUSE_FUTURE_COMPLETION_DATE", "futura conferida com o dia de Brasília");
  await recusa({ ...semData, data: "2027-02-30" }, 422, "MUSE_INVALID_DATA", "conclusão com data impossível");
  await recusa({ ...semData, objetivo_id: undefined }, 422, "MUSE_INVALID_OBJETIVO_ID", "conclusão sem objetivo");
  await recusa({ ...semData, confirmado_pelo_usuario: undefined }, 403, "MUSE_CONFIRMATION_REQUIRED", "conclusão sem confirmação");
  await recusa({ ...semData, valor_concluido_centavos: 1 }, 422, "MUSE_UNKNOWN_FIELD", "o valor concluído não vem do cliente");
  await recusa({ ...semData, status: "concluido" }, 422, "MUSE_UNKNOWN_FIELD", "o status não vem do cliente");
  equal(await dados("reabrir_objetivo"), { id: 9 }, "reabrir objetivo");
  await recusa({ ...exemplo("reabrir_objetivo"), confirmado_pelo_usuario: false }, 403, "MUSE_CONFIRMATION_REQUIRED", "reabrir sem confirmação");
  await recusa({ ...exemplo("reabrir_objetivo"), data: "2027-01-20" }, 422, "MUSE_UNKNOWN_FIELD", "reabrir não leva data");
  for (const acao of ["concluir_objetivo", "reabrir_objetivo"]) assert(!api.MUSE_API_READS.includes(acao), `token só consultar não faz ${acao}`);
  equal(api.museApiResult({ goal_id: 9, status: "concluido", concluido_em: "2027-01-20", valor_concluido: 10726.53, user_id: "x" }),
    { objetivo_id: 9, status: "concluido", concluido_em: "2027-01-20", valor_concluido_centavos: 1072653 }, "resposta da conclusão em centavos");
  equal(api.museApiResult({ goal_id: 9, status: "ativo", concluido_em: null, valor_concluido: null }), { objetivo_id: 9, status: "ativo" }, "resposta da reabertura");
  equal(api.museApiResult({ goal_id: 9, status: "concluido", concluido_em: "2027-01-20", valor_concluido: 0 }).valor_concluido_centavos, 0, "concluído com saldo zero");
  equal(await dados("excluir_lancamento"), { id: 902, alcance: "current_and_future", passos: [{ transaction_id: 902, series_scope: "current_and_future" }] }, "excluir este e os próximos");

  // Validação específica.
  const ruim = (acao, patch, code, status = 422) => recusa({ ...exemplo(acao), ...patch }, status, code, `${acao} ${JSON.stringify(patch)}`);
  await ruim("criar_lancamento", { valor_centavos: 10.5 }, "MUSE_INVALID_VALOR_CENTAVOS");
  await ruim("criar_lancamento", { data_vencimento: "2027-02-30" }, "MUSE_INVALID_DATA_VENCIMENTO");
  await ruim("criar_lancamento", { descricao: "x [Serie:1]" }, "MUSE_INVALID_DESCRICAO");
  await ruim("criar_lancamento", { data_realizacao: "2027-01-05" }, "MUSE_INVALID_DATA_REALIZACAO");
  await ruim("criar_lancamento", { parcelas: 3 }, "MUSE_INSTALLMENT_FIELDS_NOT_ALLOWED");
  await ruim("criar_lancamento", { frequencia: "parcelada" }, "MUSE_INVALID_PARCELAS");
  await ruim("criar_lancamento", { incerta: true }, "MUSE_UNCERTAIN_REQUIRES_PENDING");
  await ruim("editar_lancamento", { valor_centavos: undefined, contato_id: undefined }, "MUSE_NOTHING_TO_CHANGE");
  await ruim("editar_lancamento", { alcance: "todas" }, "MUSE_INVALID_ALCANCE");
  await ruim("concluir_lancamento", { juros_centavos: 1, desconto_centavos: 1 }, "MUSE_INVALID_DESCONTO_CENTAVOS");
  await ruim("transferir", { conta_destino_id: 12 }, "MUSE_INVALID_CONTA_DESTINO_ID");
  await ruim("pagar_fatura", { mes_fatura: "2027-13" }, "MUSE_INVALID_MES_FATURA");
  await ruim("pagar_fatura", { juros_centavos: 1 }, "MUSE_INTEREST_NOT_ALLOWED");
  await ruim("conciliar_novo", { lancamentos: [{ categoria_id: 34, descricao: "Só parte", valor_centavos: 1 }] }, "MUSE_TOTAL_MISMATCH");
  await ruim("conciliar_lancamentos", { transacao_ids: [1, 1] }, "MUSE_INVALID_TRANSACAO_IDS");
  await ruim("conciliar_lancamentos", { movimento: { data: "2027-01-10" } }, "MUSE_INVALID_MOVIMENTO");
  await ruim("mover_para_espaco", { empresa_id: undefined }, "MUSE_INVALID_EMPRESA_ID");
  await ruim("convidar_parceiro", { email: "sem-arroba" }, "MUSE_INVALID_EMAIL");
  await ruim("consultar_lancamentos", { limite: 101 }, "MUSE_INVALID_LIMITE");
  await ruim("consultar_resumo", { fim: "2026-01-01" }, "MUSE_INVALID_FIM");
  const futura = await ler(exemplo("criar_fatura_parcelada"), "2026-12-14");
  equal(futura.code, "MUSE_FUTURE_PURCHASE_DATE", "compra parcelada com data futura");

  // A impressão do movimento é a mesma do site, para o extrato importado lá.
  const extratoPath = path.join(tempDir, "bank-statement.cjs");
  fs.writeFileSync(extratoPath, ts.transpileModule(read("web/src/lib/bank-statement.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText);
  const site = require(extratoPath);
  const linhas = site.parseBankStatement("extrato.csv", "data,descricao,valor,id\n10/01/2027,Padaria São-João  _Ltda,-12.50,abc\n10/01/2027,Padaria São-João  _Ltda,-12.50,abc");
  for (const [indice, linha] of linhas.entries()) {
    equal(await api.impressaoDoMovimento(12, { data: "2027-01-10", descricao: "Padaria São-João  _Ltda", tipo: "despesa", valor_centavos: 1250, id_origem: "abc", ocorrencia: indice + 1 }),
      await site.statementFingerprint(12, linha), `impressão igual à do site (linha ${indice + 1})`);
  }

  // Resposta e erros.
  equal(api.museApiResult({ transaction_id: 1, realized_value: 12.34, remaining_value: 0, transaction_user_id: "x", series_id: "y" }),
    { transacao_id: 1, pago_centavos: 1234, restante_centavos: 0 }, "a resposta só traz campos conhecidos");
  const erros = [
    ["OFFLINE_IDEMPOTENCY_CONFLICT", "P0001", 409, "MUSE_IDEMPOTENCY_CONFLICT"], ["OFFLINE_RATE_LIMITED", "P0001", 429, "MUSE_LIMIT_REACHED"],
    ["FINFLOW_TETO_SEGURANCA:contas", "P0001", 429, "MUSE_LIMIT_REACHED"], ["plan limit reached", "P0001", 429, "MUSE_LIMIT_REACHED"],
    ["AI_ACCOUNT_NOT_FOUND", "P0001", 403, "MUSE_ACCOUNT_NOT_ALLOWED"], ["AI_CARD_NOT_FOUND", "P0001", 403, "MUSE_CARD_NOT_ALLOWED"],
    ["MUSE_CARD_NOT_FOUND", "P0001", 404, "MUSE_CARD_NOT_FOUND"], ["MUSE_TRANSACTION_NOT_FOUND", "P0001", 404, "MUSE_TRANSACTION_NOT_FOUND"],
    ["AI_CARD_PURCHASE_NOT_FOUND", "P0001", 404, "MUSE_INVOICE_ITEM_NOT_FOUND"], ["MUSE_USE_INVOICE_REVERSAL", "P0001", 422, "MUSE_USE_INVOICE_REVERSAL"],
    ["RECONCILIATION_MULTIPLE_TOTAL_MISMATCH", "P0001", 422, "MUSE_RECONCILIATION_VALUE_MISMATCH"], ["RECONCILIATION_ACCOUNT_DENIED", "42501", 403, "MUSE_ACCOUNT_NOT_ALLOWED"],
    ["new row violates row-level security policy for table \"parcerias\"", "42501", 403, "MUSE_NOT_ALLOWED"],
    ["FINFLOW_GOAL_NOT_FOUND", "P0001", 403, "MUSE_GOAL_NOT_ALLOWED"], ["FINFLOW_GOAL_ARCHIVED", "P0001", 422, "MUSE_GOAL_ARCHIVED"],
    ["FINFLOW_GOAL_ALREADY_COMPLETED", "P0001", 422, "MUSE_GOAL_ALREADY_COMPLETED"], ["FINFLOW_GOAL_NOT_COMPLETED", "P0001", 422, "MUSE_GOAL_NOT_COMPLETED"],
    ["FINFLOW_GOAL_FUTURE_DATE", "P0001", 422, "MUSE_FUTURE_COMPLETION_DATE"], ["FINFLOW_GOAL_COMPLETION_RPC_REQUIRED", "P0001", 422, "MUSE_OPERATION_REJECTED"],
    ["AI_CODIGO_SEM_TRADUCAO", "P0001", 422, "MUSE_OPERATION_REJECTED"], ["connection lost at 10.0.0.1", "08006", 500, "MUSE_INTERNAL_ERROR"],
  ];
  for (const [mensagem, estado, status, code] of erros) equal(api.mapApiError(mensagem, estado), { ok: false, status, code }, `erro ${mensagem}`);

  // Garantias do código e da migration.
  const codigo = index + read("supabase/functions/muse-ingest/api.ts");
  assert(!/\.from\(/.test(codigo), "nada de acesso direto a tabelas na função");
  const sql = read("supabase/migrations/20261216120000_muse_api_completa.sql");
  for (const funcao of ["muse_executar", "muse_consultar", "muse_assumir_usuario", "muse_recibo_abrir", "muse_recibo_fechar"]) {
    assert(new RegExp(`REVOKE ALL ON FUNCTION "public"\\."${funcao}"[^;]*FROM PUBLIC, "anon", "authenticated"`).test(sql), `${funcao} fechada ao público`);
    assert(new RegExp(`GRANT EXECUTE ON FUNCTION "public"\\."${funcao}"[^;]*TO "service_role"`).test(sql), `só o service_role chama ${funcao}`);
  }
  for (const funcao of ["muse_executar", "muse_consultar"]) {
    assert(new RegExp(`FUNCTION "public"\\."${funcao}"\\([^\\n]*\\n\\s+LANGUAGE "plpgsql" SECURITY INVOKER`).test(sql), `${funcao} roda com o RLS do usuário`);
  }
  assert(sql.includes("-- Reverter:"), "migration da API com Reverter");
}

/** Tela "Conectar o Muse": texto colado no Muse, token do banco e permissão. */
function testarConexao(index) {
  const texto = read("lib/muse-conexao.ts");
  equal(texto, read("web/src/lib/muse-conexao.ts"), "app e site usam o mesmo texto de conexão");
  const conexaoPath = path.join(tempDir, "conexao.cjs");
  fs.writeFileSync(conexaoPath, ts.transpileModule(texto, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
  const { textoDeConexao, mensagemErroMuse } = require(conexaoPath);
  const token = `ffm_${crypto.randomBytes(32).toString("base64url")}`;
  assert(core.isMuseConnectionToken(token), "token da tela é reconhecido");
  for (const outro of ["", "ffm_curto", token.slice(4), `${token}x`, `${token} `]) assert(!core.isMuseConnectionToken(outro), `token fora do formato: ${outro}`);
  const completo = textoDeConexao("https://exemplo.supabase.co/", "completa");
  assert(completo.includes("https://exemplo.supabase.co/functions/v1/muse-ingest\n") && !completo.includes("ffm_") && completo.includes("campo seguro"), "texto traz o endereço e nunca a chave");
  assert(completo.includes("confirmado_pelo_usuario") && !textoDeConexao("https://x", "leitura").includes("confirmado_pelo_usuario"), "só o acesso completo fala em gravar");
  assert(mensagemErroMuse("AUTH_STEP_UP_REQUIRED").includes("senha"), "erro de senha expirada");
  // Permissão de leitura barra qualquer escrita, antiga ou nova, antes da validação.
  const trava = index.indexOf('"MUSE_READ_ONLY_TOKEN"');
  assert(trava > 0 && trava < index.indexOf("readMuseApiRequest(body") && trava < index.indexOf("museAction(body)"), "token de leitura não chega às escritas");
  assert(api.MUSE_API_READS.every((acao) => acao.startsWith("consultar_")), "leituras são só consultas");
  const sql = read("supabase/migrations/20261217120000_conexoes_do_muse.sql");
  assert(/REVOKE ALL ON FUNCTION "public"\."muse_autenticar"[^;]*FROM PUBLIC, "anon", "authenticated"/.test(sql), "só o service_role confere tokens");
  assert(sql.includes("AUTH_STEP_UP_REQUIRED") && sql.includes("-- Reverter:"), "login recente e Reverter na migration");
}

(async () => {
  // Validação.
  const ok = core.validateMusePayload(base);
  assert(ok.ok, "payload válido precisa passar");
  equal(core.rpcPayload(ok.value), {
    type: "despesa", value: 24.9, description: "Crunchyroll", status: "paga", scheduled_date: "2026-12-06",
    realization_date: "2026-12-06", account_id: 12, category_id: 34, frequency: "unica",
  }, "payload da RPC (despesa paga)");
  const receita = core.validateMusePayload({ ...base, tipo: "receita", data_realizacao: null, incerta: true });
  assert(receita.ok, "receita pendente incerta precisa passar");
  equal(core.rpcPayload(receita.value).status, "pendente", "sem data de realização fica pendente");
  equal(core.rpcPayload(receita.value).realization_date, undefined, "pendente não manda realization_date");

  const recusa = (patch, status, code, label) => {
    const result = core.validateMusePayload({ ...base, ...patch });
    assert(!result.ok && result.status === status && result.code === code, `${label}: esperado ${status} ${code}, veio ${JSON.stringify(result)}`);
  };
  recusa({ confirmado_pelo_usuario: false }, 403, "MUSE_CONFIRMATION_REQUIRED", "sem confirmação");
  recusa({ confirmado_pelo_usuario: "true" }, 403, "MUSE_CONFIRMATION_REQUIRED", "confirmação como texto");
  recusa({ valor_centavos: 0 }, 422, "MUSE_INVALID_VALUE", "valor zero");
  recusa({ valor_centavos: -100 }, 422, "MUSE_INVALID_VALUE", "valor negativo");
  recusa({ valor_centavos: 10.5 }, 422, "MUSE_INVALID_VALUE", "valor não inteiro");
  recusa({ tipo: "transferencia" }, 422, "MUSE_INVALID_TYPE", "transferência não entra");
  recusa({ data_vencimento: "2026-02-30" }, 422, "MUSE_INVALID_DUE_DATE", "data impossível");
  recusa({ descricao: "   " }, 422, "MUSE_INVALID_DESCRIPTION", "descrição vazia");
  recusa({ descricao: "x".repeat(201) }, 422, "MUSE_INVALID_DESCRIPTION", "descrição longa");
  recusa({ descricao: "Teste [Transf.]" }, 422, "MUSE_INVALID_DESCRIPTION", "marcadores internos");
  recusa({ conta_id: "abc" }, 422, "MUSE_INVALID_ACCOUNT", "conta inválida");
  recusa({ categoria_id: 0 }, 422, "MUSE_INVALID_CATEGORY", "categoria inválida");
  recusa({ origem: "outro" }, 422, "MUSE_INVALID_ORIGIN", "origem diferente");
  recusa({ idempotency_key: "curta" }, 422, "MUSE_INVALID_IDEMPOTENCY_KEY", "chave curta");
  recusa({ incerta: true }, 422, "MUSE_UNCERTAIN_REQUIRES_PENDING", "incerto já realizado");
  recusa({ user_id: userId }, 422, "MUSE_UNKNOWN_FIELD", "campo extra (ex.: user_id)");
  recusa({ transacao_id: 9120 }, 422, "MUSE_UNKNOWN_FIELD", "criação não aceita transacao_id");
  assert(core.validateMusePayload({ ...base, acao: "criar" }).ok, "acao criar explícita também passa");

  // Ação: sem "acao" é criação; só criar e excluir existem.
  equal(core.museAction(base), "criar", "sem acao é criação");
  equal(core.museAction({ acao: "excluir" }), "excluir", "acao excluir");
  equal(core.museAction({ acao: "editar" }), null, "acao desconhecida");

  // Exclusão (o caso do pedido 5115).
  const exclusao = { acao: "excluir", idempotency_key: "muse-2026-12-10-excluir-9120", transacao_id: 9120, confirmado_pelo_usuario: true };
  equal(core.validateMuseDeletion(exclusao), { ok: true, value: { idempotencyKey: "muse-2026-12-10-excluir-9120", transacaoId: 9120 } }, "exclusão válida");
  assert(core.validateMuseDeletion({ ...exclusao, origem: "muse" }).ok, "origem muse opcional na exclusão");
  const recusaExclusao = (patch, status, code, label) => {
    const result = core.validateMuseDeletion({ ...exclusao, ...patch });
    assert(!result.ok && result.status === status && result.code === code, `${label}: esperado ${status} ${code}, veio ${JSON.stringify(result)}`);
  };
  recusaExclusao({ confirmado_pelo_usuario: false }, 403, "MUSE_CONFIRMATION_REQUIRED", "exclusão sem confirmação");
  recusaExclusao({ confirmado_pelo_usuario: undefined }, 403, "MUSE_CONFIRMATION_REQUIRED", "exclusão sem o campo de confirmação");
  recusaExclusao({ transacao_id: "9120" }, 422, "MUSE_INVALID_TRANSACTION_ID", "id como texto");
  recusaExclusao({ transacao_id: 0 }, 422, "MUSE_INVALID_TRANSACTION_ID", "id zero");
  recusaExclusao({ transacao_id: 1.5 }, 422, "MUSE_INVALID_TRANSACTION_ID", "id fracionado");
  recusaExclusao({ idempotency_key: "x" }, 422, "MUSE_INVALID_IDEMPOTENCY_KEY", "chave curta na exclusão");
  recusaExclusao({ valor_centavos: 100 }, 422, "MUSE_UNKNOWN_FIELD", "campo de criação na exclusão");
  recusaExclusao({ origem: "outro" }, 422, "MUSE_INVALID_ORIGIN", "origem diferente na exclusão");

  // Item de fatura (compra única no cartão).
  const item = {
    acao: "criar_fatura_item", idempotency_key: "muse-2026-12-14-claude-fatura", descricao: "Claude", valor_centavos: 11000,
    data_compra: "2026-12-14", cartao_id: 4, categoria_id: 106, origem: "muse", confirmado_pelo_usuario: true,
  };
  const hoje = "2026-12-14";
  equal(core.museAction(item), "criar_fatura_item", "acao criar_fatura_item");
  assert(Object.keys(item).every((campo) => core.MUSE_FIELDS.includes(campo)), "o leitor do corpo deixa passar os campos do item");
  equal(core.validateMuseInvoiceItem(item, hoje), { ok: true, value: {
    idempotencyKey: "muse-2026-12-14-claude-fatura", descricao: "Claude", valorCentavos: 11000, dataCompra: "2026-12-14", cartaoId: 4, categoriaId: 106,
  } }, "item válido");
  const recusaItem = (patch, status, code, label) => {
    const result = core.validateMuseInvoiceItem({ ...item, ...patch }, hoje);
    assert(!result.ok && result.status === status && result.code === code, `${label}: esperado ${status} ${code}, veio ${JSON.stringify(result)}`);
  };
  recusaItem({ confirmado_pelo_usuario: false }, 403, "MUSE_CONFIRMATION_REQUIRED", "item sem confirmação");
  recusaItem({ confirmado_pelo_usuario: undefined }, 403, "MUSE_CONFIRMATION_REQUIRED", "item sem o campo de confirmação");
  recusaItem({ data_compra: "2026-12-15" }, 422, "MUSE_FUTURE_PURCHASE_DATE", "compra futura");
  recusaItem({ data_compra: "2026-02-30" }, 422, "MUSE_INVALID_PURCHASE_DATE", "data impossível no item");
  recusaItem({ mes_fatura: "2026-12" }, 422, "MUSE_UNKNOWN_FIELD", "mes_fatura não vem do cliente");
  recusaItem({ parcelas: 3 }, 422, "MUSE_UNKNOWN_FIELD", "parcelado não entra");
  recusaItem({ conta_id: 1 }, 422, "MUSE_UNKNOWN_FIELD", "campo de lançamento no item");
  recusaItem({ valor_centavos: 110.5 }, 422, "MUSE_INVALID_VALUE", "centavos fracionados");
  recusaItem({ valor_centavos: 0 }, 422, "MUSE_INVALID_VALUE", "item com valor zero");
  recusaItem({ cartao_id: 0 }, 422, "MUSE_INVALID_CARD", "cartão inválido");
  recusaItem({ categoria_id: "x" }, 422, "MUSE_INVALID_CATEGORY", "categoria inválida no item");
  recusaItem({ descricao: "x".repeat(101) }, 422, "MUSE_INVALID_DESCRIPTION", "descrição acima do limite da RPC");
  recusaItem({ descricao: "Claude [x]" }, 422, "MUSE_INVALID_DESCRIPTION", "marcador na descrição do item");
  recusaItem({ origem: undefined }, 422, "MUSE_INVALID_ORIGIN", "item sem origem");
  recusa({ cartao_id: 4 }, 422, "MUSE_UNKNOWN_FIELD", "lançamento não aceita cartao_id");
  equal(core.todayInBrazil(new Date("2026-12-15T01:00:00Z")), "2026-12-14", "hoje é o dia de Brasília");

  // Compra fixa no cartão: criar (o caso real, com início futuro) e encerrar.
  const fixa = {
    acao: "criar_fatura_fixa", idempotency_key: "muse-2027-01-14-claude-fixa", descricao: "Claude", valor_centavos: 11000,
    data_inicio: "2027-01-14", cartao_id: 4, categoria_id: 106, origem: "muse", confirmado_pelo_usuario: true,
  };
  equal(core.museAction(fixa), "criar_fatura_fixa", "acao criar_fatura_fixa");
  equal(core.museAction({ acao: "encerrar_fatura_fixa" }), "encerrar_fatura_fixa", "acao encerrar_fatura_fixa");
  equal(core.validateMuseRecurringItem(fixa), { ok: true, value: {
    idempotencyKey: "muse-2027-01-14-claude-fixa", descricao: "Claude", valorCentavos: 11000, cartaoId: 4, categoriaId: 106, dataInicio: "2027-01-14",
  } }, "fixa válida");
  assert(core.validateMuseRecurringItem({ ...fixa, data_inicio: "2099-01-14" }).ok, "início futuro é aceito");
  const recusaFixa = (patch, status, code, label) => {
    const result = core.validateMuseRecurringItem({ ...fixa, ...patch });
    assert(!result.ok && result.status === status && result.code === code, `${label}: esperado ${status} ${code}, veio ${JSON.stringify(result)}`);
  };
  recusaFixa({ confirmado_pelo_usuario: false }, 403, "MUSE_CONFIRMATION_REQUIRED", "fixa sem confirmação");
  recusaFixa({ data_inicio: "2027-02-30" }, 422, "MUSE_INVALID_START_DATE", "data impossível na fixa");
  recusaFixa({ data_inicio: undefined }, 422, "MUSE_INVALID_START_DATE", "fixa sem data");
  recusaFixa({ data_compra: "2027-01-14" }, 422, "MUSE_UNKNOWN_FIELD", "data_compra não é da fixa");
  recusaFixa({ mes_fatura: "2027-02" }, 422, "MUSE_UNKNOWN_FIELD", "mes_fatura não vem do cliente na fixa");
  recusaFixa({ recurrence_count: 12 }, 422, "MUSE_UNKNOWN_FIELD", "quantidade de meses não vem do cliente");
  recusaFixa({ descricao: "Claude (Fixa)" }, 422, "MUSE_INVALID_DESCRIPTION", "(Fixa) é acrescentado pelo banco");
  recusaFixa({ descricao: "x".repeat(101) }, 422, "MUSE_INVALID_DESCRIPTION", "descrição longa na fixa");
  recusaFixa({ descricao: "Claude [x]" }, 422, "MUSE_INVALID_DESCRIPTION", "marcador na descrição da fixa");
  recusaFixa({ valor_centavos: 0 }, 422, "MUSE_INVALID_VALUE", "fixa com valor zero");
  recusaFixa({ valor_centavos: 110.5 }, 422, "MUSE_INVALID_VALUE", "centavos fracionados na fixa");
  recusaFixa({ cartao_id: 0 }, 422, "MUSE_INVALID_CARD", "cartão inválido na fixa");
  recusaFixa({ categoria_id: null }, 422, "MUSE_INVALID_CATEGORY", "categoria inválida na fixa");
  recusaFixa({ origem: "outro" }, 422, "MUSE_INVALID_ORIGIN", "origem diferente na fixa");
  recusaFixa({ idempotency_key: "x" }, 422, "MUSE_INVALID_IDEMPOTENCY_KEY", "chave curta na fixa");

  const fim = { acao: "encerrar_fatura_fixa", idempotency_key: "muse-2027-06-20-encerrar-claude", grupo_parcela_id: 400, origem: "muse", confirmado_pelo_usuario: true };
  equal(core.validateMuseEndRecurring(fim), { ok: true, value: { idempotencyKey: "muse-2027-06-20-encerrar-claude", grupoParcelaId: 400 } }, "encerramento válido");
  assert([...Object.keys(fixa), ...Object.keys(fim)].every((campo) => core.MUSE_FIELDS.includes(campo)), "o leitor do corpo deixa passar os campos da fixa");
  const recusaFim = (patch, status, code, label) => {
    const result = core.validateMuseEndRecurring({ ...fim, ...patch });
    assert(!result.ok && result.status === status && result.code === code, `${label}: esperado ${status} ${code}, veio ${JSON.stringify(result)}`);
  };
  recusaFim({ confirmado_pelo_usuario: undefined }, 403, "MUSE_CONFIRMATION_REQUIRED", "encerramento sem confirmação");
  recusaFim({ grupo_parcela_id: 0 }, 422, "MUSE_INVALID_GROUP_ID", "grupo zero");
  recusaFim({ grupo_parcela_id: "400" }, 422, "MUSE_INVALID_GROUP_ID", "grupo como texto");
  recusaFim({ valor_centavos: 1 }, 422, "MUSE_UNKNOWN_FIELD", "campo extra no encerramento");
  recusaFim({ origem: "outro" }, 422, "MUSE_INVALID_ORIGIN", "origem diferente no encerramento");
  recusaFim({ idempotency_key: "x" }, 422, "MUSE_INVALID_IDEMPOTENCY_KEY", "chave curta no encerramento");

  // Token: só o hash fica no secret; token errado, curto ou de outro formato não passa.
  const token = crypto.randomBytes(32).toString("base64url");
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const keys = core.parseMuseKeys(`${userId}:${hash}, lixo, ${"f0000000-0000-4000-8000-0000000000bb"}:${"0".repeat(64)}`);
  equal(keys.length, 2, "lê só as entradas válidas do secret");
  equal(await core.userForToken(token, keys), userId, "token certo identifica o dono");
  equal(await core.userForToken(`${token}x`, keys), null, "token errado");
  equal(await core.userForToken("", keys), null, "sem token");
  equal(await core.userForToken("curto", keys), null, "token curto");
  equal(core.parseMuseKeys(undefined).length, 0, "sem secret, sem chaves");

  // Idempotência: a mesma chave do mesmo usuário dá sempre o mesmo UUID; usuários diferentes, não.
  const a = await core.idempotencyUuid(userId, base.idempotency_key);
  equal(a, await core.idempotencyUuid(userId, base.idempotency_key), "UUID estável");
  assert(a !== await core.idempotencyUuid("f0000000-0000-4000-8000-0000000000bb", base.idempotency_key), "usuários não se misturam");
  assert(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(a), `UUID no formato aceito pela RPC: ${a}`);

  // Erros do banco viram HTTP sem detalhes internos.
  const mapa = [
    ["OFFLINE_IDEMPOTENCY_CONFLICT", 409], ["OFFLINE_RATE_LIMITED", 429], ["FINFLOW_TETO_SEGURANCA:transacoes:diario:500", 429],
    ["plan limit reached", 429], ["AI_ACCOUNT_NOT_FOUND", 403], ["AI_CATEGORY_NOT_FOUND_OR_INCOMPATIBLE", 422],
    ["AI_ACCOUNT_ARCHIVED", 422], ["FINFLOW_PROFILE_REQUIRED", 403], ["algo inesperado", 500],
    ["MUSE_TRANSACTION_NOT_FOUND", 404], ["AI_TRANSACTION_NOT_FOUND", 404], ["MUSE_TRANSACTION_NOT_ALLOWED", 403],
    ["MUSE_DELETE_NOT_SUPPORTED", 422], ["AI_USE_INVOICE_REVERSAL", 422],
    ["AI_CARD_NOT_FOUND", 403], ["AI_CARD_LIMIT_EXCEEDED", 422], ["AI_INVOICE_CLOSED", 422],
    ["MUSE_FUTURE_PURCHASE_DATE", 422], ["FINFLOW_ESPACO_DIFERENTE", 422],
    ["MUSE_RECURRENCE_NOT_FOUND", 404], ["MUSE_RECURRENCE_NOT_SUPPORTED", 422], ["MUSE_RECURRENCE_ALREADY_ENDED", 422], ["AI_NO_OPEN_CARD_PURCHASES", 422],
  ];
  for (const [mensagem, status] of mapa) equal(core.mapDatabaseError(mensagem).status, status, `erro ${mensagem}`);

  // Garantias do código da função e da migration.
  const index = read("supabase/functions/muse-ingest/index.ts");
  assert(index.includes('adminClient().rpc("muse_ingest_transaction"'), "a escrita passa pela função do banco");
  assert(!/from\("transacoes"\)/.test(index), "nada de DML direto em transacoes");
  assert(index.includes("MUSE_INGEST_API_KEYS"), "token vem do secret");
  const config = read("supabase/config.toml");
  assert(/\[functions\.muse-ingest\]\s*\n(?:#.*\n)*verify_jwt = false/.test(config), "muse-ingest sem verify_jwt (token próprio)");
  const migration = read("supabase/migrations/20261209120000_ingestao_muse.sql");
  assert(migration.includes("public.execute_manual_financial_action("), "migration usa a RPC canônica");
  assert(/REVOKE ALL ON FUNCTION "public"\."muse_ingest_transaction"[^;]*FROM "anon", "authenticated"/.test(migration), "anon e authenticated não chamam");
  assert(/GRANT EXECUTE ON FUNCTION "public"\."muse_ingest_transaction"[^;]*TO "service_role"/.test(migration), "só o service_role chama");
  assert(migration.includes("-- Reverter:"), "migration com Reverter");
  assert(index.includes('adminClient().rpc("muse_delete_transaction"'), "a exclusão passa pela função do banco");
  assert(!/\.delete\(/.test(index), "nada de delete direto na função");
  const exclusaoSql = read("supabase/migrations/20261213120000_muse_excluir_lancamento.sql");
  assert(/public\.execute_manual_financial_action\(\s*'delete_transaction'/.test(exclusaoSql), "exclusão usa a RPC canônica delete_transaction");
  assert(!/delete from public\.transacoes/i.test(exclusaoSql), "nada de DML direto de exclusão na migration");
  assert(/REVOKE ALL ON FUNCTION "public"\."muse_delete_transaction"[^;]*FROM "anon", "authenticated"/.test(exclusaoSql), "anon e authenticated não chamam a exclusão");
  assert(/GRANT EXECUTE ON FUNCTION "public"\."muse_delete_transaction"[^;]*TO "service_role"/.test(exclusaoSql), "só o service_role chama a exclusão");
  assert(exclusaoSql.includes("-- Reverter:"), "migration da exclusão com Reverter");

  assert(index.includes('adminClient().rpc("muse_create_invoice_item"'), "o item de fatura passa pela função do banco");
  assert(!/from\("fatura_itens"\)/.test(index), "nada de DML direto em fatura_itens");
  const itemSql = read("supabase/migrations/20261214120000_muse_item_de_fatura.sql");
  assert(/public\.execute_manual_financial_action\(\s*'create_card_purchase'/.test(itemSql), "item usa a RPC canônica create_card_purchase");
  assert(!/(insert into|update|delete from) public\.fatura_itens/i.test(itemSql), "nada de DML direto em fatura_itens na migration");
  assert(/REVOKE ALL ON FUNCTION "public"\."muse_create_invoice_item"[^;]*FROM "anon", "authenticated"/.test(itemSql), "anon e authenticated não chamam a criação de item");
  assert(/GRANT EXECUTE ON FUNCTION "public"\."muse_create_invoice_item"[^;]*TO "service_role"/.test(itemSql), "só o service_role cria item");
  assert(itemSql.includes("-- Reverter:"), "migration do item com Reverter");

  const fixaSql = read("supabase/migrations/20261215120000_muse_fatura_fixa.sql");
  const funcoesFixa = { muse_create_recurring_invoice_item: "create_card_purchase", muse_end_recurring_invoice_item: "delete_card_purchase" };
  for (const [funcao, acao] of Object.entries(funcoesFixa)) {
    assert(index.includes(`adminClient().rpc("${funcao}"`), `${funcao} é chamada pela função`);
    const corpo = fixaSql.slice(fixaSql.indexOf(`FUNCTION "public"."${funcao}"`)).split("$$;")[0];
    assert(new RegExp(`public\\.execute_manual_financial_action\\(\\s*'${acao}'`).test(corpo), `${funcao} usa a RPC canônica ${acao}`);
    assert(!/(insert into|update|delete from) public\.fatura_itens/i.test(corpo), `${funcao} sem DML direto em fatura_itens`);
    assert(new RegExp(`REVOKE ALL ON FUNCTION "public"\\."${funcao}"[^;]*FROM "anon", "authenticated"`).test(fixaSql), `anon e authenticated não chamam ${funcao}`);
    assert(new RegExp(`GRANT EXECUTE ON FUNCTION "public"\\."${funcao}"[^;]*TO "service_role"`).test(fixaSql), `só o service_role chama ${funcao}`);
  }
  assert(fixaSql.includes("-- Reverter:"), "migration da fixa com Reverter");

  await testarApiCompleta(index);
  testarConexao(index);

  fs.rmSync(tempDir, { recursive: true, force: true });
  console.log("Muse ingest tests passed.");
})().catch((error) => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  console.error(error);
  process.exit(1);
});
