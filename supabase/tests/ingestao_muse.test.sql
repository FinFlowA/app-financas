-- Ingestão do Muse (migration 20261209120000_ingestao_muse.sql): só o
-- service_role chama; cria receita ou despesa única do usuário do token pela
-- RPC canônica, com origem 'muse', auditoria e idempotência. Rodam no CI num
-- banco vazio com todas as migrations aplicadas e desfazem tudo no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(12);

insert into auth.users (id, email, raw_user_meta_data, created_at) values
  ('f0000000-0000-4000-8000-0000000000e1', 'muse-dono@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()),
  ('f0000000-0000-4000-8000-0000000000e2', 'muse-outro@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now());

insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);

-- Contas e categorias de cada usuário, criadas como o próprio usuário.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000e1","role":"authenticated"}', true);
insert into public.contas (nome, saldo_inicial, cor, user_id) values ('Conta do dono', 1000, '#2A9D8F', 'f0000000-0000-4000-8000-0000000000e1');
insert into public.categorias (nome, cor, icone, tipo, user_id) values
  ('Assinaturas', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000e1'),
  ('Freelas', '#2A9D8F', 'label', 'receita', 'f0000000-0000-4000-8000-0000000000e1');
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000e2","role":"authenticated"}', true);
insert into public.contas (nome, saldo_inicial, cor, user_id) values ('Conta de outra pessoa', 500, '#2A9D8F', 'f0000000-0000-4000-8000-0000000000e2');

-- Quem não é o servidor não chama a função.
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000e1","role":"authenticated"}', true);
select throws_ok(
  $$select public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000e1', '{}'::jsonb, gen_random_uuid(), false)$$,
  '42501', null,
  'Usuário logado não pode chamar a ingestão do Muse'
);

reset role;
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Despesa paga.
select is(
  (public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000e1', jsonb_build_object(
    'type', 'despesa', 'value', 24.90, 'description', 'Crunchyroll', 'status', 'paga',
    'scheduled_date', (current_date - 1)::text, 'realization_date', (current_date - 1)::text,
    'account_id', (select id from public.contas where nome = 'Conta do dono'),
    'category_id', (select id from public.categorias where nome = 'Assinaturas'),
    'frequency', 'unica'), 'a0000000-0000-4000-8000-000000000001'::uuid, false) ->> 'status'),
  'paga',
  'Despesa paga é criada'
);

-- Receita pendente e incerta.
select is(
  (public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000e1', jsonb_build_object(
    'type', 'receita', 'value', 500, 'description', 'Freela talvez', 'status', 'pendente',
    'scheduled_date', (current_date + 10)::text,
    'account_id', (select id from public.contas where nome = 'Conta do dono'),
    'category_id', (select id from public.categorias where nome = 'Freelas'),
    'frequency', 'unica'), 'a0000000-0000-4000-8000-000000000002'::uuid, true) ->> 'incerta'),
  'true',
  'Receita pendente é criada como incerta'
);

select is(
  (select count(*)::integer from public.ai_transaction_origins o where o.user_id = 'f0000000-0000-4000-8000-0000000000e1' and o.source = 'muse'),
  2,
  'A origem muse fica registrada nos dois lançamentos'
);

select is(
  (select count(*)::integer from public.ai_action_audit a where a.user_id = 'f0000000-0000-4000-8000-0000000000e1' and a.action_type = 'muse_create_transaction' and a.event_type = 'succeeded'),
  2,
  'A auditoria registra as duas criações'
);

-- Replay: mesma chave e mesmo payload devolvem o recibo, sem duplicar.
select is(
  (public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000e1', jsonb_build_object(
    'type', 'despesa', 'value', 24.90, 'description', 'Crunchyroll', 'status', 'paga',
    'scheduled_date', (current_date - 1)::text, 'realization_date', (current_date - 1)::text,
    'account_id', (select id from public.contas where nome = 'Conta do dono'),
    'category_id', (select id from public.categorias where nome = 'Assinaturas'),
    'frequency', 'unica'), 'a0000000-0000-4000-8000-000000000001'::uuid, false) ->> 'replayed'),
  'true',
  'Repetir o pedido devolve o recibo'
);

select is(
  (select count(*)::integer from public.transacoes t where t.user_id = 'f0000000-0000-4000-8000-0000000000e1' and t.descricao = 'Crunchyroll'),
  1,
  'O replay não duplica o lançamento'
);

-- Mesma chave com payload diferente é conflito.
select throws_ok(
  $$select public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000e1', jsonb_build_object(
    'type', 'despesa', 'value', 99, 'description', 'Crunchyroll', 'status', 'paga',
    'scheduled_date', (current_date - 1)::text, 'realization_date', (current_date - 1)::text,
    'account_id', (select id from public.contas where nome = 'Conta do dono'),
    'category_id', (select id from public.categorias where nome = 'Assinaturas'),
    'frequency', 'unica'), 'a0000000-0000-4000-8000-000000000001'::uuid, false)$$,
  'P0001', 'OFFLINE_IDEMPOTENCY_CONFLICT',
  'Mesma chave com outro valor é conflito'
);

-- Mesma chave com outra marcação de incerto também é conflito.
select throws_ok(
  $$select public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000e1', jsonb_build_object(
    'type', 'receita', 'value', 500, 'description', 'Freela talvez', 'status', 'pendente',
    'scheduled_date', (current_date + 10)::text,
    'account_id', (select id from public.contas where nome = 'Conta do dono'),
    'category_id', (select id from public.categorias where nome = 'Freelas'),
    'frequency', 'unica'), 'a0000000-0000-4000-8000-000000000002'::uuid, false)$$,
  'P0001', 'OFFLINE_IDEMPOTENCY_CONFLICT',
  'Mesma chave sem a marcação de incerto é conflito'
);

-- Conta de outra pessoa.
select throws_like(
  $$select public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000e1', jsonb_build_object(
    'type', 'despesa', 'value', 10, 'description', 'Tentativa', 'status', 'pendente',
    'scheduled_date', (current_date + 1)::text,
    'account_id', (select id from public.contas where nome = 'Conta de outra pessoa'),
    'category_id', (select id from public.categorias where nome = 'Assinaturas'),
    'frequency', 'unica'), gen_random_uuid(), false)$$,
  '%ACCOUNT%',
  'Conta de outra pessoa é recusada'
);

-- Categoria de receita numa despesa.
select throws_like(
  $$select public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000e1', jsonb_build_object(
    'type', 'despesa', 'value', 10, 'description', 'Tentativa', 'status', 'pendente',
    'scheduled_date', (current_date + 1)::text,
    'account_id', (select id from public.contas where nome = 'Conta do dono'),
    'category_id', (select id from public.categorias where nome = 'Freelas'),
    'frequency', 'unica'), gen_random_uuid(), false)$$,
  '%CATEGORY%',
  'Categoria incompatível com o tipo é recusada'
);

-- Só receita ou despesa única.
select throws_ok(
  $$select public.muse_ingest_transaction('f0000000-0000-4000-8000-0000000000e1', jsonb_build_object(
    'type', 'despesa', 'value', 10, 'description', 'Mensal', 'status', 'pendente',
    'scheduled_date', (current_date + 1)::text,
    'account_id', (select id from public.contas where nome = 'Conta do dono'),
    'category_id', (select id from public.categorias where nome = 'Assinaturas'),
    'frequency', 'mensal'), gen_random_uuid(), false)$$,
  'P0001', 'MUSE_UNSUPPORTED_TRANSACTION',
  'Fixa não entra pela ingestão do Muse'
);

reset role;

select * from finish();

rollback;
