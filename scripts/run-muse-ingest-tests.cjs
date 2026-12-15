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

  fs.rmSync(tempDir, { recursive: true, force: true });
  console.log("Muse ingest tests passed.");
})().catch((error) => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  console.error(error);
  process.exit(1);
});
