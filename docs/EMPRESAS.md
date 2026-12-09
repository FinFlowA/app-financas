# Controle empresarial (espaços)

Cada conta do FinFlow tem o espaço **Pessoal** e pode ter **empresas**. Cada empresa tem contas, categorias, cartões e objetivos próprios. O site e o app mostram só o espaço aberto: Início, Histórico, Fluxo de caixa, Calendário, Conciliação, Relatórios, Objetivos e Cartões.

## Banco (`20261210120000_empresas_e_espacos.sql`)

- `public.empresas`: nome, documento (CNPJ/CPF opcional), cor, arquivada. RLS: cada pessoa vê e edita só as próprias.
- `empresa_id` em `contas`, `categorias`, `cartoes` e `caixinhas`. `null` = Pessoal.
- Quem pode criar empresas: `private.empresas_liberadas` (lista de acesso até os planos existirem), no máximo 30 por pessoa. `public.empresas_disponiveis()` diz se a pessoa logada está liberada.
- Gatilhos:
  - recurso só pode ir para empresa da mesma pessoa;
  - conta e objetivo compartilhados com parceiro ficam no Pessoal;
  - recurso com lançamentos não muda de espaço;
  - lançamento usa categoria, objetivo e cartão do mesmo espaço da conta.
- Transferência entre contas de espaços diferentes (aporte ou retirada) é permitida: aparece nos dois espaços, sem virar receita nem despesa.
- `public.definir_espaco_do_recurso(tipo, id, empresa_id)`: leva um recurso recém-criado (sem lançamentos) para uma empresa.

Liberar uma conta (SQL Editor, produção):

```sql
insert into private.empresas_liberadas (user_id)
select id from auth.users where lower(email) = lower('email@da.conta')
on conflict do nothing;
```

## Site

- Espaço aberto no cookie `finflow_espaco` (`web/src/lib/espaco-servidor.ts`, `espacoAtual()`); empresa inválida ou arquivada volta ao Pessoal.
- Consultas de contas, categorias, cartões e objetivos passam por `noEspacoDaConsulta`; transações por `filtroTransacoesDoUsuario` (contas do espaço e transferências que chegam nelas); itens de fatura por `cartoesDoEspaco()`.
- Seletor no menu lateral e no topo do celular; cadastro em `/empresas`.
- Recurso criado com uma empresa aberta vai para ela (`levarParaEspacoAtual`).

## App

- Espaço salvo por usuário no aparelho (`lib/espaco-app.ts`), carregado no layout das abas.
- Seletor no topo do Início (`components/SeletorEspaco.tsx`), com criação de empresa. Editar e arquivar: no site.
- No modo demonstração, os filtros de espaço não são aplicados.

## Ainda não feito

- Finn restrito ao espaço aberto (hoje ele vê todos os espaços).
- Fornecedores e clientes (etapa 2).
- Limite de empresas por plano.
