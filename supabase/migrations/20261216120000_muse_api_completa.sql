-- API completa do usuário pelo Muse (complemento de 20261215120000_muse_fatura_fixa.sql).
--
-- A Edge Function `muse-ingest` valida o pedido e chama duas funções com o
-- service_role; ninguém mais pode chamá-las:
--
--   * public.muse_executar: escritas. Abre o recibo, assume o papel
--     `authenticated` com a identidade do dono do token, executa pelas mesmas
--     RPCs do site e volta ao papel original para gravar recibo e auditoria.
--     Contatos, empresas e convites de parceria não têm RPC no FinFlow: usam as
--     mesmas escritas do site, sob as mesmas políticas de RLS e triggers.
--   * public.muse_consultar: leituras, também no papel `authenticated`: só
--     aparece o que o RLS mostra ao usuário no site (dele e compartilhado).
--     Saldos e limites vêm de finance_ai_context_snapshot, a consulta do Finn.
--
-- As duas são SECURITY INVOKER de propósito: só assim o papel pode ser trocado
-- e o RLS vale de verdade. Uma falha desfaz a operação inteira.
--
-- Idempotência: private.muse_recibos guarda a resposta de cada chave. A chave
-- também é reservada em private.offline_action_receipts, o que impede o uso
-- dela nas ações antigas do Muse e conta no mesmo teto de ações por hora.
--
-- Auditoria: ai_action_audit, action_type 'muse_' + ação, com o pedido e a
-- origem 'muse'. Em edição, exclusão e encerramento, a cópia do que havia fica
-- em muse_recibos.antes (uma série inteira não cabe na auditoria, que tem teto
-- de 16 KB por linha).
--
-- Corrige também public.get_my_plan_usage, que falhava sempre por usar
-- pg_catalog.current_date (inexistente). Nenhuma tela a usava; a consulta do
-- plano usa. Só essa palavra muda.
--
-- Reverter: drop function public.muse_consultar(uuid, text, jsonb);
-- drop function public.muse_executar(uuid, text, jsonb, uuid);
-- drop function public.muse_recibo_fechar(uuid, text, jsonb, uuid, jsonb, jsonb);
-- drop function public.muse_recibo_abrir(uuid, text, jsonb, uuid);
-- drop function public.muse_assumir_usuario(uuid);
-- drop table private.muse_recibos.
-- Nada disso apaga dados financeiros. ATENÇÃO: sem muse_recibos, repetir um
-- pedido antigo depois de reaplicar a migration dá conflito em vez de devolver
-- o recibo, e a cópia do que foi editado ou excluído se perde: exporte a tabela
-- antes; as linhas 'muse_%' de ai_action_audit são o único registro da
-- origem dessas operações: não as apague.

CREATE TABLE IF NOT EXISTS "private"."muse_recibos" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL REFERENCES "auth"."users"("id") ON DELETE CASCADE,
    "idempotency_key" "uuid" NOT NULL,
    "acao" "text" NOT NULL,
    "pedido_hash" "text" NOT NULL,
    "resultado" "jsonb" NOT NULL,
    "antes" "jsonb",
    "criado_em" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    CONSTRAINT "muse_recibos_pkey" PRIMARY KEY ("user_id", "idempotency_key")
);
ALTER TABLE "private"."muse_recibos" OWNER TO "postgres";
ALTER TABLE "private"."muse_recibos" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "private"."muse_recibos" FROM PUBLIC, "anon", "authenticated";


CREATE OR REPLACE FUNCTION "public"."muse_assumir_usuario"("p_user_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  email_do_usuario text;
begin
  select u.email into email_do_usuario from auth.users u where u.id = p_user_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'MUSE_USER_NOT_FOUND';
  end if;
  -- Identidade do dono do token, só nesta transação. O e-mail é usado pelas
  -- políticas de parceria (convite endereçado a ele).
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claim.role', 'authenticated', true);
  perform pg_catalog.set_config('request.jwt.claims', pg_catalog.jsonb_build_object(
    'sub', p_user_id, 'role', 'authenticated', 'email', email_do_usuario
  )::text, true);
end;
$$;
ALTER FUNCTION "public"."muse_assumir_usuario"("uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."muse_assumir_usuario"("uuid") FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_assumir_usuario"("uuid") TO "service_role";


CREATE OR REPLACE FUNCTION "public"."muse_recibo_abrir"("p_user_id" "uuid", "p_acao" "text", "p_dados" "jsonb", "p_key" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  recibo private.muse_recibos%rowtype;
begin
  if p_user_id is null or p_acao is null or p_dados is null or p_key is null then
    raise exception using errcode = 'P0001', message = 'MUSE_INVALID_REQUEST';
  end if;
  -- O mesmo lock por usuário das RPCs canônicas (reentrante na transação).
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 81277));

  select * into recibo from private.muse_recibos r where r.user_id = p_user_id and r.idempotency_key = p_key;
  if found then
    if recibo.acao <> p_acao or recibo.pedido_hash <> pg_catalog.encode(extensions.digest(pg_catalog.convert_to(p_dados::text, 'UTF8'), 'sha256'), 'hex') then
      raise exception using errcode = 'P0001', message = 'OFFLINE_IDEMPOTENCY_CONFLICT';
    end if;
    insert into public.ai_action_audit (user_id, action_type, event_type, payload_snapshot, result, idempotency_key)
    values (p_user_id, 'muse_' || p_acao, 'replayed', '{"origem":"muse"}'::jsonb, pg_catalog.jsonb_build_object('recibo_id', recibo.id), p_key::text);
    return pg_catalog.jsonb_build_object('ok', true, 'replayed', true, 'receipt_id', recibo.id, 'resultado', recibo.resultado);
  end if;
  if exists (select 1 from private.offline_action_receipts r where r.user_id = p_user_id and r.idempotency_key = p_key) then
    raise exception using errcode = 'P0001', message = 'OFFLINE_IDEMPOTENCY_CONFLICT';
  end if;
  if (select pg_catalog.count(*) from private.offline_action_receipts r
      where r.user_id = p_user_id and r.created_at >= pg_catalog.clock_timestamp() - interval '1 hour') >= 180 then
    raise exception using errcode = 'P0001', message = 'OFFLINE_RATE_LIMITED';
  end if;
  return null;
end;
$$;
ALTER FUNCTION "public"."muse_recibo_abrir"("uuid", "text", "jsonb", "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."muse_recibo_abrir"("uuid", "text", "jsonb", "uuid") FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_recibo_abrir"("uuid", "text", "jsonb", "uuid") TO "service_role";


CREATE OR REPLACE FUNCTION "public"."muse_recibo_fechar"("p_user_id" "uuid", "p_acao" "text", "p_dados" "jsonb", "p_key" "uuid", "p_resultado" "jsonb", "p_copia" "jsonb") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  hash text := pg_catalog.encode(extensions.digest(pg_catalog.convert_to(p_dados::text, 'UTF8'), 'sha256'), 'hex');
  recibo uuid;
begin
  insert into private.muse_recibos (user_id, idempotency_key, acao, pedido_hash, resultado, antes)
  values (p_user_id, p_key, p_acao, hash, p_resultado, p_copia) returning id into recibo;
  -- Reserva a chave também para as ações antigas do Muse.
  insert into private.offline_action_receipts (user_id, idempotency_key, action_type, payload_hash, result, client_created_at)
  values (p_user_id, p_key, 'muse_' || p_acao, hash, '{}'::jsonb, pg_catalog.clock_timestamp())
  on conflict (user_id, idempotency_key) do nothing;
  insert into public.ai_action_audit (user_id, action_type, event_type, payload_snapshot, result, idempotency_key)
  values (p_user_id, 'muse_' || p_acao, 'succeeded',
    -- Pedido grande (extrato com muitos movimentos) passa do teto da auditoria.
    case when pg_catalog.octet_length(p_dados::text) <= 12000 then p_dados else '{}'::jsonb end
      || pg_catalog.jsonb_build_object('origem', 'muse', 'recibo_id', recibo),
    case when pg_catalog.octet_length(p_resultado::text) <= 30000 then p_resultado end, p_key::text);
  return recibo;
end;
$$;
ALTER FUNCTION "public"."muse_recibo_fechar"("uuid", "text", "jsonb", "uuid", "jsonb", "jsonb") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."muse_recibo_fechar"("uuid", "text", "jsonb", "uuid", "jsonb", "jsonb") FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_recibo_fechar"("uuid", "text", "jsonb", "uuid", "jsonb", "jsonb") TO "service_role";


CREATE OR REPLACE FUNCTION "public"."muse_executar"("p_user_id" "uuid", "p_acao" "text", "p_dados" "jsonb", "p_key" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY INVOKER
    SET "search_path" TO ''
    AS $_$
declare
  papel text := current_user;
  agora timestamptz := pg_catalog.clock_timestamp();
  hoje date := (pg_catalog.clock_timestamp() at time zone 'America/Sao_Paulo')::date;
  d jsonb := p_dados;
  aberto jsonb;
  -- Ações que são uma ou mais chamadas a execute_manual_financial_action.
  canonica text := case p_acao
    when 'criar_lancamento' then 'create_transaction'
    when 'transferir' then 'transfer_between_accounts'
    when 'editar_lancamento' then 'update_transaction'
    when 'excluir_lancamento' then 'delete_transaction'
    when 'encerrar_lancamento_fixo' then 'delete_transaction'
    when 'concluir_lancamento' then 'complete_transaction'
    when 'reabrir_lancamento' then 'reopen_transaction'
    when 'criar_fatura_parcelada' then 'create_card_purchase'
    when 'editar_fatura_item' then 'update_card_purchase'
    when 'excluir_fatura_item' then 'delete_card_purchase'
    when 'pagar_fatura' then 'pay_invoice'
    when 'estornar_fatura' then 'reverse_invoice_payment'
    when 'criar_conta' then 'create_account'
    when 'editar_conta' then 'update_account'
    when 'arquivar_conta' then 'archive_account'
    when 'reativar_conta' then 'reactivate_account'
    when 'excluir_conta' then 'delete_account'
    when 'criar_categoria' then 'create_category'
    when 'editar_categoria' then 'update_category'
    when 'arquivar_categoria' then 'archive_category'
    when 'reativar_categoria' then 'reactivate_category'
    when 'excluir_categoria' then 'delete_category'
    when 'criar_cartao' then 'create_card'
    when 'editar_cartao' then 'update_card'
    when 'arquivar_cartao' then 'archive_card'
    when 'reativar_cartao' then 'reactivate_card'
    when 'excluir_cartao' then 'delete_card'
    when 'criar_objetivo' then 'create_goal'
    when 'editar_objetivo' then 'update_goal'
    when 'arquivar_objetivo' then 'archive_goal'
    when 'reativar_objetivo' then 'reactivate_goal'
    when 'excluir_objetivo' then 'delete_goal'
    when 'movimentar_objetivo' then 'move_goal'
  end;
  passos jsonb := coalesce(p_dados -> 'passos', '[]'::jsonb);
  passo jsonb;
  indice integer := 0;
  resposta jsonb;
  resultado jsonb := '{}'::jsonb;
  copia jsonb;
  lancamento public.transacoes%rowtype;
  compra public.fatura_itens%rowtype;
  contato public.contatos%rowtype;
  alvo bigint := (p_dados ->> 'id')::bigint;
  serie text;
  ancora bigint;
  ids bigint[];
  alterados integer;
  comum boolean;
  ajuste numeric;
  devido numeric;
  versao bigint;
  recurso text;
  plano record;
  recibo uuid;
begin
  aberto := public.muse_recibo_abrir(p_user_id, p_acao, p_dados, p_key);
  if aberto is not null then return aberto; end if;

  -- Daqui até o recibo, tudo roda como o dono do token, com RLS.
  perform public.muse_assumir_usuario(p_user_id);
  perform pg_catalog.set_config('role', 'authenticated', true);

  -- Lançamento principal: as mesmas conferências das telas do site.
  if p_acao in ('editar_lancamento', 'excluir_lancamento', 'encerrar_lancamento_fixo', 'concluir_lancamento', 'reabrir_lancamento', 'estornar_pagamento') then
    select * into lancamento from public.transacoes t where t.id = alvo;
    if not found then raise exception using errcode = 'P0001', message = 'MUSE_TRANSACTION_NOT_FOUND'; end if;
    if lancamento.transacao_pai_id is not null then raise exception using errcode = 'P0001', message = 'MUSE_PAYMENT_CHILD'; end if;
    if lancamento.descricao like '%[PagFatura:%' then raise exception using errcode = 'P0001', message = 'MUSE_USE_INVOICE_REVERSAL'; end if;
    serie := (pg_catalog.regexp_match(lancamento.descricao, '\[Serie:([A-Za-z0-9_-]+)\]'))[1];
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) order by t.data_vencimento, t.id) into copia
    from public.transacoes t
    where t.id = alvo or (
      (p_acao = 'encerrar_lancamento_fixo' or p_dados ->> 'alcance' is distinct from 'one')
      and p_acao in ('editar_lancamento', 'excluir_lancamento', 'encerrar_lancamento_fixo')
      and serie is not null and t.status <> 'paga' and pg_catalog.strpos(t.descricao, '[Serie:' || serie || ']') > 0
    );
  elsif p_acao in ('editar_fatura_item', 'excluir_fatura_item') then
    select * into compra from public.fatura_itens i where i.id = alvo;
    if not found then raise exception using errcode = 'P0001', message = 'MUSE_INVOICE_ITEM_NOT_FOUND'; end if;
    select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(i) order by i.data_compra, i.id) into copia
    from public.fatura_itens i
    where i.id = alvo or (p_dados ->> 'alcance' is distinct from 'one' and not i.pago
      and coalesce(i.grupo_parcela_id, i.id) = coalesce(compra.grupo_parcela_id, compra.id));
  elsif p_acao in ('editar_conta', 'excluir_conta') then
    select pg_catalog.to_jsonb(c) into copia from public.contas c where c.id = alvo;
  elsif p_acao in ('editar_categoria', 'excluir_categoria') then
    select pg_catalog.to_jsonb(c) into copia from public.categorias c where c.id = alvo;
  elsif p_acao in ('editar_cartao', 'excluir_cartao') then
    select pg_catalog.to_jsonb(c) into copia from public.cartoes c where c.id = alvo;
  elsif p_acao in ('editar_objetivo', 'excluir_objetivo') then
    select pg_catalog.to_jsonb(c) into copia from public.caixinhas c where c.id = alvo;
  elsif p_acao in ('editar_contato', 'arquivar_contato', 'reativar_contato', 'excluir_contato') then
    select * into contato from public.contatos c where c.id = alvo;
    if not found then raise exception using errcode = 'P0001', message = 'MUSE_CONTACT_NOT_FOUND'; end if;
    copia := pg_catalog.to_jsonb(contato);
  elsif p_acao = 'editar_empresa' then
    select pg_catalog.to_jsonb(e) into copia from public.empresas e where e.id = alvo;
  end if;

  if p_acao = 'editar_lancamento' then
    if lancamento.status = 'paga' then raise exception using errcode = 'P0001', message = 'MUSE_TRANSACTION_ALREADY_COMPLETED'; end if;
  elsif p_acao = 'encerrar_lancamento_fixo' then
    if serie is null or lancamento.descricao not like '%(Fixa%' then
      raise exception using errcode = 'P0001', message = 'MUSE_RECURRENCE_NOT_SUPPORTED';
    end if;
    select t.id into ancora from public.transacoes t
    where t.user_id = p_user_id and t.status <> 'paga' and t.data_vencimento > hoje
      and pg_catalog.strpos(t.descricao, '[Serie:' || serie || ']') > 0
    order by t.data_vencimento, t.id limit 1;
    if ancora is null then raise exception using errcode = 'P0001', message = 'MUSE_RECURRENCE_ALREADY_ENDED'; end if;
    passos := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('transaction_id', ancora, 'series_scope', 'current_and_future'));
  elsif p_acao = 'concluir_lancamento' then
    if lancamento.status = 'paga' then raise exception using errcode = 'P0001', message = 'MUSE_TRANSACTION_ALREADY_COMPLETED'; end if;
    if d ? 'valor_esperado' and (d ->> 'valor_esperado')::numeric <> pg_catalog.round(lancamento.valor, 2) then
      raise exception using errcode = 'P0001', message = 'MUSE_TRANSACTION_VALUE_CHANGED';
    end if;
    comum := lancamento.categoria_id is not null
      and lancamento.descricao not like '[Transf.]%'
      and lancamento.descricao !~ '\[(Destino|Objetivo):';
    ajuste := coalesce((d ->> 'juros')::numeric, (d ->> 'desconto')::numeric, 0);
    if comum then
      canonica := null;
      devido := pg_catalog.round(lancamento.valor, 2) + case when d ? 'desconto' then -ajuste else ajuste end;
      resultado := public.complete_transaction_with_partial(
        alvo, pg_catalog.round(lancamento.valor, 2),
        case when d ? 'juros' then 'interest' when d ? 'desconto' then 'discount' else 'none' end,
        ajuste, coalesce((d ->> 'valor_realizado')::numeric, devido),
        coalesce((d ->> 'data_realizacao')::date, hoje), p_key
      );
      if coalesce((resultado ->> 'ok')::boolean, false) is not true then
        raise exception using errcode = 'P0001', message = coalesce(resultado ->> 'error_code', 'MUSE_NOT_CONFIRMED');
      end if;
    else
      if ajuste <> 0 or (d ? 'valor_realizado' and (d ->> 'valor_realizado')::numeric <> pg_catalog.round(lancamento.valor, 2)) then
        raise exception using errcode = 'P0001', message = 'MUSE_PARTIAL_NOT_SUPPORTED';
      end if;
      passos := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'transaction_id', alvo, 'realization_date', coalesce(d ->> 'data_realizacao', hoje::text),
        'expected_value', pg_catalog.round(lancamento.valor, 2), 'realized_value', pg_catalog.round(lancamento.valor, 2)
      ));
    end if;
  end if;

  if canonica is not null then
    for passo in select e.value from pg_catalog.jsonb_array_elements(passos) with ordinality e(value, ordem) order by e.ordem loop
      resposta := public.execute_manual_financial_action(
        canonica, passo,
        case when indice = 0 then p_key else pg_catalog.md5(p_key::text || ':' || indice)::uuid end,
        p_user_id, agora
      );
      if coalesce((resposta ->> 'ok')::boolean, false) is not true then
        raise exception using errcode = 'P0001', message = coalesce(resposta ->> 'error_code', 'MUSE_NOT_CONFIRMED');
      end if;
      resultado := resultado || coalesce(resposta -> 'result', '{}'::jsonb);
      indice := indice + 1;
    end loop;
  end if;

  -- Complementos que o site grava depois da RPC. Como é tudo uma transação só,
  -- se um deles falhar nada é criado.
  if p_acao in ('criar_lancamento', 'editar_lancamento') and (d ? 'contato_id' or d ? 'incerta') then
    if p_acao = 'criar_lancamento' then
      select pg_catalog.array_agg(x.value::bigint) into ids from pg_catalog.jsonb_array_elements_text(
        coalesce(resultado -> 'transaction_ids', pg_catalog.jsonb_build_array(resultado -> 'transaction_id'))) x;
    elsif d ->> 'alcance' = 'open_series' and serie is not null then
      select pg_catalog.array_agg(t.id) into ids from public.transacoes t
      where t.status <> 'paga' and pg_catalog.strpos(t.descricao, '[Serie:' || serie || ']') > 0;
    else
      ids := array[alvo];
    end if;
    if d ? 'contato_id' then
      update public.transacoes t set contato_id = (d ->> 'contato_id')::bigint where t.id = any(ids);
      get diagnostics alterados = row_count;
      if alterados <> pg_catalog.cardinality(ids) then raise exception using errcode = 'P0001', message = 'MUSE_CONTACT_NOT_SAVED'; end if;
    end if;
    if d ? 'incerta' then
      update public.transacoes t set incerta = (d ->> 'incerta')::boolean where t.id = any(ids);
      if (d ->> 'incerta')::boolean and exists (select 1 from public.transacoes t where t.id = any(ids) and not t.incerta) then
        raise exception using errcode = 'P0001', message = 'MUSE_UNCERTAIN_REQUIRES_PENDING';
      end if;
    end if;
    resultado := resultado || pg_catalog.jsonb_build_object('transaction_ids', pg_catalog.to_jsonb(ids));
  elsif p_acao = 'criar_fatura_parcelada' and d ? 'contato_id' then
    perform public.definir_fornecedor_da_compra((resultado -> 'purchase_ids' ->> 0)::bigint, (d ->> 'contato_id')::bigint, true);
  elsif p_acao = 'editar_fatura_item' and d ? 'contato_id' then
    perform public.definir_fornecedor_da_compra(alvo, (d ->> 'contato_id')::bigint, d ->> 'alcance' = 'open_series');
    resultado := resultado || pg_catalog.jsonb_build_object('purchase_id', alvo);
  elsif p_acao in ('criar_conta', 'criar_categoria', 'criar_cartao', 'criar_objetivo') then
    if d ? 'empresa_id' then
      perform public.definir_espaco_do_recurso(pg_catalog.substr(p_acao, 7), (resultado ->> 'id')::bigint, (d ->> 'empresa_id')::bigint);
    end if;
  end if;

  -- Compartilhar com o parceiro (também na criação de conta ou objetivo).
  if p_acao = 'compartilhar_recurso' or (p_acao in ('criar_conta', 'criar_objetivo') and (d ->> 'compartilhado')::boolean) then
    alvo := coalesce(alvo, (resultado ->> 'id')::bigint);
    recurso := coalesce(d ->> 'recurso', pg_catalog.substr(p_acao, 7));
    if recurso = 'conta' then
      select c.version into versao from public.contas c where c.id = alvo and c.user_id = p_user_id;
    else
      select c.version into versao from public.caixinhas c where c.id = alvo and c.user_id = p_user_id;
    end if;
    if versao is null then raise exception using errcode = 'P0001', message = 'MUSE_RESOURCE_NOT_FOUND'; end if;
    resposta := public.set_financial_resource_sharing(
      case recurso when 'conta' then 'account' else 'goal' end, alvo, (d ->> 'compartilhado')::boolean, versao,
      case when p_acao = 'compartilhar_recurso' then p_key else pg_catalog.md5(p_key::text || ':compartilhar')::uuid end,
      p_user_id, agora
    );
    if coalesce((resposta ->> 'ok')::boolean, false) is not true then
      raise exception using errcode = 'P0001', message = coalesce(resposta ->> 'error_code', 'MUSE_NOT_CONFIRMED');
    end if;
    resultado := resultado || pg_catalog.jsonb_build_object('id', alvo, 'shared', (d ->> 'compartilhado')::boolean);
  end if;

  if canonica is not null or p_acao in ('concluir_lancamento', 'compartilhar_recurso') then
    null; -- já executada acima

  elsif p_acao = 'estornar_pagamento' then
    resultado := public.reverse_selected_transaction_payment(alvo, (d ->> 'pagamento_id')::uuid, p_key);
    if coalesce((resultado ->> 'ok')::boolean, false) is not true then
      raise exception using errcode = 'P0001', message = 'MUSE_NOT_CONFIRMED';
    end if;

  elsif p_acao = 'registrar_rendimento' then
    select pg_catalog.array_agg(x.value::bigint) into ids from pg_catalog.jsonb_array_elements_text(d -> 'objetivo_ids') x;
    if pg_catalog.cardinality(ids) = 1 then
      perform public.registrar_rendimento_objetivo(ids[1], (d ->> 'saldo_real')::numeric, coalesce((d ->> 'data')::date, hoje));
    else
      perform public.registrar_rendimento_objetivos(ids, (d ->> 'saldo_real')::numeric, coalesce((d ->> 'data')::date, hoje));
    end if;
    resultado := pg_catalog.jsonb_build_object('goal_ids', pg_catalog.to_jsonb(ids));

  elsif p_acao = 'mover_para_espaco' then
    perform public.definir_espaco_do_recurso(d ->> 'recurso', alvo, (d ->> 'empresa_id')::bigint);
    resultado := pg_catalog.jsonb_build_object('id', alvo);

  -- Contatos: as mesmas escritas e conferências do site.
  elsif p_acao = 'criar_contato' then
    if not exists (select 1 from public.empresas e where e.id = (d ->> 'empresa_id')::bigint and not e.arquivada) then
      raise exception using errcode = 'P0001', message = 'MUSE_COMPANY_NOT_FOUND';
    end if;
    insert into public.contatos (empresa_id, tipo, nome, documento, email, telefone, observacao)
    values ((d ->> 'empresa_id')::bigint, d ->> 'tipo', d ->> 'nome', d ->> 'documento', d ->> 'email', d ->> 'telefone', d ->> 'observacao')
    returning id into alvo;
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao = 'editar_contato' then
    if (d ->> 'tipo') in ('cliente', 'fornecedor') and (
      exists (select 1 from public.transacoes t where t.contato_id = alvo
        and t.tipo = case d ->> 'tipo' when 'cliente' then 'despesa' else 'receita' end)
      or (d ->> 'tipo' = 'cliente' and exists (select 1 from public.fatura_itens i where i.contato_id = alvo))
    ) then
      raise exception using errcode = 'P0001', message = 'MUSE_CONTACT_TYPE_IN_USE';
    end if;
    update public.contatos c set
      tipo = coalesce(d ->> 'tipo', c.tipo),
      nome = coalesce(d ->> 'nome', c.nome),
      documento = case when d ? 'documento' then d ->> 'documento' else c.documento end,
      email = case when d ? 'email' then d ->> 'email' else c.email end,
      telefone = case when d ? 'telefone' then d ->> 'telefone' else c.telefone end,
      observacao = case when d ? 'observacao' then d ->> 'observacao' else c.observacao end
    where c.id = alvo;
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao in ('arquivar_contato', 'reativar_contato') then
    update public.contatos c set arquivado = (p_acao = 'arquivar_contato') where c.id = alvo;
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao = 'excluir_contato' then
    if exists (select 1 from public.transacoes t where t.contato_id = alvo)
       or exists (select 1 from public.fatura_itens i where i.contato_id = alvo) then
      raise exception using errcode = 'P0001', message = 'MUSE_CONTACT_IN_USE';
    end if;
    delete from public.contatos c where c.id = alvo;
    resultado := pg_catalog.jsonb_build_object('id', alvo);

  -- Empresas.
  elsif p_acao = 'criar_empresa' then
    insert into public.empresas (nome, documento, cor)
    values (d ->> 'nome', d ->> 'documento', coalesce(d ->> 'cor', '#34A164')) returning id into alvo;
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao in ('editar_empresa', 'arquivar_empresa', 'reativar_empresa') then
    update public.empresas e set
      nome = coalesce(d ->> 'nome', e.nome),
      documento = case when d ? 'documento' then d ->> 'documento' else e.documento end,
      cor = coalesce(d ->> 'cor', e.cor),
      arquivada = case p_acao when 'arquivar_empresa' then true when 'reativar_empresa' then false else e.arquivada end
    where e.id = alvo;
    get diagnostics alterados = row_count;
    if alterados = 0 then raise exception using errcode = 'P0001', message = 'MUSE_COMPANY_NOT_FOUND'; end if;
    resultado := pg_catalog.jsonb_build_object('id', alvo);

  -- Parceria: só o que cabe ao dono do token.
  elsif p_acao = 'convidar_parceiro' then
    if exists (select 1 from public.parcerias p where p.status in ('pendente', 'aceito')) then
      raise exception using errcode = 'P0001', message = 'MUSE_PARTNERSHIP_EXISTS';
    end if;
    insert into public.parcerias (solicitante_id, convidado_email, convidado_id, status)
    values (p_user_id, d ->> 'email', null, 'pendente') returning id into alvo;
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao = 'aceitar_convite' then
    update public.parcerias p set convidado_id = p_user_id, status = 'aceito'
    where p.id = alvo and p.status = 'pendente' and p.convidado_id is null and p.solicitante_id <> p_user_id;
    get diagnostics alterados = row_count;
    if alterados = 0 then raise exception using errcode = 'P0001', message = 'MUSE_PARTNERSHIP_NOT_FOUND'; end if;
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao = 'recusar_convite' then
    delete from public.parcerias p where p.id = alvo and p.status = 'pendente';
    get diagnostics alterados = row_count;
    if alterados = 0 then raise exception using errcode = 'P0001', message = 'MUSE_PARTNERSHIP_NOT_FOUND'; end if;
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao = 'dissolver_parceria' then
    if not exists (select 1 from public.parcerias p where p.id = alvo and p.status = 'aceito'
      and p_user_id in (p.solicitante_id, p.convidado_id)) then
      raise exception using errcode = 'P0001', message = 'MUSE_PARTNERSHIP_NOT_FOUND';
    end if;
    perform public.iniciar_dissolucao_parceria(alvo);
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao = 'decidir_conta_da_parceria' then
    perform public.resolver_decisao_conta_dissolucao(alvo, (d ->> 'manter')::boolean);
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao = 'decidir_objetivo_da_parceria' then
    perform public.resolver_decisao_caixinha(alvo, (d ->> 'manter')::boolean, (d ->> 'saldo')::numeric);
    resultado := pg_catalog.jsonb_build_object('id', alvo);
  elsif p_acao = 'confirmar_resumo_da_parceria' then
    perform public.confirmar_resumo_dissolucao(alvo);
    resultado := pg_catalog.jsonb_build_object('id', alvo);

  elsif p_acao = 'marcar_notificacao_lida' then
    if not exists (select 1 from public.notificacoes_sistema n where n.id = alvo) then
      raise exception using errcode = 'P0001', message = 'MUSE_NOTIFICATION_NOT_FOUND';
    end if;
    perform public.marcar_notificacao_sistema_lida(alvo);
    resultado := pg_catalog.jsonb_build_object('id', alvo);

  -- Conciliação do extrato mandado no pedido.
  elsif p_acao like 'conciliar_%' or p_acao = 'ignorar_movimentos' then
    select * into plano from public.get_my_entitlement();
    if coalesce(plano.limits_enabled, false) and coalesce(plano.plan, 'free') not in ('smart', 'premium') then
      raise exception using errcode = 'P0001', message = 'MUSE_PLAN_REQUIRED';
    end if;
    if p_acao = 'conciliar_lancamentos' then
      select pg_catalog.array_agg(x.value::bigint) into ids from pg_catalog.jsonb_array_elements_text(d -> 'transacao_ids') x;
      if d ? 'conciliacao_id' then
        resultado := public.reconcile_reopened_bank_statement_entry((d ->> 'conciliacao_id')::bigint, d ->> 'impressao',
          (d ->> 'data')::date, d ->> 'tipo', (d ->> 'valor')::numeric, ids[1], p_key, p_user_id, agora);
      elsif pg_catalog.cardinality(ids) > 1 then
        resultado := public.reconcile_bank_statement_entries((d ->> 'conta_id')::bigint, d ->> 'impressao',
          (d ->> 'data')::date, d ->> 'tipo', (d ->> 'valor')::numeric, ids, p_key, p_user_id, agora);
      else
        select * into lancamento from public.transacoes t where t.id = ids[1];
        if not found then raise exception using errcode = 'P0001', message = 'MUSE_TRANSACTION_NOT_FOUND'; end if;
        -- Um só lançamento: a RPC depende do que ele é, como no site.
        if lancamento.status = 'paga' then
          resultado := public.link_completed_bank_statement_entry((d ->> 'conta_id')::bigint, d ->> 'impressao',
            (d ->> 'data')::date, d ->> 'tipo', (d ->> 'valor')::numeric, ids[1], p_key, p_user_id, agora);
        elsif lancamento.descricao ~ '\[Destino:[0-9]+\]' then
          resultado := public.reconcile_bank_transfer_entry((d ->> 'conta_id')::bigint, d ->> 'impressao',
            (d ->> 'data')::date, d ->> 'tipo', (d ->> 'valor')::numeric, ids[1], p_key, p_user_id, agora);
        elsif lancamento.categoria_id is null then
          resultado := public.reconcile_bank_goal_entry((d ->> 'conta_id')::bigint, d ->> 'impressao',
            (d ->> 'data')::date, d ->> 'tipo', (d ->> 'valor')::numeric, ids[1], p_key, p_user_id, agora);
        elsif coalesce((d ->> 'excesso_como_juros')::boolean, false) then
          resultado := public.reconcile_bank_statement_excess_interest((d ->> 'conta_id')::bigint, d ->> 'impressao',
            (d ->> 'data')::date, d ->> 'tipo', (d ->> 'valor')::numeric, ids[1], p_key, p_user_id, agora);
        else
          resultado := public.reconcile_bank_statement_entry((d ->> 'conta_id')::bigint, d ->> 'impressao',
            (d ->> 'data')::date, d ->> 'tipo', (d ->> 'valor')::numeric, 'existing', ids[1], null, '', p_key, p_user_id, agora, false);
        end if;
      end if;
    elsif p_acao = 'conciliar_novo' then
      if pg_catalog.jsonb_array_length(d -> 'lancamentos') = 1 then
        resultado := public.reconcile_bank_statement_entry((d ->> 'conta_id')::bigint, d ->> 'impressao',
          (d ->> 'data')::date, d ->> 'tipo', (d ->> 'valor')::numeric, 'new', null,
          (d -> 'lancamentos' -> 0 ->> 'category_id')::bigint, d -> 'lancamentos' -> 0 ->> 'description', p_key, p_user_id, agora, false);
      else
        resultado := public.reconcile_bank_statement_new_entries((d ->> 'conta_id')::bigint, d ->> 'impressao',
          (d ->> 'data')::date, d ->> 'tipo', (d ->> 'valor')::numeric, d -> 'lancamentos', p_key, p_user_id, agora);
      end if;
    elsif p_acao = 'conciliar_fatura' then
      resultado := public.reconcile_bank_invoice_entry((d ->> 'conta_id')::bigint, d ->> 'impressao',
        (d ->> 'data')::date, (d ->> 'valor')::numeric, (d ->> 'cartao_id')::bigint, d ->> 'mes_fatura', p_key, p_user_id, agora);
    elsif p_acao = 'ignorar_movimentos' then
      resultado := public.ignore_bank_statement_entries((d ->> 'conta_id')::bigint, d -> 'movimentos', p_user_id);
    else
      raise exception using errcode = 'P0001', message = 'MUSE_INVALID_ACTION';
    end if;
    if coalesce((resultado ->> 'ok')::boolean, false) is not true then
      raise exception using errcode = 'P0001', message = 'MUSE_NOT_CONFIRMED';
    end if;
    resultado := resultado || pg_catalog.jsonb_build_object('conciliacao_id', resultado -> 'receipt_id');

  else
    raise exception using errcode = 'P0001', message = 'MUSE_INVALID_ACTION';
  end if;

  -- Volta ao papel original para gravar o recibo e a auditoria.
  perform pg_catalog.set_config('role', papel, true);
  resultado := resultado - 'ok' - 'replayed' - 'receipt_id';
  recibo := public.muse_recibo_fechar(p_user_id, p_acao, p_dados, p_key, resultado, copia);
  return pg_catalog.jsonb_build_object('ok', true, 'replayed', false, 'receipt_id', recibo, 'resultado', resultado);
end;
$_$;
ALTER FUNCTION "public"."muse_executar"("uuid", "text", "jsonb", "uuid") OWNER TO "postgres";
COMMENT ON FUNCTION "public"."muse_executar"("uuid", "text", "jsonb", "uuid") IS 'Escritas do Muse como o dono do token, com RLS, pelas RPCs do site, com recibo idempotente e auditoria. Só o service_role (Edge Function muse-ingest) pode chamar.';
REVOKE ALL ON FUNCTION "public"."muse_executar"("uuid", "text", "jsonb", "uuid") FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_executar"("uuid", "text", "jsonb", "uuid") TO "service_role";


CREATE OR REPLACE FUNCTION "public"."muse_consultar"("p_user_id" "uuid", "p_consulta" "text", "p_filtros" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY INVOKER
    SET "search_path" TO ''
    AS $_$
declare
  papel text := current_user;
  hoje date := (pg_catalog.clock_timestamp() at time zone 'America/Sao_Paulo')::date;
  f jsonb := coalesce(p_filtros, '{}'::jsonb);
  alvo bigint := (p_filtros ->> 'id')::bigint;
  limite integer := coalesce((p_filtros ->> 'limite')::integer, 50);
  pular integer := (coalesce((p_filtros ->> 'pagina')::integer, 1) - 1) * coalesce((p_filtros ->> 'limite')::integer, 50);
  -- Sem empresa_id, as listas trazem todos os espaços; null é o Pessoal.
  por_espaco boolean := coalesce(p_filtros ? 'empresa_id', false);
  espaco bigint := (p_filtros ->> 'empresa_id')::bigint;
  inicio date := (p_filtros ->> 'inicio')::date;
  fim date := (p_filtros ->> 'fim')::date;
  retrato jsonb;
  cartao public.cartoes%rowtype;
  mes_inicio date;
  ultimo_dia integer;
  plano record;
  saida jsonb;
begin
  perform public.muse_assumir_usuario(p_user_id);
  perform pg_catalog.set_config('role', 'authenticated', true);

  if p_consulta in ('contas', 'cartoes') then
    retrato := public.finance_ai_context_snapshot(hoje, pg_catalog.to_char(hoje, 'YYYY-MM'), array[]::integer[], null::bigint[], false);
  end if;

  if p_consulta = 'contas' then
    select pg_catalog.jsonb_build_object(
      'itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', c.id, 'nome', c.nome, 'cor', c.cor,
        'saldo_centavos', pg_catalog.round(coalesce(s.saldo, 0) * 100)::bigint,
        'saldo_inicial_centavos', pg_catalog.round(c.saldo_inicial * 100)::bigint,
        'arquivada', coalesce(c.arquivado, false), 'compartilhada', coalesce(c.compartilhado, false),
        'minha', c.user_id = p_user_id, 'empresa_id', c.empresa_id
      ) order by c.nome, c.id), '[]'::jsonb),
      'saldo_total_centavos', coalesce(pg_catalog.sum(pg_catalog.round(coalesce(s.saldo, 0) * 100)) filter (where not coalesce(c.arquivado, false)), 0)::bigint
    ) into saida
    from public.contas c
    left join (
      select (b.value ->> 'account_id')::bigint as conta, (b.value ->> 'balance')::numeric as saldo
      from pg_catalog.jsonb_array_elements(retrato -> 'account_balances') b
    ) s on s.conta = c.id
    where (not por_espaco or c.empresa_id is not distinct from espaco)
      and (coalesce((f ->> 'incluir_arquivados')::boolean, false) or not coalesce(c.arquivado, false));

  elsif p_consulta = 'categorias' then
    select pg_catalog.jsonb_build_object('itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', c.id, 'nome', c.nome, 'tipo', c.tipo, 'cor', c.cor, 'icone', c.icone, 'ativa', coalesce(c.ativa, 1) = 1,
      'meta_mensal_centavos', pg_catalog.round(c.meta_mensal * 100)::bigint,
      'limite_mensal_centavos', pg_catalog.round(c.limite_mensal * 100)::bigint, 'empresa_id', c.empresa_id
    ) order by c.tipo, c.nome, c.id), '[]'::jsonb)) into saida
    from public.categorias c
    where (not por_espaco or c.empresa_id is not distinct from espaco)
      and (not f ? 'tipo' or c.tipo in (f ->> 'tipo', 'ambos'))
      and (coalesce((f ->> 'incluir_arquivados')::boolean, false) or coalesce(c.ativa, 1) = 1);

  elsif p_consulta = 'cartoes' then
    select pg_catalog.jsonb_build_object('itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', c.id, 'nome', c.nome, 'cor', c.cor, 'ativo', c.ativo,
      'dia_fechamento', c.dia_fechamento, 'dia_vencimento', c.dia_vencimento,
      'limite_centavos', pg_catalog.round(c.limite * 100)::bigint,
      'limite_usado_centavos', pg_catalog.round((m.value ->> 'used_limit')::numeric * 100)::bigint,
      'limite_disponivel_centavos', pg_catalog.round((m.value ->> 'available_limit')::numeric * 100)::bigint,
      'empresa_id', c.empresa_id
    ) order by c.nome, c.id), '[]'::jsonb)) into saida
    from public.cartoes c
    left join pg_catalog.jsonb_array_elements(retrato -> 'card_metrics') m on (m.value ->> 'card_id')::bigint = c.id
    where (not por_espaco or c.empresa_id is not distinct from espaco)
      and (coalesce((f ->> 'incluir_arquivados')::boolean, false) or c.ativo);

  elsif p_consulta in ('fatura', 'faturas') then
    select * into cartao from public.cartoes c where c.id = alvo;
    if not found then raise exception using errcode = 'P0001', message = 'MUSE_CARD_NOT_FOUND'; end if;
    if p_consulta = 'faturas' then
      select pg_catalog.jsonb_build_object('cartao_id', cartao.id, 'itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'mes_fatura', x.mes_fatura, 'total_centavos', x.total, 'em_aberto_centavos', x.aberto, 'quantidade_itens', x.quantidade
      ) order by x.mes_fatura), '[]'::jsonb)) into saida
      from (
        select i.mes_fatura, pg_catalog.round(pg_catalog.sum(i.valor) * 100)::bigint as total,
          pg_catalog.round(coalesce(pg_catalog.sum(i.valor) filter (where not i.pago), 0) * 100)::bigint as aberto,
          pg_catalog.count(*) as quantidade
        from public.fatura_itens i
        where i.cartao_id = cartao.id
          and (inicio is null or i.mes_fatura >= pg_catalog.to_char(inicio, 'YYYY-MM'))
          and (fim is null or i.mes_fatura <= pg_catalog.to_char(fim, 'YYYY-MM'))
        group by i.mes_fatura order by i.mes_fatura limit limite offset pular
      ) x;
    else
      mes_inicio := ((f ->> 'mes_fatura') || '-01')::date;
      ultimo_dia := extract(day from (mes_inicio + interval '1 month - 1 day'))::integer;
      select pg_catalog.jsonb_build_object(
        'cartao_id', cartao.id, 'cartao', cartao.nome, 'mes_fatura', f ->> 'mes_fatura',
        'fechamento', mes_inicio + least(cartao.dia_fechamento, ultimo_dia) - 1,
        'vencimento', mes_inicio + least(cartao.dia_vencimento, ultimo_dia) - 1,
        'fechada', hoje > mes_inicio + least(cartao.dia_fechamento, ultimo_dia) - 1,
        'total_centavos', pg_catalog.round(coalesce(pg_catalog.sum(i.valor), 0) * 100)::bigint,
        'em_aberto_centavos', pg_catalog.round(coalesce(pg_catalog.sum(i.valor) filter (where not i.pago), 0) * 100)::bigint,
        'paga', pg_catalog.count(*) > 0 and pg_catalog.bool_and(i.pago),
        'itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', i.id, 'descricao', i.descricao, 'valor_centavos', pg_catalog.round(i.valor * 100)::bigint, 'data_compra', i.data_compra,
          'parcela_atual', i.parcela_atual, 'total_parcelas', i.total_parcelas, 'grupo_parcela_id', i.grupo_parcela_id,
          'fixa', i.descricao like '%(Fixa)', 'categoria_id', i.categoria_id, 'contato_id', i.contato_id, 'pago', i.pago
        ) order by i.data_compra, i.id) filter (where i.id is not null), '[]'::jsonb),
        'pagamentos', coalesce((
          select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'transacao_id', t.id, 'valor_centavos', pg_catalog.round(t.valor * 100)::bigint, 'data', t.data_realizacao, 'conta_id', t.conta_id
          ) order by t.data_realizacao, t.id)
          from public.transacoes t
          where pg_catalog.strpos(t.descricao, '[PagFatura:' || cartao.id || ':' || (f ->> 'mes_fatura') || ':') > 0
        ), '[]'::jsonb)
      ) into saida
      from public.fatura_itens i
      where i.cartao_id = cartao.id and i.mes_fatura = f ->> 'mes_fatura';
    end if;

  elsif p_consulta = 'lancamentos' then
    with filtrados as (
      select t.id, t.tipo, t.valor, t.status, t.data_vencimento, t.data_realizacao, t.conta_id, t.categoria_id, t.contato_id,
        t.incerta, t.descricao, t.user_id, c.empresa_id,
        case when f ->> 'data' = 'realizacao' then t.data_realizacao else t.data_vencimento end as data_usada,
        case when t.descricao like '%[PagFatura:%' then 'pagamento_fatura'
          when t.descricao ~ '\[Objetivo:' or t.descricao ~* '^\[Transf\.\]\s*(Guardar em|Resgate de):' then 'objetivo'
          when t.descricao like '[Transf.]%' then 'transferencia' else 'comum' end as natureza
      from public.transacoes t
      left join public.contas c on c.id = t.conta_id
      where t.transacao_pai_id is null
        and (alvo is null or t.id = alvo)
        and (not f ? 'status' or t.status = f ->> 'status')
        and (not f ? 'tipo' or t.tipo = f ->> 'tipo')
        and (not f ? 'conta_id' or t.conta_id = (f ->> 'conta_id')::bigint)
        and (not f ? 'categoria_id' or t.categoria_id = (f ->> 'categoria_id')::bigint)
        and (not f ? 'contato_id' or t.contato_id = (f ->> 'contato_id')::bigint)
        and (not f ? 'texto' or pg_catalog.strpos(pg_catalog.lower(t.descricao), pg_catalog.lower(f ->> 'texto')) > 0)
        and (not por_espaco or c.empresa_id is not distinct from espaco)
    ), no_periodo as (
      select * from filtrados x
      where (inicio is null or x.data_usada >= inicio) and (fim is null or x.data_usada <= fim)
        and (not f ? 'natureza' or x.natureza = f ->> 'natureza')
    ), pagina as (
      select x.*, pg_catalog.row_number() over (
        order by case when f ->> 'ordem' = 'asc' then x.data_usada end asc, case when f ->> 'ordem' is distinct from 'asc' then x.data_usada end desc, x.id desc
      ) as posicao
      from no_periodo x
      order by posicao limit limite offset pular
    )
    select pg_catalog.jsonb_build_object(
      'total', (select pg_catalog.count(*) from no_periodo),
      'itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', x.id, 'tipo', x.tipo, 'natureza', x.natureza,
        'descricao', pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.regexp_replace(x.descricao, '\s*\[(Serie|Destino|Objetivo|PagFatura|SaldoParcial)[^]]*\]', '', 'g'), '^\[Transf\.\]\s*', '')),
        'valor_centavos', pg_catalog.round(x.valor * 100)::bigint, 'status', x.status,
        'data_vencimento', x.data_vencimento, 'data_realizacao', x.data_realizacao,
        'conta_id', x.conta_id, 'conta_destino_id', (pg_catalog.regexp_match(x.descricao, '\[Destino:([0-9]+)\]'))[1]::bigint,
        'categoria_id', x.categoria_id, 'contato_id', x.contato_id, 'incerta', x.incerta,
        'serie', x.descricao ~ '\[Serie:', 'minha', x.user_id = p_user_id, 'empresa_id', x.empresa_id,
        'pago_centavos', case when coalesce(r.payment_count, 0) > 0 then pg_catalog.round(r.paid_total * 100)::bigint end,
        'restante_centavos', case when coalesce(r.payment_count, 0) > 0 then pg_catalog.round(r.remaining_value * 100)::bigint end
      ) order by x.posicao), '[]'::jsonb)
    ) into saida
    from pagina x
    left join public.list_transaction_payment_summaries((select pg_catalog.array_agg(p.id) from pagina p)) r on r.root_transaction_id = x.id;

  elsif p_consulta = 'historico_pagamento' then
    if not exists (select 1 from public.transacoes t where t.id = alvo) then
      raise exception using errcode = 'P0001', message = 'MUSE_TRANSACTION_NOT_FOUND';
    end if;
    select pg_catalog.jsonb_build_object('transacao_id', alvo, 'pagamentos', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'pagamento_id', p.value -> 'payment_id', 'ordem', p.value -> 'payment_sequence',
      'valor_centavos', pg_catalog.round((p.value ->> 'value')::numeric * 100)::bigint,
      'data_realizacao', p.value -> 'realization_date',
      'ajuste', case p.value ->> 'adjustment_type' when 'interest' then 'juros' when 'discount' then 'desconto' end,
      'ajuste_centavos', pg_catalog.round((p.value ->> 'adjustment_value')::numeric * 100)::bigint,
      'estornado', coalesce(p.value ->> 'reopened_at', '') <> ''
    )), '[]'::jsonb)) into saida
    from pg_catalog.jsonb_array_elements(public.get_transaction_payment_history(alvo) -> 'payments') p;

  elsif p_consulta = 'objetivos' then
    select pg_catalog.jsonb_build_object('itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', g.id, 'nome', g.nome, 'meta_centavos', pg_catalog.round(g.meta_valor * 100)::bigint,
      'saldo_centavos', pg_catalog.round(coalesce(g.saldo_atual, 0) * 100)::bigint, 'data_prazo', g.data_prazo,
      'cor', g.cor, 'icone', g.icone, 'arquivado', coalesce(g.arquivado, false), 'compartilhado', coalesce(g.compartilhado, false),
      'minha', g.user_id = p_user_id, 'empresa_id', g.empresa_id,
      'rendimento_total_centavos', coalesce((select pg_catalog.round(pg_catalog.sum(r.valor) * 100) from public.caixinha_rendimentos r where r.caixinha_id = g.id), 0)::bigint
    ) order by g.nome, g.id), '[]'::jsonb)) into saida
    from public.caixinhas g
    where (not por_espaco or g.empresa_id is not distinct from espaco)
      and (coalesce((f ->> 'incluir_arquivados')::boolean, false) or not coalesce(g.arquivado, false));

  elsif p_consulta = 'rendimentos' then
    select pg_catalog.jsonb_build_object('itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'objetivo_id', r.caixinha_id, 'data', r.data, 'valor_centavos', pg_catalog.round(r.valor * 100)::bigint,
      'saldo_anterior_centavos', pg_catalog.round(r.saldo_anterior * 100)::bigint,
      'saldo_informado_centavos', pg_catalog.round(r.saldo_informado * 100)::bigint
    ) order by r.data desc, r.id desc), '[]'::jsonb)) into saida
    from (
      select * from public.caixinha_rendimentos r
      where (alvo is null or r.caixinha_id = alvo) and (inicio is null or r.data >= inicio) and (fim is null or r.data <= fim)
      order by r.data desc, r.id desc limit limite offset pular
    ) r;

  elsif p_consulta = 'contatos' then
    select pg_catalog.jsonb_build_object('itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', c.id, 'empresa_id', c.empresa_id, 'tipo', c.tipo, 'nome', c.nome, 'documento', c.documento, 'email', c.email,
      'telefone', c.telefone, 'observacao', c.observacao, 'arquivado', c.arquivado
    ) order by c.nome, c.id), '[]'::jsonb)) into saida
    from (
      select * from public.contatos c
      where (not por_espaco or c.empresa_id = espaco)
        and (not f ? 'texto' or pg_catalog.strpos(pg_catalog.lower(c.nome), pg_catalog.lower(f ->> 'texto')) > 0)
        and (coalesce((f ->> 'incluir_arquivados')::boolean, false) or not c.arquivado)
      order by c.nome, c.id limit limite offset pular
    ) c;

  elsif p_consulta = 'empresas' then
    select pg_catalog.jsonb_build_object('itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', e.id, 'nome', e.nome, 'documento', e.documento, 'cor', e.cor, 'arquivada', e.arquivada
    ) order by e.nome, e.id), '[]'::jsonb)) into saida
    from public.empresas e
    where coalesce((f ->> 'incluir_arquivados')::boolean, false) or not e.arquivada;

  elsif p_consulta = 'parceria' then
    select pg_catalog.jsonb_build_object(
      'parcerias', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', p.id, 'status', p.status, 'enviado_por_mim', p.solicitante_id = p_user_id,
        'parceiro', public.get_user_name(case when p.solicitante_id = p_user_id then p.convidado_id else p.solicitante_id end)
      ) order by p.id) from public.parcerias p), '[]'::jsonb),
      'contas_compartilhadas', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', c.id, 'nome', c.nome, 'minha', c.user_id = p_user_id) order by c.nome)
        from public.contas c where coalesce(c.compartilhado, false)), '[]'::jsonb),
      'objetivos_compartilhados', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', g.id, 'nome', g.nome, 'minha', g.user_id = p_user_id) order by g.nome)
        from public.caixinhas g where coalesce(g.compartilhado, false)), '[]'::jsonb),
      'decisoes_de_conta', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', x.id, 'nome', x.nome, 'saldo_centavos', pg_catalog.round(x.saldo_final * 100)::bigint)) from public.get_minhas_decisoes_conta_dissolucao() x), '[]'::jsonb),
      'decisoes_de_objetivo', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', x.id, 'nome', x.nome, 'saldo_disponivel_centavos', pg_catalog.round(x.saldo_disponivel * 100)::bigint)) from public.get_minhas_decisoes_caixinha() x), '[]'::jsonb),
      'resumo_da_separacao_id', (select x.resumo_id from public.get_meu_resumo_dissolucao() x limit 1)
    ) into saida;

  elsif p_consulta = 'resumo' then
    -- Um espaço por vez, como no site: sem empresa_id, é o Pessoal.
    with comuns as (
      -- Ficam fora: transferências, movimentos de objetivo e pagamentos de
      -- fatura (as compras do cartão entram à parte, pela data da compra).
      select t.tipo, t.valor, t.status, t.categoria_id, t.conta_id
      from public.transacoes t
      join public.contas c on c.id = t.conta_id
      where c.empresa_id is not distinct from espaco
        and t.descricao not like '%[Transf.]%' and t.descricao !~ '\[(Destino|Objetivo|PagFatura):'
        and (case when t.status = 'paga' then coalesce(t.data_realizacao, t.data_vencimento) else t.data_vencimento end) between inicio and fim
    ), compras as (
      select i.valor, i.categoria_id from public.fatura_itens i
      join public.cartoes k on k.id = i.cartao_id
      where k.empresa_id is not distinct from espaco and i.categoria_id is not null and i.data_compra between inicio and fim
    ), por_categoria as (
      select x.tipo, x.categoria_id, pg_catalog.sum(x.realizado) as realizado, pg_catalog.sum(x.previsto) as previsto
      from (
        select m.tipo, m.categoria_id, case when m.status = 'paga' then m.valor else 0 end as realizado, m.valor as previsto from comuns m
        union all select 'despesa', b.categoria_id, b.valor, b.valor from compras b
      ) x group by x.tipo, x.categoria_id
    ), por_conta as (
      select m.conta_id,
        coalesce(pg_catalog.sum(m.valor) filter (where m.tipo = 'receita' and m.status = 'paga'), 0) as receitas,
        coalesce(pg_catalog.sum(m.valor) filter (where m.tipo = 'despesa' and m.status = 'paga'), 0) as despesas
      from comuns m group by m.conta_id
    ), totais as (
      select
        coalesce(pg_catalog.sum(m.valor) filter (where m.tipo = 'receita' and m.status = 'paga'), 0) as receitas,
        coalesce(pg_catalog.sum(m.valor) filter (where m.tipo = 'despesa' and m.status = 'paga'), 0) as despesas,
        coalesce(pg_catalog.sum(m.valor) filter (where m.tipo = 'receita' and m.status <> 'paga'), 0) as receitas_pendentes,
        coalesce(pg_catalog.sum(m.valor) filter (where m.tipo = 'despesa' and m.status <> 'paga'), 0) as despesas_pendentes
      from comuns m
    )
    select pg_catalog.jsonb_build_object(
      'inicio', inicio, 'fim', fim, 'empresa_id', espaco,
      'receitas_centavos', pg_catalog.round(x.receitas * 100)::bigint,
      'despesas_centavos', pg_catalog.round(x.despesas * 100)::bigint,
      'saldo_centavos', pg_catalog.round((x.receitas - x.despesas) * 100)::bigint,
      'receitas_pendentes_centavos', pg_catalog.round(x.receitas_pendentes * 100)::bigint,
      'despesas_pendentes_centavos', pg_catalog.round(x.despesas_pendentes * 100)::bigint,
      'compras_no_cartao_centavos', (select pg_catalog.round(coalesce(pg_catalog.sum(b.valor), 0) * 100)::bigint from compras b),
      'por_categoria', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'categoria_id', p.categoria_id, 'categoria', coalesce(g.nome, 'Sem categoria'), 'tipo', p.tipo,
        'realizado_centavos', pg_catalog.round(p.realizado * 100)::bigint, 'previsto_centavos', pg_catalog.round(p.previsto * 100)::bigint
      ) order by p.tipo, p.previsto desc) from por_categoria p left join public.categorias g on g.id = p.categoria_id), '[]'::jsonb),
      'por_conta', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'conta_id', p.conta_id, 'conta', c.nome, 'receitas_centavos', pg_catalog.round(p.receitas * 100)::bigint,
        'despesas_centavos', pg_catalog.round(p.despesas * 100)::bigint
      ) order by c.nome) from por_conta p join public.contas c on c.id = p.conta_id), '[]'::jsonb)
    ) into saida from totais x;

  elsif p_consulta = 'notificacoes' then
    select pg_catalog.jsonb_build_object('itens', coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'id', n.id, 'tipo', n.tipo, 'titulo', n.titulo, 'mensagem', n.mensagem, 'criada_em', n.criada_em, 'lida', n.lida_em is not null
    ) order by n.criada_em desc, n.id desc), '[]'::jsonb)) into saida
    from public.notificacoes_sistema n;

  elsif p_consulta = 'plano' then
    select * into plano from public.get_my_entitlement();
    saida := pg_catalog.jsonb_build_object('plano', plano.plan, 'limites_ativos', coalesce(plano.limits_enabled, false),
      'uso', public.get_my_plan_usage());

  elsif p_consulta = 'conciliacao' then
    select pg_catalog.jsonb_build_object(
      'movimentos', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'conciliacao_id', x.receipt_id, 'conta_id', x.account_id, 'impressao', x.entry_fingerprint,
        'valor_centavos', pg_catalog.round(x.entry_amount * 100)::bigint, 'conciliado_centavos', pg_catalog.round(x.reconciled_amount * 100)::bigint
      ) order by x.receipt_id desc) from public.list_bank_reconciliation_progress() x), '[]'::jsonb),
      'transacoes_conciliadas', coalesce((select pg_catalog.jsonb_agg(x.transaction_id order by x.transaction_id) from public.list_bank_reconciled_transaction_ids() x), '[]'::jsonb),
      'transferencias_a_conciliar', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'transacao_id', x.transaction_id, 'conta_id', x.account_id, 'tipo', x.entry_type, 'descricao', x.description,
        'data_vencimento', x.due_date, 'valor_centavos', pg_catalog.round(x.amount * 100)::bigint
      ) order by x.due_date) from public.list_pending_bank_transfer_counterparts() x), '[]'::jsonb)
    ) into saida;

  else
    raise exception using errcode = 'P0001', message = 'MUSE_INVALID_ACTION';
  end if;

  perform pg_catalog.set_config('role', papel, true);
  return saida;
end;
$_$;
ALTER FUNCTION "public"."muse_consultar"("uuid", "text", "jsonb") OWNER TO "postgres";
COMMENT ON FUNCTION "public"."muse_consultar"("uuid", "text", "jsonb") IS 'Leituras do Muse como o dono do token, com RLS. Não grava nada. Só o service_role (Edge Function muse-ingest) pode chamar.';
REVOKE ALL ON FUNCTION "public"."muse_consultar"("uuid", "text", "jsonb") FROM PUBLIC, "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_consultar"("uuid", "text", "jsonb") TO "service_role";


CREATE OR REPLACE FUNCTION "public"."get_my_plan_usage"() RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare caller uuid := auth.uid(); plan_name text; month_start date := pg_catalog.date_trunc('month', current_date)::date;
begin
  if caller is null then raise exception using errcode = '42501', message = 'authentication required'; end if;
  plan_name := private.finflow_plan_for_user(caller);
  return pg_catalog.jsonb_build_object(
    'plan', plan_name,
    'limits', case plan_name when 'premium' then pg_catalog.jsonb_build_object('transactions',null,'accounts',null,'cards',null,'goals',null,'categories_per_type',null)
      when 'smart' then pg_catalog.jsonb_build_object('transactions',150,'accounts',5,'cards',3,'goals',3,'categories_per_type',14)
      else pg_catalog.jsonb_build_object('transactions',40,'accounts',2,'cards',1,'goals',1,'categories_per_type',7) end,
    'usage', pg_catalog.jsonb_build_object(
      'transactions', (select pg_catalog.count(*) from public.transacoes t where t.user_id=caller and t.transacao_pai_id is null and coalesce(t.descricao,'') not like '%[PagFatura:%' and t.data_vencimento >= month_start and t.data_vencimento < month_start + interval '1 month') + (select pg_catalog.count(*) from public.fatura_itens i where i.user_id=caller and i.categoria_id is not null and i.mes_fatura=pg_catalog.to_char(month_start,'YYYY-MM')),
      'accounts', private.finflow_account_usage(caller),
      'cards', (select pg_catalog.count(*) from public.cartoes c where c.user_id=caller and coalesce(c.ativo,true)),
      'goals', (select pg_catalog.count(*) from public.caixinhas g where g.user_id=caller and not coalesce(g.arquivado,false))
    ));
end;
$$;
ALTER FUNCTION "public"."get_my_plan_usage"() OWNER TO "postgres";
