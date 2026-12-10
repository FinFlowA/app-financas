-- Exclusão de lançamento pelo Muse (complemento de 20261209120000_ingestao_muse.sql).
--
-- O Muse corrige um lançamento errado excluindo-o e criando de novo. A Edge
-- Function `muse-ingest` (ação "excluir") chama esta função com o service_role;
-- ninguém mais pode chamá-la.
--
--   * public.muse_delete_transaction: age como o dono do token só dentro desta
--     transação e chama a RPC canônica public.execute_manual_financial_action
--     ('delete_transaction', series_scope 'one'), a mesma do botão Excluir do
--     site. Valem as regras dela: dono ou parceiro de conta compartilhada,
--     pagamento de fatura só por estorno, lock por usuário, teto por hora e
--     recibo idempotente (mesma chave e mesmo lançamento devolvem o recibo,
--     mesmo depois de excluído; outra coisa com a mesma chave é conflito).
--   * Antes da RPC, o Muse só exclui receita ou despesa ÚNICA: transferências,
--     movimentos de objetivo, pagamentos de fatura, parcelas e fixas (série
--     nova ou antiga) ficam para o app e o site. Pendente ou concluído: os dois
--     podem, como no site (o concluído só individualmente, que é o único
--     alcance usado aqui).
--   * A marcação de origem em ai_transaction_origins sai junto com o
--     lançamento (ON DELETE CASCADE); o registro fica em ai_action_audit
--     ('muse_delete_transaction'), com uma cópia do que foi excluído.
--
-- Reverter: drop function public.muse_delete_transaction(uuid, bigint, uuid).

CREATE OR REPLACE FUNCTION "public"."muse_delete_transaction"("p_user_id" "uuid", "p_transaction_id" bigint, "p_idempotency_key" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  linha public.transacoes%rowtype;
  copia jsonb;
  resposta jsonb;
  reaplicado boolean;
  pedido jsonb;
begin
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception using errcode = 'P0001', message = 'MUSE_USER_NOT_FOUND';
  end if;
  if p_transaction_id is null or p_transaction_id <= 0 or p_idempotency_key is null then
    raise exception using errcode = 'P0001', message = 'MUSE_INVALID_REQUEST';
  end if;
  pedido := pg_catalog.jsonb_build_object('transaction_id', p_transaction_id, 'series_scope', 'one');

  -- Com recibo desta chave, a RPC decide: mesmo pedido devolve o recibo
  -- (mesmo com o lançamento já excluído); outro pedido é conflito.
  if not exists (
    select 1 from private.offline_action_receipts r
    where r.user_id = p_user_id and r.idempotency_key = p_idempotency_key
  ) then
    select * into linha from public.transacoes t where t.id = p_transaction_id;
    if not found then
      raise exception using errcode = 'P0001', message = 'MUSE_TRANSACTION_NOT_FOUND';
    end if;
    if linha.user_id <> p_user_id and not exists (
      select 1 from public.contas c
      where c.id = linha.conta_id and coalesce(c.compartilhado, false) and public.is_parceiro(c.user_id, p_user_id)
    ) then
      raise exception using errcode = 'P0001', message = 'MUSE_TRANSACTION_NOT_ALLOWED';
    end if;
    if linha.tipo not in ('receita', 'despesa')
       or linha.categoria_id is null
       or linha.transacao_pai_id is not null
       or coalesce(linha.descricao, '') like '[Transf.]%'
       or coalesce(linha.descricao, '') ~ '\[(Objetivo|PagFatura|Serie|Destino):'
       or coalesce(linha.descricao, '') ~ '\((Fixa|[0-9]+/[0-9]+)'
       or exists (select 1 from public.transacoes f where f.transacao_pai_id = linha.id) then
      raise exception using errcode = 'P0001', message = 'MUSE_DELETE_NOT_SUPPORTED';
    end if;
    copia := pg_catalog.jsonb_build_object(
      'transaction_id', linha.id, 'tipo', linha.tipo, 'valor', linha.valor, 'status', linha.status,
      'descricao', linha.descricao, 'data_vencimento', linha.data_vencimento,
      'conta_id', linha.conta_id, 'categoria_id', linha.categoria_id,
      'origem', (select o.source from public.ai_transaction_origins o where o.transaction_id = linha.id)
    );
  end if;

  -- Age como o dono do token apenas nesta transação (mesmo padrão da criação).
  perform pg_catalog.set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform pg_catalog.set_config('request.jwt.claim.role', 'authenticated', true);
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_user_id, 'role', 'authenticated')::text,
    true
  );

  resposta := public.execute_manual_financial_action(
    'delete_transaction', pedido, p_idempotency_key, p_user_id, pg_catalog.clock_timestamp()
  );
  if coalesce((resposta ->> 'ok')::boolean, false) is not true then
    return resposta;
  end if;
  reaplicado := coalesce((resposta ->> 'replayed')::boolean, false);

  insert into public.ai_action_audit (user_id, action_type, event_type, payload_snapshot, result, idempotency_key)
  values (
    p_user_id,
    'muse_delete_transaction',
    case when reaplicado then 'replayed' else 'succeeded' end,
    pedido || pg_catalog.jsonb_build_object('excluido', copia),
    resposta,
    p_idempotency_key::text
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'replayed', reaplicado,
    'receipt_id', resposta ->> 'receipt_id',
    'transaction_id', p_transaction_id,
    'status', 'excluida'
  );
end;
$$;

ALTER FUNCTION "public"."muse_delete_transaction"("p_user_id" "uuid", "p_transaction_id" bigint, "p_idempotency_key" "uuid") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."muse_delete_transaction"("p_user_id" "uuid", "p_transaction_id" bigint, "p_idempotency_key" "uuid") IS 'Exclusão pelo Muse: exclui receita ou despesa única do usuário do token pela RPC canônica, com auditoria. Só o service_role (Edge Function muse-ingest) pode chamar.';

REVOKE ALL ON FUNCTION "public"."muse_delete_transaction"("p_user_id" "uuid", "p_transaction_id" bigint, "p_idempotency_key" "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."muse_delete_transaction"("p_user_id" "uuid", "p_transaction_id" bigint, "p_idempotency_key" "uuid") FROM "anon", "authenticated";
GRANT EXECUTE ON FUNCTION "public"."muse_delete_transaction"("p_user_id" "uuid", "p_transaction_id" bigint, "p_idempotency_key" "uuid") TO "service_role";
