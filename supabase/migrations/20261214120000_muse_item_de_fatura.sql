-- Item de fatura de cartão pelo Muse (complemento de 20261209120000_ingestao_muse.sql).
--
-- A Edge Function `muse-ingest` (ação "criar_fatura_item") chama esta função
-- com o service_role; ninguém mais pode chamá-la.
--
--   * public.muse_create_invoice_item: age como o dono do token só dentro desta
--     transação e chama a RPC canônica public.execute_manual_financial_action
--     ('create_card_purchase', frequency 'unica'), a mesma da compra no cartão
--     do site. Valem as regras dela: cartão ativo e do próprio usuário (cartão
--     não é compartilhado por parceria), categoria de despesa ativa, limite do
--     cartão, fatura ainda aberta, lock por usuário, tetos e recibo idempotente.
--   * O mês da fatura é calculado pela RPC (private.ai_invoice_month), nunca
--     recebido: compra depois do dia de fechamento vai para o mês seguinte.
--   * Só compra única: parcela 1 de 1, pago = false. Como em toda compra feita
--     no site, grupo_parcela_id aponta para o próprio item (não há parcelas).
--   * Data de compra futura é recusada aqui (a RPC canônica a aceita).
--   * Origem: ai_transaction_origins só aceita ids de transacoes, então a
--     origem 'muse' do item fica em ai_action_audit
--     ('muse_create_fatura_item'), com uma cópia do que foi criado.
--
-- Reverter: drop function public.muse_create_invoice_item(uuid, bigint, bigint, text, bigint, date, uuid).
-- O drop não apaga itens nem auditoria. ATENÇÃO: não apague as linhas de
-- ai_action_audit com action_type 'muse_create_fatura_item'; elas são o único
-- registro de que itens reais de fatura vieram do Muse.

CREATE OR REPLACE FUNCTION "public"."muse_create_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_purchase_date" "date", "p_idempotency_key" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  pedido jsonb;
  resposta jsonb;
  reaplicado boolean;
  item_id bigint;
  mes text;
  copia jsonb;
begin
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception using errcode = 'P0001', message = 'MUSE_USER_NOT_FOUND';
  end if;
  if p_card_id is null or p_category_id is null or p_description is null
     or p_purchase_date is null or p_idempotency_key is null
     or p_value_cents is null or p_value_cents <= 0 then
    raise exception using errcode = 'P0001', message = 'MUSE_INVALID_REQUEST';
  end if;
  if p_purchase_date > (pg_catalog.clock_timestamp() at time zone 'America/Sao_Paulo')::date then
    raise exception using errcode = 'P0001', message = 'MUSE_FUTURE_PURCHASE_DATE';
  end if;

  pedido := pg_catalog.jsonb_build_object(
    'card_id', p_card_id,
    'category_id', p_category_id,
    'description', p_description,
    'value', pg_catalog.round(p_value_cents / 100.0, 2),
    'purchase_date', pg_catalog.to_char(p_purchase_date, 'YYYY-MM-DD'),
    'frequency', 'unica'
  );

  -- Age como o dono do token apenas nesta transação (mesmo padrão da criação).
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claim.role', 'authenticated', true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id, 'role', 'authenticated')::text,
    true
  );

  resposta := public.execute_manual_financial_action(
    'create_card_purchase', pedido, p_idempotency_key, p_user_id, pg_catalog.clock_timestamp()
  );
  if coalesce((resposta ->> 'ok')::boolean, false) is not true then
    return resposta;
  end if;
  reaplicado := coalesce((resposta ->> 'replayed')::boolean, false);
  -- Do recibo, e não da tabela: o replay responde igual mesmo que o item já
  -- tenha sido excluído no app.
  item_id := (resposta -> 'result' -> 'purchase_ids' ->> 0)::bigint;
  mes := resposta -> 'result' ->> 'first_invoice';
  if item_id is null or mes is null then
    raise exception using errcode = 'P0001', message = 'MUSE_INVOICE_ITEM_NOT_CREATED';
  end if;

  select pg_catalog.jsonb_build_object(
    'fatura_item_id', i.id, 'cartao_id', i.cartao_id, 'categoria_id', i.categoria_id,
    'descricao', i.descricao, 'valor', i.valor, 'data_compra', i.data_compra,
    'mes_fatura', i.mes_fatura, 'parcela_atual', i.parcela_atual,
    'total_parcelas', i.total_parcelas, 'pago', i.pago
  ) into copia
  from public.fatura_itens i
  where i.id = item_id and i.user_id = p_user_id;

  insert into public.ai_action_audit (user_id, action_type, event_type, payload_snapshot, result, idempotency_key)
  values (
    p_user_id,
    'muse_create_fatura_item',
    case when reaplicado then 'replayed' else 'succeeded' end,
    pedido || pg_catalog.jsonb_build_object('origem', 'muse', 'criado', copia),
    resposta,
    p_idempotency_key::text
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'replayed', reaplicado,
    'receipt_id', resposta ->> 'receipt_id',
    'fatura_item_id', item_id,
    'mes_fatura', mes,
    'valor_centavos', p_value_cents
  );
end;
$$;

ALTER FUNCTION "public"."muse_create_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_purchase_date" "date", "p_idempotency_key" "uuid") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."muse_create_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_purchase_date" "date", "p_idempotency_key" "uuid") IS 'Compra única no cartão pelo Muse: cria o item de fatura do usuário do token pela RPC canônica, com auditoria. Só o service_role (Edge Function muse-ingest) pode chamar.';

REVOKE ALL ON FUNCTION "public"."muse_create_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_purchase_date" "date", "p_idempotency_key" "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."muse_create_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_purchase_date" "date", "p_idempotency_key" "uuid") FROM "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_create_invoice_item"("p_user_id" "uuid", "p_card_id" bigint, "p_category_id" bigint, "p_description" "text", "p_value_cents" bigint, "p_purchase_date" "date", "p_idempotency_key" "uuid") TO "service_role";
