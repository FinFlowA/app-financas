-- Exclusão pelo Muse (migration 20261213120000_muse_excluir_lancamento.sql):
-- só o service_role chama; exclui receita ou despesa única do usuário do
-- token pela RPC canônica, com auditoria e idempotência. Rodam no CI num
-- banco vazio com todas as migrations aplicadas e desfazem tudo no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(12);

insert into auth.users (id, email, raw_user_meta_data, created_at) values
  ('f0000000-0000-4000-8000-0000000000d1', 'muse-excluir-dono@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()),
  ('f0000000-0000-4000-8000-0000000000d2', 'muse-excluir-outro@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now());
insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000d1","role":"authenticated"}', true);
insert into public.contas (nome, saldo_inicial, cor, user_id) values ('Conta do dono', 1000, '#2A9D8F', 'f0000000-0000-4000-8000-0000000000d1');
insert into public.categorias (nome, cor, icone, tipo, user_id) values ('Roupa', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000d1');
-- Uma compra parcelada (série): o Muse não exclui.
select public.execute_manual_financial_action('create_transaction', jsonb_build_object(
  'type', 'despesa', 'value', 300, 'description', 'Sofá', 'status', 'pendente',
  'scheduled_date', (current_date + 5)::text,
  'account_id', (select id from public.contas where nome = 'Conta do dono'),
  'category_id', (select id from public.categorias where nome = 'Roupa'),
  'frequency', 'parcelada', 'installments', 3), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000d1', clock_timestamp());

select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000d2","role":"authenticated"}', true);
insert into public.contas (nome, saldo_inicial, cor, user_id) values ('Conta de outra pessoa', 500, '#2A9D8F', 'f0000000-0000-4000-8000-0000000000d2');
insert into public.categorias (nome, cor, icone, tipo, user_id) values ('Mercado', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000d2');
select public.execute_manual_financial_action('create_transaction', jsonb_build_object(
  'type', 'despesa', 'value', 50, 'description', 'Feira de outra pessoa', 'status', 'pendente',
  'scheduled_date', (current_date + 5)::text,
  'account_id', (select id from public.contas where nome = 'Conta de outra pessoa'),
  'category_id', (select id from public.categorias where nome = 'Mercado'),
  'frequency', 'unica'), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000d2', clock_timestamp());

-- Quem não é o servidor não chama a função.
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000d1","role":"authenticated"}', true);
select throws_ok(
  $$select public.muse_delete_transaction('f0000000-0000-4000-8000-0000000000d1', 1, gen_random_uuid())$$,
  '42501', null,
  'Usuário logado não pode chamar a exclusão do Muse'
);

reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- O Muse cria a despesa pendente que depois vai excluir (o caso do pedido 5115).
select public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000d1', jsonb_build_object(
  'type', 'despesa', 'value', 140, 'description', '4x Bermuda - Pedido 5115', 'status', 'pendente',
  'scheduled_date', (current_date + 5)::text,
  'account_id', (select id from public.contas where nome = 'Conta do dono'),
  'category_id', (select id from public.categorias where nome = 'Roupa'),
  'frequency', 'unica'), 'b0000000-0000-4000-8000-000000000001'::uuid, false);

select set_config('teste.alvo', (select id::text from public.transacoes where descricao = '4x Bermuda - Pedido 5115'), true);

select is(
  public.muse_delete_transaction('f0000000-0000-4000-8000-0000000000d1', current_setting('teste.alvo')::bigint, 'b0000000-0000-4000-8000-000000000002'::uuid) ->> 'status',
  'excluida',
  'Despesa pendente criada pelo Muse é excluída'
);
select is((select count(*)::integer from public.transacoes where id = current_setting('teste.alvo')::bigint), 0, 'O lançamento sai do banco');
select is((select count(*)::integer from public.ai_transaction_origins where transaction_id = current_setting('teste.alvo')::bigint), 0, 'A marcação de origem sai junto');
select is(
  (select payload_snapshot -> 'excluido' ->> 'origem' from public.ai_action_audit
   where action_type = 'muse_delete_transaction' and event_type = 'succeeded' and user_id = 'f0000000-0000-4000-8000-0000000000d1'),
  'muse',
  'A auditoria guarda o que foi excluído e de onde veio'
);

-- Repetir a mesma chave devolve o recibo, mesmo com o lançamento já excluído.
select is(
  public.muse_delete_transaction('f0000000-0000-4000-8000-0000000000d1', current_setting('teste.alvo')::bigint, 'b0000000-0000-4000-8000-000000000002'::uuid) ->> 'replayed',
  'true',
  'Replay da mesma chave não dá erro'
);

-- A mesma chave para outro lançamento é conflito.
select throws_ok(
  format($$select public.muse_delete_transaction('f0000000-0000-4000-8000-0000000000d1', %s, 'b0000000-0000-4000-8000-000000000002'::uuid)$$,
    (select min(id) from public.transacoes where descricao like 'Sofá%')),
  'P0001', 'OFFLINE_IDEMPOTENCY_CONFLICT',
  'Mesma chave com outro lançamento é conflito'
);

select throws_ok(
  $$select public.muse_delete_transaction('f0000000-0000-4000-8000-0000000000d1', 999999999, gen_random_uuid())$$,
  'P0001', 'MUSE_TRANSACTION_NOT_FOUND',
  'Lançamento inexistente'
);

select throws_ok(
  format($$select public.muse_delete_transaction('f0000000-0000-4000-8000-0000000000d1', %s, gen_random_uuid())$$,
    (select id from public.transacoes where descricao = 'Feira de outra pessoa')),
  'P0001', 'MUSE_TRANSACTION_NOT_ALLOWED',
  'Lançamento de outra pessoa não é excluído'
);
select is((select count(*)::integer from public.transacoes where descricao = 'Feira de outra pessoa'), 1, 'O lançamento da outra pessoa continua');

select throws_ok(
  format($$select public.muse_delete_transaction('f0000000-0000-4000-8000-0000000000d1', %s, gen_random_uuid())$$,
    (select min(id) from public.transacoes where descricao like 'Sofá%')),
  'P0001', 'MUSE_DELETE_NOT_SUPPORTED',
  'Parcela não é excluída pelo Muse'
);
select is((select count(*)::integer from public.transacoes where descricao like 'Sofá%'), 3, 'As parcelas continuam');

select * from finish();

rollback;
