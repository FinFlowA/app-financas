-- API completa do usuário pelo Muse (migration 20261216120000_muse_api_completa.sql).
--
-- Cada `prova` executa uma ação como o dono do token e confere, de uma vez: o
-- resultado, o replay (mesma chave e mesmo pedido devolvem o mesmo recibo), o
-- conflito (mesma chave com outro pedido) e a auditoria com origem 'muse'.
-- `recusa` confere pedidos que não podem passar (dono errado, estado errado).
-- Rodam no CI num banco vazio com todas as migrations e desfazem tudo no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(171);

-- ------------------------------------------------------------ preparação
insert into auth.users (id, email, raw_user_meta_data, created_at)
select ('f0000000-0000-4000-8000-0000000000' || u.sufixo)::uuid, 'muse-api-' || u.sufixo || '@finflow.test',
  '{"nome_usuario":"Teste","termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()
from (values ('e1'), ('e2'), ('e3')) u(sufixo);
insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);
select set_config('t.hoje', (now() at time zone 'America/Sao_Paulo')::date::text, true);
select set_config('t.mes', to_char(current_setting('t.hoje')::date, 'YYYY-MM'), true);

create function pg_temp.hoje(dias integer default 0) returns text language sql as
$$ select (current_setting('t.hoje')::date + dias)::text $$;
create function pg_temp.usuario(sufixo text) returns uuid language sql as
$$ select ('f0000000-0000-4000-8000-0000000000' || sufixo)::uuid $$;
-- Campo do resultado de uma ação já provada.
create function pg_temp.r(nome text, campo text default 'id') returns bigint language sql as
$$ select (current_setting('r.' || nome)::jsonb #>> string_to_array(campo, '.'))::bigint $$;

create function pg_temp.executar(quem text, acao text, dados jsonb, chave text) returns jsonb language plpgsql as $$
declare saida jsonb;
begin
  perform set_config('role', 'service_role', true);
  saida := public.muse_executar(pg_temp.usuario(quem), acao, dados, md5(chave)::uuid);
  if current_user <> 'service_role' then raise exception 'o papel original não voltou: %', current_user; end if;
  perform set_config('role', 'none', true);
  return saida;
end $$;

create function pg_temp.consultar(quem text, consulta text, filtros jsonb default '{}') returns jsonb language plpgsql as $$
declare saida jsonb;
begin
  perform set_config('role', 'service_role', true);
  saida := public.muse_consultar(pg_temp.usuario(quem), consulta, filtros);
  if current_user <> 'service_role' then raise exception 'o papel original não voltou: %', current_user; end if;
  perform set_config('role', 'none', true);
  return saida;
end $$;

create function pg_temp.prova(nome text, quem text, acao text, dados jsonb, trecho jsonb default '{}') returns text language plpgsql as $$
declare
  feito jsonb; repetido jsonb; conflito text := 'nenhum erro';
begin
  begin
    feito := pg_temp.executar(quem, acao, dados, nome);
  exception when others then
    return ok(false, acao || ' (' || nome || '): ' || sqlerrm);
  end;
  perform set_config('r.' || nome, (feito -> 'resultado')::text, true);
  repetido := pg_temp.executar(quem, acao, dados, nome);
  begin
    perform pg_temp.executar(quem, acao, dados || '{"outro":1}', nome);
  exception when others then conflito := sqlerrm;
  end;
  return is(
    jsonb_build_object('ok', feito -> 'ok', 'novo', feito -> 'replayed', 'trecho', (feito -> 'resultado') @> trecho,
      'replay', repetido -> 'replayed', 'mesmo_recibo', repetido -> 'receipt_id' = feito -> 'receipt_id',
      'mesmo_resultado', repetido -> 'resultado' = feito -> 'resultado', 'conflito', conflito,
      'auditoria', (select count(*) from public.ai_action_audit a where a.user_id = pg_temp.usuario(quem) and a.action_type = 'muse_' || acao
        and a.idempotency_key = md5(nome)::uuid::text and a.event_type = 'succeeded' and a.payload_snapshot ->> 'origem' = 'muse')),
    '{"ok":true,"novo":false,"trecho":true,"replay":true,"mesmo_recibo":true,"mesmo_resultado":true,"conflito":"OFFLINE_IDEMPOTENCY_CONFLICT","auditoria":1}'::jsonb,
    acao || ' (' || nome || '): feito, replay, conflito e auditoria');
end $$;

create function pg_temp.recusa(quem text, acao text, dados jsonb, erro text, rotulo text) returns text language plpgsql as $$
declare veio text := 'nenhum erro';
begin
  begin
    perform pg_temp.executar(quem, acao, dados, 'recusa ' || rotulo);
  exception when others then veio := sqlerrm;
  end;
  return ok(veio ~ erro, acao || ' recusada: ' || rotulo || ' (' || veio || ')');
end $$;

create function pg_temp.saldo(conta text) returns bigint language sql as $$
  select (c ->> 'saldo_centavos')::bigint from jsonb_array_elements(pg_temp.consultar('e1', 'contas') -> 'itens') c where (c ->> 'id')::bigint = pg_temp.r(conta)
$$;

-- ------------------------------------------------------------- permissões
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000e1","role":"authenticated"}', true);
select throws_ok($$select public.muse_executar('f0000000-0000-4000-8000-0000000000e1', 'criar_conta', '{}', gen_random_uuid())$$, '42501', null, 'Usuário logado não chama muse_executar');
select throws_ok($$select public.muse_consultar('f0000000-0000-4000-8000-0000000000e1', 'contas', '{}')$$, '42501', null, 'Usuário logado não chama muse_consultar');
select throws_ok($$select public.muse_assumir_usuario('f0000000-0000-4000-8000-0000000000e2')$$, '42501', null, 'Usuário logado não assume outra identidade');
select throws_ok($$select public.muse_recibo_abrir('f0000000-0000-4000-8000-0000000000e1', 'x', '{}', gen_random_uuid())$$, '42501', null, 'Usuário logado não abre recibo');
select throws_ok($$select public.muse_recibo_fechar('f0000000-0000-4000-8000-0000000000e1', 'x', '{}', gen_random_uuid(), '{}', '{}')$$, '42501', null, 'Usuário logado não grava recibo');
set local role anon;
select throws_ok($$select public.muse_executar('f0000000-0000-4000-8000-0000000000e1', 'criar_conta', '{}', gen_random_uuid())$$, '42501', null, 'Visitante não chama muse_executar');
reset role;

-- -------------------------------------------------------------- cadastros
select pg_temp.prova('corrente', 'e1', 'criar_conta', '{"passos":[{"name":"Corrente","initial_balance":1000}]}');
select pg_temp.prova('reserva', 'e1', 'criar_conta', '{"passos":[{"name":"Reserva"}]}');
select pg_temp.prova('mercado', 'e1', 'criar_categoria', '{"passos":[{"type":"despesa","name":"Mercado API","monthly_limit":500}]}');
select pg_temp.prova('salario', 'e1', 'criar_categoria', '{"passos":[{"type":"receita","name":"Salário API"}]}');
select pg_temp.prova('cartao', 'e1', 'criar_cartao', '{"passos":[{"name":"Nubank API","value":5000,"due_day":10,"closing_day":31}]}');
select pg_temp.prova('viagem', 'e1', 'criar_objetivo', '{"passos":[{"name":"Viagem","target_amount":5000,"initial_balance":100}]}');
select pg_temp.prova('empresa', 'e1', 'criar_empresa', '{"nome":"Loja","documento":"00.000.000/0001-00"}');
select pg_temp.prova('conta_loja', 'e1', 'criar_conta', jsonb_build_object('passos', jsonb_build_array('{"name":"Caixa da loja"}'::jsonb), 'empresa_id', pg_temp.r('empresa')));
select pg_temp.prova('compras_loja', 'e1', 'criar_categoria', jsonb_build_object('passos', jsonb_build_array('{"type":"despesa","name":"Estoque"}'::jsonb), 'empresa_id', pg_temp.r('empresa')));
select pg_temp.prova('cartao_loja', 'e1', 'criar_cartao', jsonb_build_object('passos', jsonb_build_array('{"name":"Cartão da loja","value":3000,"due_day":10,"closing_day":31}'::jsonb), 'empresa_id', pg_temp.r('empresa')));
select pg_temp.prova('fornecedor', 'e1', 'criar_contato', jsonb_build_object('empresa_id', pg_temp.r('empresa'), 'tipo', 'fornecedor', 'nome', 'Atacado'));
select is((select empresa_id from public.cartoes where id = pg_temp.r('cartao_loja')), pg_temp.r('empresa'), 'Cartão criado dentro da empresa');

select pg_temp.prova('editar_conta', 'e1', 'editar_conta', jsonb_build_object('id', pg_temp.r('corrente'), 'passos', jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.r('corrente'), 'field', 'name', 'new_value', 'Nubank'),
  jsonb_build_object('account_id', pg_temp.r('corrente'), 'field', 'color', 'new_value', '#112233'))));
select is((select nome || cor from public.contas where id = pg_temp.r('corrente')), 'Nubank#112233', 'Edição com dois campos, de uma vez');
select is((select antes ->> 'nome' from private.muse_recibos where acao = 'editar_conta'), 'Corrente', 'O recibo guarda como era antes');
select pg_temp.prova('editar_categoria', 'e1', 'editar_categoria', jsonb_build_object('id', pg_temp.r('mercado'), 'passos', jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.r('mercado'), 'field', 'monthly_limit', 'new_value', 'clear'))));
select is((select limite_mensal from public.categorias where id = pg_temp.r('mercado')), null, 'Limite mensal removido');
select pg_temp.prova('editar_cartao', 'e1', 'editar_cartao', jsonb_build_object('id', pg_temp.r('cartao'), 'passos', jsonb_build_array(
  jsonb_build_object('card_id', pg_temp.r('cartao'), 'field', 'value', 'new_value', 6000))));
select pg_temp.prova('editar_objetivo', 'e1', 'editar_objetivo', jsonb_build_object('id', pg_temp.r('viagem'), 'passos', jsonb_build_array(
  jsonb_build_object('goal_id', pg_temp.r('viagem'), 'field', 'target_amount', 'new_value', 6000))));
select pg_temp.prova('editar_contato', 'e1', 'editar_contato', jsonb_build_object('id', pg_temp.r('fornecedor'), 'telefone', '11 99999-0000', 'email', null));
select pg_temp.prova('editar_empresa', 'e1', 'editar_empresa', jsonb_build_object('id', pg_temp.r('empresa'), 'nome', 'Loja da esquina'));

-- Um passo inválido desfaz os anteriores.
select pg_temp.recusa('e1', 'editar_conta', jsonb_build_object('id', pg_temp.r('corrente'), 'passos', jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.r('corrente'), 'field', 'name', 'new_value', 'Pela metade'),
  jsonb_build_object('account_id', pg_temp.r('corrente'), 'field', 'nao_existe', 'new_value', 1))), 'AI_INVALID_FIELD', 'campo inválido no segundo passo');
select is((select nome from public.contas where id = pg_temp.r('corrente')), 'Nubank', 'Nada fica pela metade');

-- ------------------------------------------------------------ lançamentos
-- Caso real: receita pendente marcada como recebida.
select pg_temp.prova('receita', 'e1', 'criar_lancamento', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'type', 'receita', 'value', 300, 'description', 'Freela', 'status', 'pendente', 'scheduled_date', pg_temp.hoje(), 'frequency', 'unica',
  'account_id', pg_temp.r('corrente'), 'category_id', pg_temp.r('salario'))), 'incerta', true));
select is((select incerta from public.transacoes where id = pg_temp.r('receita', 'transaction_ids.0')), true, 'Criada como incerta');
select pg_temp.prova('receber', 'e1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('receita', 'transaction_ids.0'), 'valor_esperado', 300), '{"realized_value":300,"remaining_value":0}');
select is(pg_temp.saldo('corrente'), 130000::bigint, 'Recebida: o saldo subiu R$ 300');
select pg_temp.recusa('e1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('receita', 'transaction_ids.0')), 'MUSE_TRANSACTION_ALREADY_COMPLETED', 'já recebida');
select pg_temp.recusa('e1', 'editar_lancamento', jsonb_build_object('id', pg_temp.r('receita', 'transaction_ids.0'), 'alcance', 'one', 'passos', '[]'::jsonb, 'incerta', false), 'MUSE_TRANSACTION_ALREADY_COMPLETED', 'editar item já concluído');
select pg_temp.prova('reabrir', 'e1', 'reabrir_lancamento', jsonb_build_object('id', pg_temp.r('receita', 'transaction_ids.0'), 'passos', jsonb_build_array(jsonb_build_object('transaction_id', pg_temp.r('receita', 'transaction_ids.0')))));
select is(pg_temp.saldo('corrente'), 100000::bigint, 'Reaberta: o saldo voltou');

-- Pagamento parcial, histórico e estorno do pagamento escolhido.
select pg_temp.recusa('e1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('receita', 'transaction_ids.0'), 'valor_esperado', 299), 'MUSE_TRANSACTION_VALUE_CHANGED', 'valor diferente do esperado');
select pg_temp.prova('parcial', 'e1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('receita', 'transaction_ids.0'), 'valor_realizado', 100), '{"realized_value":100,"remaining_value":200}');
select is(pg_temp.saldo('corrente'), 110000::bigint, 'Parcial: entrou só a parte recebida');
select is((select count(*) from jsonb_array_elements(pg_temp.consultar('e1', 'historico_pagamento', jsonb_build_object('id', pg_temp.r('receita', 'transaction_ids.0'))) -> 'pagamentos') p
  where not (p ->> 'estornado')::boolean and (p ->> 'valor_centavos')::int = 10000), 1::bigint, 'Histórico mostra o pagamento parcial');
select pg_temp.prova('estornar', 'e1', 'estornar_pagamento', jsonb_build_object('id', pg_temp.r('receita', 'transaction_ids.0'), 'pagamento_id', current_setting('r.parcial')::jsonb ->> 'payment_id'));
select is(pg_temp.saldo('corrente'), 100000::bigint, 'Estornado: o saldo voltou');
select pg_temp.prova('com_juros', 'e1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('receita', 'transaction_ids.0'), 'juros', 10), '{"realized_value":310,"remaining_value":0}');
select is(pg_temp.saldo('corrente'), 131000::bigint, 'Com juros, entra o total');

-- Com fornecedor, na empresa; editar e tirar o contato.
select pg_temp.prova('compra_loja', 'e1', 'criar_lancamento', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'type', 'despesa', 'value', 90, 'description', 'Reposição', 'status', 'pendente', 'scheduled_date', pg_temp.hoje(5), 'frequency', 'parcelada', 'installments', 3,
  'account_id', pg_temp.r('conta_loja'), 'category_id', pg_temp.r('compras_loja'))), 'contato_id', pg_temp.r('fornecedor')));
select is((select count(*) from public.transacoes where contato_id = pg_temp.r('fornecedor')), 3::bigint, 'Fornecedor nas três parcelas');
select pg_temp.recusa('e1', 'excluir_contato', jsonb_build_object('id', pg_temp.r('fornecedor')), 'MUSE_CONTACT_IN_USE', 'contato em uso');
select pg_temp.recusa('e1', 'editar_contato', jsonb_build_object('id', pg_temp.r('fornecedor'), 'tipo', 'cliente'), 'MUSE_CONTACT_TYPE_IN_USE', 'virar cliente com despesas');
select pg_temp.prova('editar_serie', 'e1', 'editar_lancamento', jsonb_build_object('id', pg_temp.r('compra_loja', 'transaction_ids.0'), 'alcance', 'open_series', 'contato_id', null,
  'passos', jsonb_build_array(jsonb_build_object('transaction_id', pg_temp.r('compra_loja', 'transaction_ids.0'), 'series_scope', 'open_series', 'field', 'value', 'new_value', 40))));
select is((select string_agg(valor::int::text || coalesce(contato_id::text, ''), ',') from public.transacoes where conta_id = pg_temp.r('conta_loja')), '40,40,40', 'Série inteira editada, sem contato');
select pg_temp.prova('excluir_serie', 'e1', 'excluir_lancamento', jsonb_build_object('id', pg_temp.r('compra_loja', 'transaction_ids.1'), 'alcance', 'current_and_future',
  'passos', jsonb_build_array(jsonb_build_object('transaction_id', pg_temp.r('compra_loja', 'transaction_ids.1'), 'series_scope', 'current_and_future'))));
select is((select count(*) from public.transacoes where conta_id = pg_temp.r('conta_loja')), 1::bigint, 'Excluir este e os próximos deixa o anterior');
select is((select jsonb_array_length(antes) from private.muse_recibos where acao = 'excluir_lancamento'), 3, 'O recibo guarda a cópia da série');

-- Fixo na conta: encerrar mexe só no futuro não pago.
select pg_temp.prova('aluguel', 'e1', 'criar_lancamento', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'type', 'despesa', 'value', 100, 'description', 'Aluguel', 'status', 'pendente', 'scheduled_date', pg_temp.hoje(), 'frequency', 'mensal',
  'account_id', pg_temp.r('corrente'), 'category_id', pg_temp.r('mercado')))), '{"occurrences":60}');
select pg_temp.prova('pagar_segunda', 'e1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('aluguel', 'transaction_ids.1')));
select pg_temp.prova('encerrar', 'e1', 'encerrar_lancamento_fixo', jsonb_build_object('id', pg_temp.r('aluguel', 'transaction_ids.0')), '{"deleted_count":58}');
select is((select count(*) from public.transacoes where descricao like 'Aluguel%'), 2::bigint, 'Ficam a de hoje e a já paga');
select pg_temp.recusa('e1', 'encerrar_lancamento_fixo', jsonb_build_object('id', pg_temp.r('aluguel', 'transaction_ids.0')), 'MUSE_RECURRENCE_ALREADY_ENDED', 'já encerrado');
select pg_temp.recusa('e1', 'encerrar_lancamento_fixo', jsonb_build_object('id', pg_temp.r('compra_loja', 'transaction_ids.0')), 'MUSE_RECURRENCE_NOT_SUPPORTED', 'parcelado não é fixo');

-- Transferência: criada, mudança de status, saldos.
select pg_temp.prova('transferencia', 'e1', 'transferir', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'value', 50, 'description', 'Guardar', 'status', 'pendente', 'scheduled_date', pg_temp.hoje(), 'frequency', 'unica',
  'account_id', pg_temp.r('corrente'), 'destination_account_id', pg_temp.r('reserva')))));
select pg_temp.recusa('e1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('transferencia', 'transaction_ids.0'), 'valor_realizado', 20), 'MUSE_PARTIAL_NOT_SUPPORTED', 'transferência pela metade');
select pg_temp.prova('transferir_agora', 'e1', 'concluir_lancamento', jsonb_build_object('id', pg_temp.r('transferencia', 'transaction_ids.0')));
select is(pg_temp.saldo('reserva'), 5000::bigint, 'A transferência chegou na conta de destino');
select pg_temp.prova('desfazer_transf', 'e1', 'reabrir_lancamento', jsonb_build_object('id', pg_temp.r('transferencia', 'transaction_ids.0'), 'passos', jsonb_build_array(jsonb_build_object('transaction_id', pg_temp.r('transferencia', 'transaction_ids.0')))));
select is(pg_temp.saldo('reserva'), 0::bigint, 'Reaberta, saiu do destino');

-- ---------------------------------------------------------------- fatura
select pg_temp.prova('parcelada', 'e1', 'criar_fatura_parcelada', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'card_id', pg_temp.r('cartao_loja'), 'category_id', pg_temp.r('compras_loja'), 'description', 'Balcão', 'value', 300, 'purchase_date', pg_temp.hoje(), 'frequency', 'parcelada', 'installments', 3)),
  'contato_id', pg_temp.r('fornecedor')), '{"occurrences":3}');
select is((select count(*) from public.fatura_itens where contato_id = pg_temp.r('fornecedor')), 3::bigint, 'Fornecedor nas três parcelas do cartão');
select pg_temp.prova('editar_item', 'e1', 'editar_fatura_item', jsonb_build_object('id', pg_temp.r('parcelada', 'purchase_ids.0'), 'alcance', 'open_series', 'contato_id', null,
  'passos', jsonb_build_array(jsonb_build_object('purchase_id', pg_temp.r('parcelada', 'purchase_ids.0'), 'series_scope', 'open_series', 'field', 'description', 'new_value', 'Balcão novo'))));
select is((select count(*) from public.fatura_itens where descricao like 'Balcão novo%' and contato_id is null), 3::bigint, 'Série do cartão editada');
select pg_temp.prova('excluir_item', 'e1', 'excluir_fatura_item', jsonb_build_object('id', pg_temp.r('parcelada', 'purchase_ids.1'), 'alcance', 'current_and_future',
  'passos', jsonb_build_array(jsonb_build_object('purchase_id', pg_temp.r('parcelada', 'purchase_ids.1'), 'series_scope', 'current_and_future'))), '{"deleted_count":2}');

-- Caso real: pagar a fatura e estornar.
select set_config('t.item', pg_temp.executar('e1', 'criar_fatura_parcelada', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'card_id', pg_temp.r('cartao'), 'category_id', pg_temp.r('mercado'), 'description', 'Geladeira', 'value', 200, 'purchase_date', pg_temp.hoje(), 'frequency', 'parcelada', 'installments', 2))), 'geladeira') ->> 'resultado', true);
select set_config('t.fatura', current_setting('t.item')::jsonb ->> 'first_invoice', true);
select pg_temp.prova('pagar', 'e1', 'pagar_fatura', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'card_id', pg_temp.r('cartao'), 'invoice_month', current_setting('t.fatura'), 'account_id', pg_temp.r('corrente'), 'payment_amount', 100, 'remainder_mode', 'full'))));
select is(
  (select jsonb_build_array(f -> 'total_centavos', f -> 'em_aberto_centavos', f -> 'paga', f #> '{pagamentos,0,valor_centavos}', f #> '{pagamentos,0,transacao_id}')
   from pg_temp.consultar('e1', 'fatura', jsonb_build_object('id', pg_temp.r('cartao'), 'mes_fatura', current_setting('t.fatura'))) f),
  jsonb_build_array(10000, 0, true, 10000, pg_temp.r('pagar', 'payment_transaction_id')), 'A fatura aparece paga, com o pagamento');
select pg_temp.recusa('e1', 'excluir_lancamento', jsonb_build_object('id', pg_temp.r('pagar', 'payment_transaction_id'), 'alcance', 'one', 'passos', '[]'::jsonb), 'MUSE_USE_INVOICE_REVERSAL', 'pagamento de fatura não se exclui, se estorna');
select pg_temp.prova('estorno_fatura', 'e1', 'estornar_fatura', jsonb_build_object('id', pg_temp.r('pagar', 'payment_transaction_id'), 'passos', jsonb_build_array(jsonb_build_object('transaction_id', pg_temp.r('pagar', 'payment_transaction_id')))));
select is((pg_temp.consultar('e1', 'fatura', jsonb_build_object('id', pg_temp.r('cartao'), 'mes_fatura', current_setting('t.fatura'))) ->> 'em_aberto_centavos')::int, 10000, 'Estornada, a fatura volta a ficar em aberto');

-- ------------------------------------------------------------- objetivos
select pg_temp.prova('aporte', 'e1', 'movimentar_objetivo', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'operation', 'guardar', 'goal_id', pg_temp.r('viagem'), 'account_id', pg_temp.r('corrente'), 'value', 60, 'description', 'Aporte', 'frequency', 'unica', 'realization_date', pg_temp.hoje()))));
select pg_temp.prova('resgate', 'e1', 'movimentar_objetivo', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
  'operation', 'resgatar', 'goal_id', pg_temp.r('viagem'), 'account_id', pg_temp.r('corrente'), 'value', 10, 'description', 'Resgate', 'frequency', 'unica', 'realization_date', pg_temp.hoje()))));
select pg_temp.prova('rendimento', 'e1', 'registrar_rendimento', jsonb_build_object('objetivo_ids', jsonb_build_array(pg_temp.r('viagem')), 'saldo_real', 155));
select is((select jsonb_build_array(g -> 'saldo_centavos', g -> 'rendimento_total_centavos') from jsonb_array_elements(pg_temp.consultar('e1', 'objetivos') -> 'itens') g), '[15500, 500]'::jsonb, 'Saldo 100 + 60 - 10 + 5 de rendimento');
select is((pg_temp.consultar('e1', 'rendimentos', jsonb_build_object('id', pg_temp.r('viagem'))) #>> '{itens,0,valor_centavos}')::int, 500, 'Rendimento listado');
select pg_temp.prova('conquista', 'e1', 'concluir_objetivo', jsonb_build_object('id', pg_temp.r('viagem'), 'data', pg_temp.hoje(-1)),
  jsonb_build_object('goal_id', pg_temp.r('viagem'), 'status', 'concluido', 'concluido_em', pg_temp.hoje(-1), 'valor_concluido', 155));
select ok((pg_temp.consultar('e1', 'objetivos') #> '{itens,0}') @>
  jsonb_build_object('status', 'concluido', 'concluido_em', pg_temp.hoje(-1), 'valor_concluido_centavos', 15500),
  'A consulta mostra a data e o retrato em centavos');
select pg_temp.prova('reabertura', 'e1', 'reabrir_objetivo', jsonb_build_object('id', pg_temp.r('viagem')),
  jsonb_build_object('goal_id', pg_temp.r('viagem'), 'status', 'ativo', 'concluido_em', null, 'valor_concluido', null));
select ok((pg_temp.consultar('e1', 'objetivos') #> '{itens,0}') @>
  '{"status":"ativo","concluido_em":null,"valor_concluido_centavos":null}'::jsonb,
  'Depois de reabrir, a consulta traz data e valor nulos');
select pg_temp.prova('segundo', 'e1', 'criar_objetivo', '{"passos":[{"name":"Carro","target_amount":9000,"initial_balance":155}]}');
select pg_temp.prova('rende_dois', 'e1', 'registrar_rendimento', jsonb_build_object('objetivo_ids', jsonb_build_array(pg_temp.r('viagem'), pg_temp.r('segundo')), 'saldo_real', 320));
select is((select sum(saldo_atual) from public.caixinhas where user_id = pg_temp.usuario('e1')), 320::numeric, 'Rendimento dividido entre os dois');

-- ----------------------------------------- arquivar, reativar e excluir
select pg_temp.prova('tmp_conta', 'e1', 'criar_conta', '{"passos":[{"name":"Descartável"}]}');
select pg_temp.prova('arq_conta', 'e1', 'arquivar_conta', jsonb_build_object('id', pg_temp.r('tmp_conta'), 'passos', jsonb_build_array(jsonb_build_object('account_id', pg_temp.r('tmp_conta')))));
select pg_temp.prova('rea_conta', 'e1', 'reativar_conta', jsonb_build_object('id', pg_temp.r('tmp_conta'), 'passos', jsonb_build_array(jsonb_build_object('account_id', pg_temp.r('tmp_conta')))));
select pg_temp.prova('exc_conta', 'e1', 'excluir_conta', jsonb_build_object('id', pg_temp.r('tmp_conta'), 'passos', jsonb_build_array(jsonb_build_object('account_id', pg_temp.r('tmp_conta')))), '{"deleted":true}');
select pg_temp.prova('tmp_cat', 'e1', 'criar_categoria', '{"passos":[{"type":"despesa","name":"Descartável"}]}');
select pg_temp.prova('arq_cat', 'e1', 'arquivar_categoria', jsonb_build_object('id', pg_temp.r('tmp_cat'), 'passos', jsonb_build_array(jsonb_build_object('category_id', pg_temp.r('tmp_cat')))));
select pg_temp.prova('rea_cat', 'e1', 'reativar_categoria', jsonb_build_object('id', pg_temp.r('tmp_cat'), 'passos', jsonb_build_array(jsonb_build_object('category_id', pg_temp.r('tmp_cat')))));
select pg_temp.prova('exc_cat', 'e1', 'excluir_categoria', jsonb_build_object('id', pg_temp.r('tmp_cat'), 'passos', jsonb_build_array(jsonb_build_object('category_id', pg_temp.r('tmp_cat')))), '{"deleted":true}');
select pg_temp.prova('tmp_card', 'e1', 'criar_cartao', '{"passos":[{"name":"Descartável","value":100,"due_day":10,"closing_day":3}]}');
select pg_temp.prova('arq_card', 'e1', 'arquivar_cartao', jsonb_build_object('id', pg_temp.r('tmp_card'), 'passos', jsonb_build_array(jsonb_build_object('card_id', pg_temp.r('tmp_card')))));
select pg_temp.prova('rea_card', 'e1', 'reativar_cartao', jsonb_build_object('id', pg_temp.r('tmp_card'), 'passos', jsonb_build_array(jsonb_build_object('card_id', pg_temp.r('tmp_card')))));
select pg_temp.prova('exc_card', 'e1', 'excluir_cartao', jsonb_build_object('id', pg_temp.r('tmp_card'), 'passos', jsonb_build_array(jsonb_build_object('card_id', pg_temp.r('tmp_card')))), '{"deleted":true}');
select pg_temp.prova('tmp_goal', 'e1', 'criar_objetivo', '{"passos":[{"name":"Descartável","target_amount":10}]}');
select pg_temp.prova('arq_goal', 'e1', 'arquivar_objetivo', jsonb_build_object('id', pg_temp.r('tmp_goal'), 'passos', jsonb_build_array(jsonb_build_object('goal_id', pg_temp.r('tmp_goal')))));
select pg_temp.prova('rea_goal', 'e1', 'reativar_objetivo', jsonb_build_object('id', pg_temp.r('tmp_goal'), 'passos', jsonb_build_array(jsonb_build_object('goal_id', pg_temp.r('tmp_goal')))));
select pg_temp.prova('espaco', 'e1', 'mover_para_espaco', jsonb_build_object('id', pg_temp.r('tmp_goal'), 'recurso', 'objetivo', 'empresa_id', pg_temp.r('empresa')));
select pg_temp.prova('exc_goal', 'e1', 'excluir_objetivo', jsonb_build_object('id', pg_temp.r('tmp_goal'), 'passos', jsonb_build_array(jsonb_build_object('goal_id', pg_temp.r('tmp_goal')))), '{"deleted":true}');
select pg_temp.prova('arq_contato', 'e1', 'arquivar_contato', jsonb_build_object('id', pg_temp.r('fornecedor')));
select pg_temp.prova('rea_contato', 'e1', 'reativar_contato', jsonb_build_object('id', pg_temp.r('fornecedor')));
select pg_temp.prova('exc_contato', 'e1', 'excluir_contato', jsonb_build_object('id', pg_temp.r('fornecedor')));
select pg_temp.prova('arq_empresa', 'e1', 'arquivar_empresa', jsonb_build_object('id', pg_temp.r('empresa')));
select pg_temp.prova('rea_empresa', 'e1', 'reativar_empresa', jsonb_build_object('id', pg_temp.r('empresa')));

-- ------------------------------------------------------------ conciliação
create function pg_temp.lancar(nome text, valor numeric, dados jsonb default '{}') returns bigint language sql as $$
  select (pg_temp.executar('e1', 'criar_lancamento', jsonb_build_object('passos', jsonb_build_array(jsonb_build_object(
    'type', 'despesa', 'value', valor, 'description', nome, 'status', 'pendente', 'scheduled_date', pg_temp.hoje(), 'frequency', 'unica',
    'account_id', pg_temp.r('corrente'), 'category_id', pg_temp.r('mercado')) || dados)), nome) #>> '{resultado,transaction_ids,0}')::bigint
$$;
create function pg_temp.movimento(nome text, valor numeric, dados jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('conta_id', pg_temp.r('corrente'), 'impressao', encode(extensions.digest(nome, 'sha256'), 'hex'),
    'data', pg_temp.hoje(), 'tipo', 'despesa', 'valor', valor) || dados
$$;
select set_config('t.c' || n, pg_temp.lancar('Conciliar ' || n, 20 + n)::text, true) from generate_series(1, 5) n;
select pg_temp.prova('conc_um', 'e1', 'conciliar_lancamentos', pg_temp.movimento('um', 21, jsonb_build_object('transacao_ids', jsonb_build_array(current_setting('t.c1')::bigint))));
select is((select status from public.transacoes where id = current_setting('t.c1')::bigint), 'paga', 'Conciliar conclui o lançamento pendente');
select pg_temp.prova('conc_varios', 'e1', 'conciliar_lancamentos', pg_temp.movimento('varios', 45, jsonb_build_object('transacao_ids', jsonb_build_array(current_setting('t.c2')::bigint, current_setting('t.c3')::bigint))));
select pg_temp.prova('conc_juros', 'e1', 'conciliar_lancamentos', pg_temp.movimento('juros', 30, jsonb_build_object('transacao_ids', jsonb_build_array(current_setting('t.c4')::bigint), 'excesso_como_juros', true)));
select is((select valor from public.transacoes where id = current_setting('t.c4')::bigint), 30::numeric, 'A diferença virou juros');
select pg_temp.executar('e1', 'concluir_lancamento', jsonb_build_object('id', current_setting('t.c5')::bigint), 'paga antes');
select pg_temp.prova('conc_paga', 'e1', 'conciliar_lancamentos', pg_temp.movimento('paga', 25, jsonb_build_object('transacao_ids', jsonb_build_array(current_setting('t.c5')::bigint))));
select pg_temp.prova('conc_transf', 'e1', 'conciliar_lancamentos', pg_temp.movimento('transf', 50, jsonb_build_object('transacao_ids', jsonb_build_array(pg_temp.r('transferencia', 'transaction_ids.0')))));
select pg_temp.prova('conc_novo', 'e1', 'conciliar_novo', pg_temp.movimento('novo', 12, jsonb_build_object('lancamentos', jsonb_build_array(jsonb_build_object('category_id', pg_temp.r('mercado'), 'description', 'Padaria', 'value', 12)))));
select pg_temp.prova('conc_dividido', 'e1', 'conciliar_novo', pg_temp.movimento('dividido', 30, jsonb_build_object('lancamentos', jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.r('mercado'), 'description', 'Pão', 'value', 10), jsonb_build_object('category_id', pg_temp.r('mercado'), 'description', 'Leite', 'value', 20)))));
select pg_temp.prova('conc_fatura', 'e1', 'conciliar_fatura', pg_temp.movimento('fatura', 100, jsonb_build_object('cartao_id', pg_temp.r('cartao'), 'mes_fatura', current_setting('t.fatura'))));
select pg_temp.prova('ignorar', 'e1', 'ignorar_movimentos', jsonb_build_object('conta_id', pg_temp.r('corrente'), 'movimentos', jsonb_build_array(jsonb_build_object(
  'fingerprint', encode(extensions.digest('tarifa', 'sha256'), 'hex'), 'entry_date', pg_temp.hoje(), 'entry_type', 'despesa', 'entry_amount', 1, 'idempotency_key', md5('tarifa')::uuid))), '{"inserted_count":1}');
-- Reaberto um dos dois conciliados juntos, a parte que falta é conciliada de novo.
select pg_temp.executar('e1', 'reabrir_lancamento', jsonb_build_object('id', current_setting('t.c2')::bigint, 'passos', jsonb_build_array(jsonb_build_object('transaction_id', current_setting('t.c2')::bigint))), 'reabrir conciliado');
select pg_temp.prova('conc_resto', 'e1', 'conciliar_lancamentos', pg_temp.movimento('varios', 22, jsonb_build_object('transacao_ids', jsonb_build_array(current_setting('t.c2')::bigint),
  'conciliacao_id', (select (m ->> 'conciliacao_id')::bigint from jsonb_array_elements(pg_temp.consultar('e1', 'conciliacao') -> 'movimentos') m where m ->> 'impressao' = encode(extensions.digest('varios', 'sha256'), 'hex')))));
select ok((pg_temp.consultar('e1', 'conciliacao') -> 'transacoes_conciliadas') @> jsonb_build_array(current_setting('t.c1')::bigint), 'Consulta traz os lançamentos conciliados');
select pg_temp.recusa('e1', 'conciliar_lancamentos', pg_temp.movimento('demais', 999, jsonb_build_object('transacao_ids', jsonb_build_array(pg_temp.lancar('Pequeno', 5)))), 'RECONCILIATION_', 'valor acima do lançamento');

-- -------------------------------------------------------------- leituras
select pg_temp.lancar('Mês que vem', 70, jsonb_build_object('scheduled_date', pg_temp.hoje(40)));
select is((pg_temp.consultar('e1', 'lancamentos', jsonb_build_object('status', 'pendente', 'inicio', pg_temp.hoje(30), 'fim', pg_temp.hoje(50), 'conta_id', pg_temp.r('corrente'))) ->> 'total')::int, 1, 'Pendentes do período');
select is(pg_temp.consultar('e1', 'lancamentos', '{"texto":"mês que","limite":1}') #>> '{itens,0,valor_centavos}', '7000', 'Busca por texto, com página');
select is(pg_temp.consultar('e1', 'lancamentos', '{"natureza":"transferencia"}') #>> '{itens,0,conta_destino_id}', pg_temp.r('reserva')::text, 'Transferência traz a conta de destino');
select ok(pg_temp.consultar('e1', 'lancamentos', '{"limite":100}')::text !~ '\[(Serie|Destino|Objetivo|PagFatura):', 'Marcadores internos não saem');
select ok((r ->> 'receitas_centavos')::int = 31000 and (r ->> 'saldo_centavos')::int = (r ->> 'receitas_centavos')::int - (r ->> 'despesas_centavos')::int
    and not exists (select 1 from jsonb_array_elements(r -> 'por_conta') c where (c ->> 'conta_id')::bigint = pg_temp.r('conta_loja')), 'Resumo do mês no Pessoal')
  from pg_temp.consultar('e1', 'resumo', jsonb_build_object('inicio', pg_temp.hoje(), 'fim', pg_temp.hoje())) r;
select is((select sum((c ->> 'realizado_centavos')::int)::int from jsonb_array_elements(r -> 'por_categoria') c where c ->> 'tipo' = 'despesa'),
  (r ->> 'despesas_centavos')::int + (r ->> 'compras_no_cartao_centavos')::int, 'Por categoria soma conta e cartão')
  from pg_temp.consultar('e1', 'resumo', jsonb_build_object('inicio', pg_temp.hoje(), 'fim', pg_temp.hoje())) r;
select is(jsonb_array_length(pg_temp.consultar('e1', 'categorias', jsonb_build_object('empresa_id', pg_temp.r('empresa'))) -> 'itens'), 1, 'Categorias da empresa');
select is((select (c ->> 'limite_centavos')::int - (c ->> 'limite_usado_centavos')::int - (c ->> 'limite_disponivel_centavos')::int
  from jsonb_array_elements(pg_temp.consultar('e1', 'cartoes') -> 'itens') c where (c ->> 'id')::bigint = pg_temp.r('cartao')), 0, 'Limite usado e disponível do cartão');
select is(jsonb_array_length(pg_temp.consultar('e1', 'faturas', jsonb_build_object('id', pg_temp.r('cartao'))) -> 'itens'), 2, 'Faturas do cartão');
select is(jsonb_array_length(pg_temp.consultar('e1', 'empresas') -> 'itens'), 1, 'Empresas');
select is(jsonb_array_length(pg_temp.consultar('e1', 'contatos') -> 'itens'), 0, 'Contatos (o único foi excluído)');
select ok(pg_temp.consultar('e1', 'plano') ?& array['plano', 'limites_ativos', 'uso'], 'Plano e uso');
insert into public.notificacoes_sistema (destinatario_id, tipo, referencia_id, titulo, mensagem) select pg_temp.usuario('e1'), 'parceria_aceita', 999999, 'Aviso', 'Teste';
select pg_temp.prova('lida', 'e1', 'marcar_notificacao_lida', jsonb_build_object('id', (select max(id) from public.notificacoes_sistema where destinatario_id = pg_temp.usuario('e1'))));
select is(pg_temp.consultar('e1', 'notificacoes') #>> '{itens,0,lida}', 'true', 'Notificação lida');

-- ---------------------------------------------------------- dono errado
select pg_temp.recusa('e3', q.acao, jsonb_build_object('id', q.alvo, 'alcance', 'one', 'passos', jsonb_build_array(jsonb_build_object(q.parametro, q.alvo) || q.resto)) || q.extra, q.erro, q.acao || ' de outra pessoa')
from (values
  ('editar_conta', 'account_id', pg_temp.r('corrente'), '{"field":"name","new_value":"x"}'::jsonb, '{}'::jsonb, 'AI_ACCOUNT_NOT_FOUND'),
  ('editar_categoria', 'category_id', pg_temp.r('mercado'), '{"field":"name","new_value":"x"}', '{}', 'AI_CATEGORY_NOT_FOUND'),
  ('arquivar_cartao', 'card_id', pg_temp.r('cartao'), '{}', '{}', 'AI_CARD_NOT_FOUND'),
  ('excluir_objetivo', 'goal_id', pg_temp.r('viagem'), '{}', '{}', 'AI_GOAL_NOT_FOUND'),
  ('excluir_lancamento', 'transaction_id', pg_temp.r('aluguel', 'transaction_ids.0'), '{"series_scope":"one"}', '{}', 'MUSE_TRANSACTION_NOT_FOUND'),
  ('concluir_lancamento', 'x', pg_temp.r('aluguel', 'transaction_ids.0'), '{}', '{}', 'MUSE_TRANSACTION_NOT_FOUND'),
  ('excluir_fatura_item', 'purchase_id', pg_temp.r('parcelada', 'purchase_ids.0'), '{"series_scope":"one"}', '{}', 'MUSE_INVOICE_ITEM_NOT_FOUND'),
  ('estornar_fatura', 'transaction_id', pg_temp.r('conc_fatura', 'transaction_id'), '{}', '{}', 'NOT_FOUND'),
  ('editar_empresa', 'x', pg_temp.r('empresa'), '{}', '{"nome":"x"}', 'MUSE_COMPANY_NOT_FOUND'),
  ('compartilhar_recurso', 'x', pg_temp.r('corrente'), '{}', '{"recurso":"conta","compartilhado":true}', 'MUSE_RESOURCE_NOT_FOUND'),
  ('mover_para_espaco', 'x', pg_temp.r('corrente'), '{}', '{"recurso":"conta","empresa_id":null}', 'FINFLOW_RECURSO_NAO_ENCONTRADO')
) q(acao, parametro, alvo, resto, extra, erro);
select pg_temp.recusa('e3', 'conciliar_novo', pg_temp.movimento('alheio', 5, jsonb_build_object('lancamentos', jsonb_build_array(jsonb_build_object('category_id', pg_temp.r('mercado'), 'description', 'x', 'value', 5)))), 'RECONCILIATION_', 'extrato em conta de outra pessoa');
select is(jsonb_array_length(pg_temp.consultar('e3', 'contas') -> 'itens') + (pg_temp.consultar('e3', 'lancamentos') ->> 'total')::int + jsonb_array_length(pg_temp.consultar('e3', 'cartoes') -> 'itens'), 0, 'Quem não é dono não vê nada');
select throws_ok(format($$select pg_temp.consultar('e3', 'fatura', '{"id":%s,"mes_fatura":"2027-01"}')$$, pg_temp.r('cartao')), 'P0001', 'MUSE_CARD_NOT_FOUND', 'Fatura de outra pessoa');
select pg_temp.recusa('e1', 'apagar_tudo', '{}', 'MUSE_INVALID_ACTION', 'ação desconhecida');

-- -------------------------------------------------------------- parceria
select pg_temp.recusa('e1', 'compartilhar_recurso', jsonb_build_object('id', pg_temp.r('reserva'), 'recurso', 'conta', 'compartilhado', true), 'PARTNERSHIP', 'sem parceria');
select pg_temp.prova('convite_recusado', 'e3', 'convidar_parceiro', '{"email":"muse-api-e2@finflow.test"}');
select pg_temp.recusa('e1', 'recusar_convite', jsonb_build_object('id', pg_temp.r('convite_recusado')), 'MUSE_PARTNERSHIP_NOT_FOUND', 'convite de outras pessoas');
select pg_temp.recusa('e3', 'aceitar_convite', jsonb_build_object('id', pg_temp.r('convite_recusado')), '.', 'aceitar o próprio convite');
select pg_temp.prova('recusado', 'e2', 'recusar_convite', jsonb_build_object('id', pg_temp.r('convite_recusado')));
select pg_temp.prova('convite', 'e1', 'convidar_parceiro', '{"email":"muse-api-e2@finflow.test"}');
select pg_temp.prova('aceito', 'e2', 'aceitar_convite', jsonb_build_object('id', pg_temp.r('convite')));
select pg_temp.prova('compartilhar', 'e1', 'compartilhar_recurso', jsonb_build_object('id', pg_temp.r('reserva'), 'recurso', 'conta', 'compartilhado', true));
select pg_temp.prova('meta_comum', 'e1', 'compartilhar_recurso', jsonb_build_object('id', pg_temp.r('viagem'), 'recurso', 'objetivo', 'compartilhado', true));
select is((select string_agg(c ->> 'nome', ',') from jsonb_array_elements(pg_temp.consultar('e2', 'contas') -> 'itens') c), 'Reserva', 'O parceiro vê só a conta compartilhada');
select is(jsonb_array_length(pg_temp.consultar('e2', 'parceria') -> 'objetivos_compartilhados'), 1, 'E o objetivo compartilhado');
select pg_temp.recusa('e2', 'editar_conta', jsonb_build_object('id', pg_temp.r('reserva'), 'passos', jsonb_build_array(jsonb_build_object('account_id', pg_temp.r('reserva'), 'field', 'name', 'new_value', 'x'))), 'AI_ACCOUNT_NOT_FOUND', 'parceiro não edita a conta do dono');
select pg_temp.recusa('e3', 'dissolver_parceria', jsonb_build_object('id', pg_temp.r('convite')), 'MUSE_PARTNERSHIP_NOT_FOUND', 'parceria de outras pessoas');
select pg_temp.prova('dissolver', 'e1', 'dissolver_parceria', jsonb_build_object('id', pg_temp.r('convite')));
select set_config('t.parceria', pg_temp.consultar('e1', 'parceria')::text, true);
select pg_temp.prova('decide_conta', 'e1', 'decidir_conta_da_parceria', jsonb_build_object('id', current_setting('t.parceria')::jsonb #> '{decisoes_de_conta,0,id}', 'manter', true));
select pg_temp.prova('decide_meta', 'e1', 'decidir_objetivo_da_parceria', jsonb_build_object('id', current_setting('t.parceria')::jsonb #> '{decisoes_de_objetivo,0,id}', 'manter', true, 'saldo', 10));
select pg_temp.prova('resumo_visto', 'e1', 'confirmar_resumo_da_parceria', jsonb_build_object('id', current_setting('t.parceria')::jsonb -> 'resumo_da_separacao_id'));

-- A chave usada aqui não serve para as ações antigas do Muse.
set local role service_role;
select throws_ok(
  format($$select public.muse_delete_transaction('f0000000-0000-4000-8000-0000000000e1', %s, md5('corrente')::uuid)$$, pg_temp.r('aluguel', 'transaction_ids.0')),
  'P0001', 'OFFLINE_IDEMPOTENCY_CONFLICT', 'Chave já usada não serve para outra ação');
reset role;

select * from finish();
rollback;
