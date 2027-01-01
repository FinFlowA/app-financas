-- Conclusão independente do saldo e das movimentações posteriores.
begin;
create extension if not exists pgtap with schema extensions;
select plan(26);

insert into auth.users (id, email, raw_user_meta_data, created_at)
select ('f0000000-0000-4000-8000-0000000000' || sufixo)::uuid, 'conquista-' || sufixo || '@finflow.test',
  '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()
from (values ('a1'), ('a2'), ('a3')) as usuarios(sufixo);

insert into public.billing_settings (id) select true where not exists (select 1 from public.billing_settings);
insert into public.parcerias (solicitante_id, convidado_email, convidado_id, status)
values ('f0000000-0000-4000-8000-0000000000a1', 'conquista-a2@finflow.test', 'f0000000-0000-4000-8000-0000000000a2', 'aceito');

insert into public.contas (nome, saldo_inicial, user_id)
values ('Corrente', 1000, 'f0000000-0000-4000-8000-0000000000a1');
insert into public.caixinhas (user_id, nome, meta_valor, saldo_atual, cor, icone, compartilhado, arquivado)
select 'f0000000-0000-4000-8000-0000000000a1'::uuid, nome, 500, 100.25, '#2A9D8F', 'savings', comum, arquivo
from (values ('Viagem', false, false), ('Casa', true, false), ('Antigo', false, true)) as dados(nome, comum, arquivo);

-- Guarda o identificador antes de trocar de usuário para testar a RPC mesmo sem visibilidade.
select set_config('t.viagem', id::text, true) from public.caixinhas where nome = 'Viagem';
create function pg_temp.viagem() returns bigint language sql as $$
  select current_setting('t.viagem')::bigint
$$;
create function pg_temp.hoje() returns date language sql as $$
  select (now() at time zone 'America/Sao_Paulo')::date
$$;
create function pg_temp.mover(operacao text, valor numeric) returns text language sql as $$
  select public.execute_manual_financial_action('move_goal', jsonb_build_object(
    'operation', operacao, 'goal_id', pg_temp.viagem(), 'value', valor,
    'account_id', (select id from public.contas where nome = 'Corrente'),
    'description', 'Viagem', 'frequency', 'unica', 'realization_date', pg_temp.hoje()
  ), gen_random_uuid(), auth.uid(), clock_timestamp()) ->> 'ok'
$$;
create function pg_temp.retrato_preservado(saldo numeric) returns boolean language sql as $$
  select saldo_atual = saldo and status = 'concluido' and concluido_em = pg_temp.hoje()
    and valor_concluido = 100.25 from public.caixinhas where id = pg_temp.viagem()
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000a1","role":"authenticated","email":"conquista-a1@finflow.test"}', true);

select ok((select status = 'ativo' and concluido_em is null and valor_concluido is null
  from public.caixinhas where id = pg_temp.viagem()), 'Objetivo nasce ativo e sem retrato');
select throws_ok($$select public.concluir_objetivo(pg_temp.viagem(), pg_temp.hoje() + 1)$$,
  'P0001', 'FINFLOW_GOAL_FUTURE_DATE', 'Não aceita data futura');
select throws_ok($$select public.concluir_objetivo((select id from public.caixinhas where nome = 'Antigo'))$$,
  'P0001', 'FINFLOW_GOAL_ARCHIVED', 'Não conclui objetivo arquivado');
select is(public.concluir_objetivo(pg_temp.viagem()), jsonb_build_object(
  'goal_id', pg_temp.viagem(), 'status', 'concluido', 'concluido_em', pg_temp.hoje(),
  'valor_concluido', 100.25, 'meta_valor', 500, 'saldo_atual', 100.25),
  'Conclui abaixo da meta com a data de hoje em São Paulo');
select throws_ok($$select public.concluir_objetivo(pg_temp.viagem())$$,
  'P0001', 'FINFLOW_GOAL_ALREADY_COMPLETED', 'Não conclui duas vezes');

select throws_ok($$update public.caixinhas set status = 'ativo', concluido_em = null, valor_concluido = null where id = pg_temp.viagem()$$,
  'P0001', 'FINFLOW_GOAL_COMPLETION_RPC_REQUIRED', 'Nem o dono pode reabrir diretamente');
select throws_ok($$update public.caixinhas set concluido_em = pg_temp.hoje() - 1 where id = pg_temp.viagem()$$,
  'P0001', 'FINFLOW_GOAL_COMPLETION_RPC_REQUIRED', 'Não altera a data diretamente');
select throws_ok($$update public.caixinhas set valor_concluido = 500 where id = pg_temp.viagem()$$,
  'P0001', 'FINFLOW_GOAL_COMPLETION_RPC_REQUIRED', 'Não altera o valor diretamente');

select is(pg_temp.mover('resgatar', 20), 'true', 'Resgate parcial');
select ok(pg_temp.retrato_preservado(80.25), 'Resgate parcial preserva a conquista');
select is(pg_temp.mover('resgatar', 80.25), 'true', 'Resgate do restante');
select ok(pg_temp.retrato_preservado(0), 'Mesmo zerando o saldo, a conquista permanece');
select is(pg_temp.mover('guardar', 50), 'true', 'Novo aporte');
select ok(pg_temp.retrato_preservado(50), 'Aporte preserva a conquista');
select lives_ok($$select public.registrar_rendimento_objetivo(pg_temp.viagem(), 55, pg_temp.hoje())$$,
  'Registra rendimento depois da conclusão');
select ok(pg_temp.retrato_preservado(55), 'Rendimento preserva a conquista');

select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000a3","role":"authenticated"}', true);
select is((select count(*) from public.caixinhas where id = pg_temp.viagem()), 0::bigint, 'Outra pessoa não vê o objetivo');
select throws_ok($$select public.concluir_objetivo(pg_temp.viagem())$$,
  'P0001', 'FINFLOW_GOAL_NOT_FOUND', 'Outra pessoa não conclui nem descobre o estado');
select throws_ok($$select public.reabrir_objetivo(pg_temp.viagem())$$,
  'P0001', 'FINFLOW_GOAL_NOT_FOUND', 'Outra pessoa não reabre');

select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000a2","role":"authenticated"}', true);
select throws_ok($$select public.reabrir_objetivo(pg_temp.viagem())$$,
  'P0001', 'FINFLOW_GOAL_NOT_FOUND', 'Parceiro não reabre objetivo privado');
select throws_ok($$select public.concluir_objetivo((select id from public.caixinhas where nome = 'Casa'), pg_temp.hoje() - 1)$$,
  'P0001', 'FINFLOW_GOAL_NOT_FOUND', 'Parceiro não conclui nem o objetivo compartilhado (só o dono)');

select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);
select lives_ok($$select public.concluir_objetivo((select id from public.caixinhas where nome = 'Casa'), pg_temp.hoje() - 1)$$,
  'Dono conclui com data informada');
select ok((select status = 'concluido' and concluido_em = pg_temp.hoje() - 1 and valor_concluido = 100.25
  from public.caixinhas where nome = 'Casa'), 'A data informada e o saldo ficam gravados');

select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);
select is(public.reabrir_objetivo(pg_temp.viagem()), jsonb_build_object('goal_id', pg_temp.viagem(), 'status', 'ativo'),
  'Dono reabre o objetivo');
select ok((select status = 'ativo' and concluido_em is null and valor_concluido is null and saldo_atual = 55
  from public.caixinhas where id = pg_temp.viagem()), 'Reabrir limpa o retrato e mantém o saldo atual');
select throws_ok($$select public.reabrir_objetivo(pg_temp.viagem())$$,
  'P0001', 'FINFLOW_GOAL_NOT_COMPLETED', 'Não reabre objetivo ativo');

reset role;
select * from finish();
rollback;
