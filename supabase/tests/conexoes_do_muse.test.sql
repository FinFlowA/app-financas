-- Conectar o Muse pelo site ou app (migration 20261217120000_conexoes_do_muse.sql).
-- Rodam no CI num banco vazio com todas as migrations e desfazem tudo no fim.
begin;

create extension if not exists pgtap with schema extensions;

select plan(20);

insert into auth.users (id, email, raw_user_meta_data, created_at)
select ('f0000000-0000-4000-8000-0000000000' || u.sufixo)::uuid, 'muse-conexao-' || u.sufixo || '@finflow.test',
  '{"termos_versao":"2026-08-08-offline-seguranca-ia","data_nascimento":"1990-01-01","termos_aceitos_em":"2026-09-01T00:00:00Z"}'::jsonb, now()
from (values ('d1'), ('d2')) u(sufixo);

create function pg_temp.entrar(sufixo text, minutos integer default 0) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', 'f0000000-0000-4000-8000-0000000000' || sufixo, 'role', 'authenticated',
    'amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', extract(epoch from clock_timestamp() - make_interval(mins => minutos))::bigint)))::text, true);
$$;
grant execute on function pg_temp.entrar(text, integer) to public;

-- Quem pode chamar o quê.
set local role anon;
select throws_ok($$select public.criar_conexao_muse('leitura')$$, '42501', null, 'Visitante não cria conexão');
reset role;
select pg_temp.entrar('d1');
set local role authenticated;
select throws_ok($$select public.muse_autenticar(repeat('a', 64))$$, '42501', null, 'Usuário logado não consulta tokens');
select throws_ok($$select * from private.muse_conexoes$$, '42501', null, 'Usuário logado não lê a tabela');

-- Criar.
select throws_ok($$select public.criar_conexao_muse('admin')$$, 'P0001', 'MUSE_INVALID_PERMISSION', 'Permissão desconhecida');
select pg_temp.entrar('d1', 11);
select throws_ok($$select public.criar_conexao_muse('leitura')$$, 'P0001', 'AUTH_STEP_UP_REQUIRED', 'Sem login recente, não cria');
select set_config('request.jwt.claims', '{"sub":"f0000000-0000-4000-8000-0000000000d1","role":"authenticated"}', true);
select throws_ok($$select public.criar_conexao_muse('leitura')$$, 'P0001', 'AUTH_STEP_UP_REQUIRED', 'Sessão sem data de login não cria');
select pg_temp.entrar('d1');
select set_config('t.leitura', public.criar_conexao_muse('leitura')::text, true);
select set_config('t.completa', public.criar_conexao_muse('completa')::text, true);
select matches(current_setting('t.leitura')::jsonb ->> 'token', '^ffm_[A-Za-z0-9_-]{43}$', 'Token no formato que a função aceita');
select isnt(current_setting('t.leitura')::jsonb ->> 'token', current_setting('t.completa')::jsonb ->> 'token', 'Cada conexão tem o seu token');
select is(jsonb_array_length(public.listar_conexoes_muse()), 2, 'As duas aparecem na lista');
select ok(public.listar_conexoes_muse()::text !~ '(ffm_|token_hash)', 'A lista não devolve token nem hash');
select lives_ok($$select public.criar_conexao_muse('leitura')$$, 'Terceira conexão');
select throws_ok($$select public.criar_conexao_muse('leitura')$$, 'P0001', 'MUSE_CONNECTION_LIMIT', 'No máximo três ativas');

-- Só o hash fica guardado.
reset role;
select is((select count(*) from private.muse_conexoes c where c.token_hash = encode(extensions.digest(current_setting('t.leitura')::jsonb ->> 'token', 'sha256'), 'hex')), 1::bigint, 'O banco guarda o hash SHA-256 do token');

-- A Edge Function acha o dono e a permissão.
create function pg_temp.autenticar(nome text) returns jsonb language plpgsql as $$
declare saida jsonb;
begin
  perform set_config('role', 'service_role', true);
  saida := public.muse_autenticar(encode(extensions.digest(current_setting('t.' || nome)::jsonb ->> 'token', 'sha256'), 'hex'));
  perform set_config('role', 'none', true);
  return saida;
end $$;
select is(pg_temp.autenticar('leitura'), '{"usuario_id":"f0000000-0000-4000-8000-0000000000d1","permissao":"leitura"}'::jsonb, 'Token só de leitura');
select is(pg_temp.autenticar('completa') ->> 'permissao', 'completa', 'Token completo');
select isnt((select ultimo_uso_em from private.muse_conexoes where id = (current_setting('t.completa')::jsonb ->> 'id')::uuid), null, 'O uso fica registrado');

-- Desconectar: só o dono, e vale na hora.
select pg_temp.entrar('d2');
set local role authenticated;
select is(public.desconectar_muse((current_setting('t.completa')::jsonb ->> 'id')::uuid), false, 'Outra pessoa não desconecta');
select is(public.listar_conexoes_muse(), '[]'::jsonb, 'Nem vê as conexões');
reset role;
select pg_temp.entrar('d1', 60);
set local role authenticated;
select is(public.desconectar_muse((current_setting('t.completa')::jsonb ->> 'id')::uuid), true, 'O dono desconecta sem digitar a senha');
reset role;
select is(pg_temp.autenticar('completa'), null, 'Token desconectado não vale mais');

select * from finish();
rollback;
