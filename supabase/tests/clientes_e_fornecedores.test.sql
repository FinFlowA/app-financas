-- Clientes e fornecedores (migration 20261211120000_clientes_e_fornecedores.sql).
-- Rodam no CI num banco vazio com todas as migrations aplicadas e desfazem
-- tudo no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(10);

insert into auth.users (id, email, raw_user_meta_data, created_at) values
  ('f0000000-0000-4000-8000-0000000000e1', 'contatos-dono@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()),
  ('f0000000-0000-4000-8000-0000000000e2', 'contatos-outro@finflow.test',
   '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now());
insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000e1","role":"authenticated"}', true);

insert into public.empresas (nome) values ('Oficina Teste');
insert into public.contas (nome, saldo_inicial, cor, user_id, empresa_id) values
  ('Caixa da oficina', 0, '#2A9D8F', 'f0000000-0000-4000-8000-0000000000e1', (select id from public.empresas where nome = 'Oficina Teste')),
  ('Carteira pessoal', 0, '#2A9D8F', 'f0000000-0000-4000-8000-0000000000e1', null);
insert into public.categorias (nome, cor, icone, tipo, user_id, empresa_id) values
  ('Serviços', '#2A9D8F', 'label', 'receita', 'f0000000-0000-4000-8000-0000000000e1', (select id from public.empresas where nome = 'Oficina Teste')),
  ('Peças', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000e1', (select id from public.empresas where nome = 'Oficina Teste'));

insert into public.contatos (empresa_id, tipo, nome, documento) values
  ((select id from public.empresas where nome = 'Oficina Teste'), 'cliente', '  Cliente Ana  ', '123.456.789-00'),
  ((select id from public.empresas where nome = 'Oficina Teste'), 'fornecedor', 'Autopeças Beta', null);
select is((select nome from public.contatos where documento = '123.456.789-00'), 'Cliente Ana', 'Contato criado, nome sem espaços nas pontas');

select public.execute_manual_financial_action('create_transaction', jsonb_build_object(
  'type', 'receita', 'value', 300, 'description', 'Revisão', 'status', 'pendente',
  'scheduled_date', (current_date + 1)::text,
  'account_id', (select id from public.contas where nome = 'Caixa da oficina'),
  'category_id', (select id from public.categorias where nome = 'Serviços'),
  'frequency', 'unica'), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000e1', clock_timestamp());
select public.execute_manual_financial_action('create_transaction', jsonb_build_object(
  'type', 'despesa', 'value', 120, 'description', 'Pastilhas', 'status', 'pendente',
  'scheduled_date', (current_date + 1)::text,
  'account_id', (select id from public.contas where nome = 'Caixa da oficina'),
  'category_id', (select id from public.categorias where nome = 'Peças'),
  'frequency', 'unica'), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000e1', clock_timestamp());

select lives_ok(
  $$update public.transacoes set contato_id = (select id from public.contatos where nome = 'Cliente Ana') where descricao = 'Revisão'$$,
  'Receita aceita cliente'
);
select lives_ok(
  $$update public.transacoes set contato_id = (select id from public.contatos where nome = 'Autopeças Beta') where descricao = 'Pastilhas'$$,
  'Despesa aceita fornecedor'
);
select throws_ok(
  $$update public.transacoes set contato_id = (select id from public.contatos where nome = 'Cliente Ana') where descricao = 'Pastilhas'$$,
  'P0001', 'FINFLOW_CONTATO_TIPO',
  'Despesa recusa quem é só cliente'
);
select throws_ok(
  $$update public.transacoes set contato_id = (select id from public.contatos where nome = 'Autopeças Beta') where descricao = 'Revisão'$$,
  'P0001', 'FINFLOW_CONTATO_TIPO',
  'Receita recusa quem é só fornecedor'
);
update public.contatos set tipo = 'ambos', empresa_id = null where nome = 'Cliente Ana';
select is((select empresa_id from public.contatos where nome = 'Cliente Ana'), (select id from public.empresas where nome = 'Oficina Teste'), 'A empresa do contato não muda depois de criado');
select lives_ok(
  $$update public.transacoes set contato_id = (select id from public.contatos where nome = 'Cliente Ana') where descricao = 'Pastilhas'$$,
  'Contato dos dois tipos vale em despesa'
);

-- Conta pessoal com contato da empresa é recusada.
insert into public.categorias (nome, cor, icone, tipo, user_id) values ('Lanches', '#E76F51', 'label', 'despesa', 'f0000000-0000-4000-8000-0000000000e1');
select public.execute_manual_financial_action('create_transaction', jsonb_build_object(
  'type', 'despesa', 'value', 20, 'description', 'Lanche', 'status', 'pendente',
  'scheduled_date', (current_date + 1)::text,
  'account_id', (select id from public.contas where nome = 'Carteira pessoal'),
  'category_id', (select id from public.categorias where nome = 'Lanches'),
  'frequency', 'unica'), gen_random_uuid(), 'f0000000-0000-4000-8000-0000000000e1', clock_timestamp());
select throws_ok(
  $$update public.transacoes set contato_id = (select id from public.contatos where nome = 'Autopeças Beta') where descricao = 'Lanche'$$,
  'P0001', 'FINFLOW_ESPACO_DIFERENTE',
  'Lançamento pessoal recusa contato da empresa'
);

-- Outra pessoa não vê nem usa os contatos.
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000e2","role":"authenticated"}', true);
select is((select count(*)::integer from public.contatos), 0, 'Outra pessoa não vê os contatos');
select throws_ok(
  $$insert into public.contatos (empresa_id, tipo, nome) values ((select id from public.empresas where nome = 'Oficina Teste' limit 1), 'cliente', 'Intruso')$$,
  'P0001', 'FINFLOW_EMPRESA_INVALIDA',
  'Outra pessoa não cria contato numa empresa que não é dela'
);

select * from finish();

rollback;
