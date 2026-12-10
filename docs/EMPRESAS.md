# Controle empresarial (espaços)

Cada conta do FinFlow tem o espaço **Pessoal** e pode ter **empresas**. Cada empresa tem contas, categorias, cartões e objetivos próprios. O site e o app mostram só o espaço aberto: Início, Histórico, Fluxo de caixa, Calendário, Conciliação, Relatórios, Objetivos e Cartões.

## Banco (`20261210120000_empresas_e_espacos.sql`)

- `public.empresas`: nome, documento (CNPJ/CPF opcional), cor, arquivada. RLS: cada pessoa vê e edita só as próprias.
- `empresa_id` em `contas`, `categorias`, `cartoes` e `caixinhas`. `null` = Pessoal.
- Quem pode criar empresas: por enquanto, qualquer pessoa logada (`20261210130000_empresas_para_todos.sql`), no máximo 30 por pessoa. A tabela `private.empresas_liberadas` fica guardada, sem uso, para quando os planos restringirem.
- Gatilhos:
  - recurso só pode ir para empresa da mesma pessoa;
  - conta e objetivo compartilhados com parceiro ficam no Pessoal;
  - recurso com lançamentos não muda de espaço;
  - lançamento usa categoria, objetivo e cartão do mesmo espaço da conta.
- Transferência entre contas de espaços diferentes (aporte ou retirada) é permitida: aparece nos dois espaços, sem virar receita nem despesa.
- `public.definir_espaco_do_recurso(tipo, id, empresa_id)`: leva um recurso recém-criado (sem lançamentos) para uma empresa.

## Site

- Espaço aberto no cookie `finflow_espaco` (`web/src/lib/espaco-servidor.ts`, `espacoAtual()`); empresa inválida ou arquivada volta ao Pessoal.
- Consultas de contas, categorias, cartões e objetivos passam por `noEspacoDaConsulta`; transações por `filtroTransacoesDoUsuario` (contas do espaço e transferências que chegam nelas); itens de fatura por `cartoesDoEspaco()`.
- Seletor no menu lateral e no topo do celular, com as empresas e a opção "Gerenciar empresas…" (abre `/empresas`; sem empresas, "Adicionar empresa…"). Empresas não tem item próprio no menu.
- "Clientes e fornecedores" só aparece no menu com uma empresa aberta.
- Recurso criado com uma empresa aberta vai para ela (`levarParaEspacoAtual`).

## App

- Espaço salvo por usuário no aparelho (`lib/espaco-app.ts`), carregado no layout das abas.
- Seletor no topo do Início (`components/SeletorEspaco.tsx`), com criação de empresa. Editar e arquivar: no site.
- No modo demonstração, os filtros de espaço não são aplicados.
- Conta, cartão, objetivo e categoria criados pela RPC financeira nascem no Pessoal; com uma empresa aberta, `levarCriacaoParaEspaco` os leva para ela. Criação feita offline fica no Pessoal (o app avisa).

## Clientes e fornecedores (`20261211120000_clientes_e_fornecedores.sql`)

- Tabela `public.contatos` (sempre de uma empresa): tipo `cliente`, `fornecedor` ou `ambos`; nome, documento, e-mail, telefone e observação opcionais; pode ser arquivado. RLS só do dono.
- `transacoes.contato_id` (opcional, `ON DELETE SET NULL`). O gatilho `finflow_validar_contato_do_lancamento` exige: contato do mesmo usuário, conta do lançamento na mesma empresa do contato, só receita ou despesa (nada de transferência, objetivo ou pagamento de fatura), cliente em receita e fornecedor em despesa (`ambos` serve aos dois).
- Site: cadastro em `/contatos` (criar, editar, arquivar, excluir só sem lançamentos), com recebido, a receber, pago e a pagar de cada um; campo no Novo lançamento e no Editar, só com uma empresa aberta. Em série, "esta e as próximas" leva o contato às parcelas pendentes.
- App: campo no Novo lançamento e no Editar (`components/CampoContato.tsx`), com cadastro rápido só pelo nome. Documento, telefone e e-mail: no site.
- Teste de banco: `supabase/tests/clientes_e_fornecedores.test.sql`.

## Fornecedor nas compras do cartão (`20261212120000_fornecedor_nas_compras.sql`)

- `fatura_itens.contato_id` (opcional, `ON DELETE SET NULL`). O gatilho `finflow_validar_contato_da_compra` exige contato do dono, fornecedor ou ambos, da mesma empresa do cartão, e recusa os itens sintéticos da fatura (pagamento parcial e saldo anterior). Parcela ou repetição nova de uma série herda o fornecedor dela (inclusive na renovação das compras fixas).
- A compra continua sendo criada pela RPC financeira; o fornecedor é gravado em seguida por `definir_fornecedor_da_compra(item, contato, serie)`, que só altera esse campo. Com `serie`, vale para a compra e para as cobranças abertas da série.
- Site: campo opcional em Adicionar compra e em Editar compra (detalhe do cartão); o nome do fornecedor aparece na linha da compra. App: campo opcional em Nova compra.
- Em Clientes e fornecedores, as compras entram em Pago (fatura quitada) e A pagar (fatura em aberto), e contam para as regras de editar o tipo e excluir.
- Teste de banco: `supabase/tests/fornecedor_nas_compras.test.sql`.

## Ainda não feito

- Finn restrito ao espaço aberto (hoje ele vê todos os espaços).
- Conta conjunta: só no Pessoal (em empresa, Configurações mostra um aviso no lugar).
- Limite de empresas por plano (hoje: liberado para todos, até 30).
