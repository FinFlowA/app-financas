-- Empresas e espaços (migration 20261210120000_empresas_e_espacos.sql).
-- Rodam no CI num banco vazio com todas as migrations aplicadas e desfazem
-- tudo no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(12);

insert into auth.users (id, email, raw_user_meta_data, created_at) values
  ('f0000000-0000-4000-8000-0000000000d1', 'empresa-dono@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()),
  ('f0000000-0000-4000-8000-0000000000d2', 'empresa-outro@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now());
insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);

-- Sem liberação, não cria empresa.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000d2","role":"authenticated"}', true);
select is(public.empresas_disponiveis(), false, 'Usuário não liberado não vê o recurso');
select throws_ok(
  $$insert into public.empresas (nome) values ('Não pode')$$,
  'P0001', 'FINFLOW_EMPRESAS_NAO_LIBERADAS',
  'Usuário não liberado não cria empresa'
);

reset role;
insert into private.empresas_liberadas (user_id) values ('f0000000-0000-4000-8000-0000000000d1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000d1","role":"authenticated"}', true);
select is(public.empresas_disponiveis(), true, 'Usuário liberado vê o recurso');
insert into public.empresas (nome, documento) values ('  Loja Exemplo  ', '12.345.678/0001-90');
select is((select nome from public.empresas where user_id = 'f0000000-0000-4000-8000-0000000000d1'), 'Loja Exemplo', 'Empresa criada, nome sem espaços nas pontas');

-- Recursos: pessoal e da empresa.
insert into public.contas (nome, saldo_inicial, cor, user_id) values
  ('Pessoal', 1000, '#2A9D8F', 'f0000000-0000-4000-8000-0000000000d1'),
  ('Caixa da loja', 500, '#2A9D8F', 'f0000000-0000-4000-8000-0000000000d1');
insert into public.categorias (nome, cor, icone, tipo, user_id) values
  ('Mercado', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000d1'),
  ('Matéria-prima', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000d1');

select lives_ok(
  $$select public.definir_espaco_do_recurso('conta', (select id from public.contas where nome = 'Caixa da loja'), (select id from public.empresas where nome = 'Loja Exemplo'))$$,
  'Conta nova vai para a empresa'
);
select lives_ok(
  $$select public.definir_espaco_do_recurso('categoria', (select id from public.categorias where nome = 'Matéria-prima'), (select id from public.empresas where nome = 'Loja Exemplo'))$$,
  'Categoria nova vai para a empresa'
);

-- Outra pessoa não usa a empresa (RLS esconde, e a função recusa).
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000d2","role":"authenticated"}', true);
select is((select count(*)::integer from public.empresas), 0, 'Outra pessoa não vê a empresa');
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000d1","role":"authenticated"}', true);

-- Lançamento: categoria de outro espaço é recusada; do mesmo espaço passa.
select throws_ok(
  $$select public.execute_manual_financial_action('create_transaction', jsonb_build_object(
    'type', 'despesa', 'value', 50, 'description', 'Misturado', 'status', 'pendente',
    'scheduled_date', (current_date + 1)::text,
    'account_id', (select id from public.contas where nome = 'Caixa da loja'),
    'category_id', (select id from public.categorias where nome = 'Mercado'),
    'frequency', 'unica'), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000d1', clock_timestamp())$$,
  'P0001', 'FINFLOW_ESPACO_DIFERENTE',
  'Conta da empresa com categoria pessoal é recusada'
);
select lives_ok(
  $$select public.execute_manual_financial_action('create_transaction', jsonb_build_object(
    'type', 'despesa', 'value', 50, 'description', 'Tecido', 'status', 'pendente',
    'scheduled_date', (current_date + 1)::text,
    'account_id', (select id from public.contas where nome = 'Caixa da loja'),
    'category_id', (select id from public.categorias where nome = 'Matéria-prima'),
    'frequency', 'unica'), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000d1', clock_timestamp())$$,
  'Conta e categoria da mesma empresa passam'
);

-- Conta com lançamento não muda de espaço.
select throws_ok(
  $$select public.definir_espaco_do_recurso('conta', (select id from public.contas where nome = 'Caixa da loja'), null)$$,
  'P0001', 'FINFLOW_ESPACO_COM_LANCAMENTOS',
  'Conta com lançamentos não muda de espaço'
);

-- Transferência entre espaços (retirada de lucro) é permitida.
select lives_ok(
  $$select public.execute_manual_financial_action('transfer_between_accounts', jsonb_build_object(
    'value', 100, 'description', 'Retirada de lucro', 'status', 'pendente',
    'scheduled_date', (current_date + 1)::text,
    'account_id', (select id from public.contas where nome = 'Caixa da loja'),
    'destination_account_id', (select id from public.contas where nome = 'Pessoal'),
    'frequency', 'unica'), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000d1', clock_timestamp())$$,
  'Transferência da empresa para o pessoal é permitida'
);

-- Quem não é dono não move recurso de ninguém.
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000d2","role":"authenticated"}', true);
select throws_ok(
  $$select public.definir_espaco_do_recurso('categoria', (select id from public.categorias where nome = 'Mercado' limit 1), null)$$,
  'P0001', 'FINFLOW_RECURSO_NAO_ENCONTRADO',
  'Outra pessoa não move recurso alheio'
);

reset role;

select * from finish();

rollback;
