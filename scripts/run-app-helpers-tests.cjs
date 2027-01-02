/* eslint-disable security/detect-non-literal-fs-filename, security/detect-non-literal-require */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "finflow-app-helpers-"));

function carregar(relativo) {
  const saida = ts.transpileModule(fs.readFileSync(path.join(root, relativo), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const destino = path.join(tempDir, `${path.basename(relativo, ".ts")}.cjs`);
  fs.writeFileSync(destino, saida);
  return require(destino);
}

// Contraste WCAG nos pares usados nas telas e diálogos.
const { finFlowTheme, visualAccent } = carregar("constants/finflow-design.ts");
function luminancia(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  const [r, g, b] = hex.slice(1).match(/../g).map((parte) => {
    const canal = parseInt(parte, 16) / 255;
    return canal <= 0.04045 ? canal / 12.92 : ((canal + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function exigirContraste(frente, fundo, minimo = 4.5) {
  const a = luminancia(frente);
  const b = luminancia(fundo);
  const razao = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  assert.ok(razao >= minimo, [frente, fundo, razao, "mínimo", minimo].join(" "));
}
const claro = finFlowTheme(false);
const escuro = finFlowTheme(true);
const { corBotaoNativo } = carregar("lib/cor-botao-nativo.ts");
for (const [dark, tema] of [[false, claro], [true, escuro]]) {
  for (const [papel, texto, fundo] of [
    ["neutral", tema.textMuted, tema.neutralFill],
    ["success", tema.success, tema.successFill],
    ["danger", tema.danger, tema.dangerFill],
    ["info", tema.info, tema.infoFill],
  ]) {
    const ios = corBotaoNativo(papel, tema, "ios");
    assert.equal(ios, texto);
    exigirContraste(ios, tema.surface);
    for (const plataforma of ["android", "web"]) {
      const preenchimento = corBotaoNativo(papel, tema, plataforma);
      assert.equal(preenchimento, fundo);
      exigirContraste("#FFFFFF", preenchimento);
      exigirContraste(preenchimento, tema.surface, 3);
    }
  }
  // FinFlowButton (Caixinhas e Início) sempre desenha texto branco sobre o fundo ajustado.
  for (const cor of [tema.textMuted, tema.success, tema.info, tema.danger, tema.primary,
    tema.action, tema.link, "#59636A"]) {
    exigirContraste("#FFFFFF", visualAccent(cor, dark, "button"));
  }
}
for (const tema of [claro, escuro]) {
  for (const fundo of [tema.background, tema.surface, tema.surfaceMuted]) {
    exigirContraste(tema.text, fundo);
    exigirContraste(tema.textMuted, fundo);
    exigirContraste(tema.primary, fundo);
  }
  exigirContraste(tema.primaryDark, tema.primarySoft);
  exigirContraste("#FFFFFF", tema.header);
}
for (const fundo of [claro.surface, claro.background, claro.surfaceElevated, claro.surfaceMuted, claro.primarySoft]) {
  for (const texto of [claro.text, claro.textMuted, claro.success, claro.danger, claro.warning, claro.info, claro.accent, claro.primary, claro.primaryDark]) {
    exigirContraste(texto, fundo);
  }
  exigirContraste(claro.fieldBorder, fundo, 3);
  exigirContraste(claro.focus, fundo, 3);
}
for (const acao of [claro.action, claro.confirm, claro.primary, claro.error, claro.notice, claro.link, claro.pending]) {
  exigirContraste("#FFFFFF", acao);
}
// Superfícies e tintas medidas no app, incluindo Relatórios e Planos.
for (const fundo of [claro.surface, claro.background, claro.surfaceElevated, claro.surfaceMuted,
  claro.primarySoft, "#F1ECFB", "#F0F0F0", "#F5F7F5", "#F8F9FA", "#FDF1E4"]) {
  exigirContraste(claro.textMuted, fundo, 7);
}
for (const fundo of [escuro.background, escuro.surface, escuro.surfaceMuted, escuro.surfaceElevated, "#242424"]) {
  for (const texto of [escuro.text, escuro.textMuted, escuro.success, escuro.danger, escuro.error,
    escuro.info, escuro.warning, escuro.link, escuro.accent, escuro.primary, escuro.destructive]) {
    exigirContraste(texto, fundo);
  }
  exigirContraste(escuro.fieldBorder, fundo, 3);
}
for (const fundo of ["#162E31", "#15312F"]) exigirContraste(escuro.success, fundo);
exigirContraste(escuro.error, "#292527", 3);
exigirContraste(escuro.onLight, "#EEF0F1", 3);
exigirContraste(escuro.textMuted, "#132625");
for (const texto of [escuro.textMuted, escuro.primary, escuro.success]) {
  exigirContraste(texto, escuro.primarySoft);
}
for (const tema of [claro, escuro]) {
  for (const fundo of [tema.action, tema.confirm, tema.successFill, tema.dangerFill,
    tema.warningFill, tema.infoFill, tema.accentFill, tema.neutralFill]) {
    exigirContraste("#FFFFFF", fundo);
    exigirContraste(fundo, tema.surfaceMuted, 3);
  }
}
for (const cor of ["#FFFFFF", "#E9C46A", "#2A9D8F", "#E76F51", "#000000", "#457B9D", "#8A05BE", "#3A86FF"]) {
  for (const dark of [false, true]) {
    exigirContraste("#FFFFFF", visualAccent(cor, dark, "fill"), 5.83);
    exigirContraste("#FFFFFF", visualAccent(cor, dark, "button"));
    exigirContraste(visualAccent(cor, dark), finFlowTheme(dark).surface);
    exigirContraste(visualAccent(cor, dark), finFlowTheme(dark).surfaceMuted);
  }
}
exigirContraste(visualAccent("#8A05BE", true), "#261E3D", 3);

const { getEstiloBanco } = carregar("lib/cores-banco.ts");
for (const dark of [false, true]) {
  const generico = getEstiloBanco("", dark);
  exigirContraste(generico.text, generico.bg);
  assert.deepEqual(getEstiloBanco("Outro banco", dark), generico);
  for (const nome of ["Nubank", "Nu", "Itaú", "Itau", "Inter", "Bradesco", "Banco do Brasil",
    "BB", "Santander", "Caixa", "C6", "Carteira", "Dinheiro"]) {
    const chip = getEstiloBanco(nome, dark);
    assert.notDeepEqual(chip, generico, nome);
    exigirContraste(chip.text, chip.bg);
  }
}
console.log("Contraste dos temas verificado.");

// Seletor com busca (contas, destino e categorias da nova transação).
const { filtrarOpcoesSeletor, normalizarBusca } = carregar("lib/seletor-busca.ts");
const opcoes = [
  { id: 1, titulo: "Café da manhã" },
  { id: 2, titulo: "Mercado" },
  { id: 3, titulo: "Conta Corrente Itaú", grupo: "Contas" },
  { id: 4, titulo: "Reserva de emergência", grupo: "Objetivos" },
];
assert.equal(normalizarBusca("  ÁÉÍ Ção "), "aei cao");
assert.deepEqual(filtrarOpcoesSeletor(opcoes, "").map((o) => o.id), [1, 2, 3, 4], "Busca vazia lista tudo.");
assert.deepEqual(filtrarOpcoesSeletor(opcoes, "cafe").map((o) => o.id), [1], "Busca ignora acentos.");
assert.deepEqual(filtrarOpcoesSeletor(opcoes, "MERC").map((o) => o.id), [2], "Busca ignora maiúsculas.");
assert.deepEqual(filtrarOpcoesSeletor(opcoes, "itau corrente").map((o) => o.id), [3], "Palavras em qualquer ordem.");
assert.deepEqual(filtrarOpcoesSeletor(opcoes, "reserva xyz"), [], "Todas as palavras precisam aparecer.");

// Círculo da cota de consultas ao Finn.
const { lerCotaConsultas, rotacoesAnel } = carregar("lib/cota-ia.ts");
assert.equal(lerCotaConsultas(null), null);
assert.equal(lerCotaConsultas({ model_limit: 0, model_remaining: 0 }), null, "Sem limite, sem círculo.");
assert.equal(lerCotaConsultas({ model_limit: "abc", model_remaining: 3 }), null);
assert.deepEqual(lerCotaConsultas({ model_limit: 20, model_remaining: 20 }), { restantes: 20, limite: 20, fracao: 1, nivel: "folgada" });
assert.equal(lerCotaConsultas({ model_limit: 20, model_remaining: 8 }).nivel, "atencao");
assert.equal(lerCotaConsultas({ model_limit: 20, model_remaining: 4 }).nivel, "critica");
assert.equal(lerCotaConsultas({ model_limit: 20, model_remaining: -3 }).restantes, 0, "Restantes nunca fica negativo.");
assert.equal(lerCotaConsultas({ model_limit: 20, model_remaining: 99 }).restantes, 20, "Restantes nunca passa do limite.");
assert.deepEqual(rotacoesAnel(0), { direita: -135, esquerda: null }, "Cota esgotada: anel vazio.");
assert.deepEqual(rotacoesAnel(0.5), { direita: 45, esquerda: null }, "Meia cota: metade direita cheia.");
assert.deepEqual(rotacoesAnel(1), { direita: 45, esquerda: 225 }, "Cota cheia: anel completo.");
assert.deepEqual(rotacoesAnel(2), rotacoesAnel(1), "Fração acima de 1 é limitada.");

// Lembretes de vencimento agendados com antecedência.
const lembretes = carregar("lib/lembretes-vencimento.ts");

const { estadoObjetivo, agruparObjetivos, celebracaoObjetivo, hojeEmSaoPaulo } = carregar("lib/objetivos-conclusao.ts");
const ativo = { status: "ativo", nome: "Viagem", meta_valor: 100, saldo_atual: 100, data_prazo: "2027-01-04" };
const abaixo = { ...ativo, saldo_atual: 79.75 };
assert.equal(estadoObjetivo(ativo).alcancado, true);
assert.equal(estadoObjetivo(ativo).concluido, false);
assert.equal(estadoObjetivo(abaixo).alcancado, false);
assert.equal(estadoObjetivo(abaixo).falta, 20.25);
const feito = { ...abaixo, status: "concluido", concluido_em: "2027-01-01", valor_concluido: 79.75 };
const zerado = { ...feito, saldo_atual: 0 };
assert.deepEqual(estadoObjetivo(zerado), { concluido: true, alcancado: true, valor: 79.75, progresso: 0.7975, falta: 20.25 });
assert.equal(agruparObjetivos([feito]).alcancados, agruparObjetivos([zerado]).alcancados);
const anterior = { ...feito, concluido_em: "2026-12-31" };
const arquivado = { ...feito, arquivado: true };
const gruposObjetivos = agruparObjetivos([anterior, ativo, arquivado, zerado, abaixo]);
assert.equal(gruposObjetivos.alcancados, 3);
assert.equal(gruposObjetivos.total, 4);
assert.deepEqual(gruposObjetivos.secoes, [
  { titulo: "Ativos", itens: [ativo, abaixo] },
  { titulo: "Concluídos em 2027", itens: [zerado] },
  { titulo: "Concluídos em 2026", itens: [anterior] },
]);
assert.deepEqual(celebracaoObjetivo("carregar", false), { mostrar: false, confete: false });
assert.deepEqual(celebracaoObjetivo("reabrir", false), { mostrar: false, confete: false });
assert.deepEqual(celebracaoObjetivo("concluir", false), { mostrar: true, confete: true });
assert.deepEqual(celebracaoObjetivo("concluir", true), { mostrar: true, confete: false });
assert.equal(hojeEmSaoPaulo(new Date("2027-01-01T02:59:00Z")), "2026-12-31");
assert.deepEqual([ativo, abaixo, zerado, { ...abaixo, arquivado: true }].filter(lembretes.objetivoPendente), [abaixo]);

const agora = new Date(2026, 9, 1, 10, 30); // 01/10/2026 10h30
const transacoes = [
  { status: "pendente", tipo: "despesa", data_vencimento: "2026-10-01" },
  { status: "pendente", tipo: "despesa", data_vencimento: "2026-10-02" },
  { status: "pendente", tipo: "receita", data_vencimento: "2026-10-02" },
  { status: "paga", tipo: "despesa", data_vencimento: "2026-10-03" },
  { status: "pendente", tipo: "transferencia", data_vencimento: "2026-10-04" },
  { status: "pendente", tipo: "despesa", data_vencimento: "2026-10-20" },
  { status: "pendente", tipo: "despesa", data_vencimento: "2026-12-20" },
  { status: "pendente", tipo: "despesa", data_vencimento: "2026-09-30" },
  { status: "pendente", tipo: "despesa", data_vencimento: "" },
];
const grupos = lembretes.agruparVencimentosPorDia(transacoes, agora);
assert.deepEqual(
  grupos.map((g) => [g.dia.getDate(), g.dia.getMonth() + 1, g.despesas, g.receitas]),
  [[1, 10, 1, 0], [2, 10, 1, 1], [20, 10, 1, 0]],
  "Só pendentes de despesa/receita entre hoje e 30 dias.",
);
const agenda = lembretes.montarLembretesVencimento(transacoes, agora);
const descrever = (l) => `${l.quando.getDate()}/${l.quando.getMonth() + 1} ${l.quando.getHours()}h`;
assert.deepEqual(
  agenda.map(descrever),
  ["1/10 19h", "2/10 8h", "2/10 19h", "20/10 8h"],
  "Hoje só o que ainda vai acontecer; 19h só na primeira semana; dias seguintes agendados já.",
);
assert.equal(agenda[1].corpo, "Hoje vencem 1 despesa e 1 receita. Confira os detalhes no FinFlow.");
assert.equal(agenda[1].titulo, "Vencimentos de hoje");
assert.equal(agenda[0].corpo, "Ainda há 1 despesa com vencimento hoje. Caso já tenha sido resolvida, marque-a como concluída no FinFlow.");
const muitas = Array.from({ length: 40 }, (_, i) => {
  const dia = new Date(2026, 9, 2 + (i % 29));
  return { status: "pendente", tipo: "despesa", data_vencimento: `${dia.getFullYear()}-${String(dia.getMonth() + 1).padStart(2, "0")}-${String(dia.getDate()).padStart(2, "0")}` };
});
const agendaCheia = lembretes.montarLembretesVencimento(muitas, agora);
assert.equal(agendaCheia.length, lembretes.LIMITE_LEMBRETES_VENCIMENTO, "A agenda respeita o teto de lembretes.");
assert.ok(
  agendaCheia.every((l, i) => i === 0 || l.quando >= agendaCheia[i - 1].quando),
  "Os lembretes mais próximos têm prioridade.",
);
assert.deepEqual(lembretes.montarLembretesVencimento([], agora), []);

// Modo demonstração local: a Home pagina as transações com range() (como o
// PostgREST, índices inclusivos). Sem isso a Home do demo não carregava.
const testeDemo = (async () => {
  const { createLocalDemoQueryBuilder } = carregar("lib/local-demo/query-builder.ts");
  const banco = { transacoes: Array.from({ length: 7 }, (_, i) => ({ id: i + 1 })) };
  const pagina = (de, ate) => createLocalDemoQueryBuilder(banco, "transacoes", () => null)
    .select("id").order("id", { ascending: true }).range(de, ate);
  assert.deepEqual((await pagina(0, 2)).data.map((t) => t.id), [1, 2, 3], "Primeira página do range.");
  assert.deepEqual((await pagina(3, 5)).data.map((t) => t.id), [4, 5, 6], "Página do meio do range.");
  assert.deepEqual((await pagina(6, 8)).data.map((t) => t.id), [7], "Última página incompleta encerra a paginação.");
})();

// Avisos de atraso: sempre agendados (9h), nunca disparados na abertura.
const pendentes = [
  { status: "pendente", tipo: "despesa", data_vencimento: "2026-09-28" },
  { status: "pendente", tipo: "receita", data_vencimento: "2026-09-30" },
  { status: "pendente", tipo: "despesa", data_vencimento: "2026-10-01" },
  { status: "pendente", tipo: "despesa", data_vencimento: "2026-10-05" },
  { status: "paga", tipo: "despesa", data_vencimento: "2026-09-29" },
];
const quando = (l) => `${l.quando.getDate()}/${l.quando.getMonth() + 1} ${l.quando.getHours()}h`;
const depoisDas9 = lembretes.montarLembretesAtraso(pendentes, new Date(2026, 9, 1, 10, 30));
assert.deepEqual(depoisDas9.map(quando), ["2/10 9h", "6/10 9h"], "Depois das 9h: aviso na manhã seguinte e 'venceu ontem' no dia seguinte a cada vencimento.");
assert.equal(depoisDas9[0].corpo, "Você tem 2 despesas e 1 receita vencidas que ainda não foram concluídas. Confira no FinFlow.");
assert.equal(depoisDas9[1].corpo, "Ontem venceu 1 despesa, que ainda está pendente. Caso já tenha sido resolvida, marque-a como concluída no FinFlow.");
const antesDas9 = lembretes.montarLembretesAtraso(pendentes, new Date(2026, 9, 1, 7, 0));
assert.deepEqual(antesDas9.map(quando), ["1/10 9h", "2/10 9h", "6/10 9h"], "Antes das 9h: o primeiro aviso sai no mesmo dia.");
assert.match(antesDas9[0].corpo, /^Você tem 1 despesa e 1 receita vencidas que ainda não foram concluídas/);
assert.deepEqual(lembretes.montarLembretesAtraso([], new Date(2026, 9, 1, 10, 30)), []);

// Prazo do objetivo: sem valores em reais, só a % que falta e a data.
const objetivo = { nome: "Viagem", meta_valor: 1000, saldo_atual: 250, data_prazo: "2026-12-20" };
assert.deepEqual(lembretes.mensagemPrazoObjetivo(objetivo, 7), { titulo: "O prazo do seu objetivo termina em 7 dias", corpo: 'Ainda faltam 75% da meta de "Viagem", com prazo até 20/12/2026.' });
assert.equal(lembretes.mensagemPrazoObjetivo(objetivo, 1).titulo, "O prazo do seu objetivo termina amanhã");
assert.equal(lembretes.mensagemPrazoObjetivo(objetivo, 0).titulo, "O prazo do seu objetivo termina hoje");
assert.match(lembretes.mensagemPrazoObjetivo({ ...objetivo, saldo_atual: 996 }, 3).corpo, /Ainda falta 1% da meta/, "Com qualquer valor faltando, nunca 'faltam 0%'.");
assert.ok(!/R\$/.test(lembretes.mensagemPrazoObjetivo(objetivo, 7).corpo), "O aviso do objetivo não mostra valores.");

// Limite do cartão, como a tela de Cartões calcula: tudo o que não foi pago,
// inclusive a sobra de uma fatura antiga; só o fixo de mês futuro fica de fora.
const itensCartao = [
  { cartao_id: 1, mes_fatura: "2026-10", pago: false, descricao: "Mercado", valor: 100 },
  { cartao_id: 1, mes_fatura: "2026-11", pago: false, descricao: "Parcela 2/3", valor: "50" },
  { cartao_id: 1, mes_fatura: "2026-11", pago: false, descricao: "Streaming (Fixa)", valor: 30 },
  { cartao_id: 1, mes_fatura: "2026-10", pago: false, descricao: "Streaming (Fixa)", valor: 30 },
  { cartao_id: 1, mes_fatura: "2026-09", pago: false, descricao: "Antiga", valor: 999 },
  { cartao_id: 1, mes_fatura: "2026-10", pago: true, descricao: "Paga", valor: 999 },
  { cartao_id: 2, mes_fatura: "2026-10", pago: false, descricao: "Outro cartão", valor: 999 },
];
assert.equal(lembretes.limiteUsadoDoCartao(itensCartao, 1, "2026-10"), 1179);

// Aviso de limite do cartão: só porcentagens, sem valores em reais.
assert.deepEqual(lembretes.mensagemLimiteCartao({ nome: "Nubank", limite: 2000, limite_usado: 1700 }), { titulo: "Cartão Nubank com 85% do limite usado", corpo: "Ainda restam 15% do limite disponível." });
assert.equal(lembretes.mensagemLimiteCartao({ nome: "Nubank", limite: 2000, limite_usado: 1975 }).corpo, "Ainda resta 1% do limite disponível.");
assert.equal(lembretes.mensagemLimiteCartao({ nome: "Nubank", limite: 2000, limite_usado: 1995 }).corpo, "Não há mais limite disponível neste cartão.", "Nunca promete limite que não existe.");
assert.equal(lembretes.mensagemLimiteCartao({ nome: "Nubank", limite: 2000, limite_usado: 2300 }).titulo, "Cartão Nubank com 115% do limite usado");
assert.ok(!/R$/.test(JSON.stringify(lembretes.mensagemLimiteCartao({ nome: "Nubank", limite: 2000, limite_usado: 1700 }))), "O aviso do limite não mostra valores.");

const semEmoji = /\p{Extended_Pictographic}/u;
for (const arquivo of ["lib/notifications.ts", "lib/lembretes-vencimento.ts"]) {
  assert.ok(!semEmoji.test(fs.readFileSync(path.join(root, arquivo), "utf8")), `As notificações não podem ter emojis (${arquivo}).`);
}

const notificacoes = fs.readFileSync(path.join(root, "lib", "notifications.ts"), "utf8");
// Textos naturais, sem travessão ("—") em títulos e mensagens.
const linhasDosTextos = [
  ...notificacoes.split(/\r?\n/),
  ...fs.readFileSync(path.join(root, "lib", "lembretes-vencimento.ts"), "utf8").split(/\r?\n/),
];
for (const linha of linhasDosTextos) {
  if (/\b(title|body|titulo|corpo)\b\s*[:?]/.test(linha)) assert.ok(!linha.includes("—"), `Notificação com travessão: ${linha.trim()}`);
}
for (const l of [...agenda, ...depoisDas9, ...antesDas9]) assert.ok(!`${l.titulo} ${l.corpo}`.includes("—"), "Notificação com travessão.");
// Nada dispara segundos depois de abrir o app: tudo vai para horários fixos.
assert.ok(!/gatilhoIntervalo\(\d\)/.test(notificacoes), "Nenhuma notificação pode disparar logo após abrir o app.");
assert.ok(!fs.readFileSync(path.join(root, "app", "_layout.tsx"), "utf8").includes("exibirEventoObrigatorioLocal("),
  "Abrir o app não pode transformar avisos de parceria em notificação (eles aparecem dentro do app).");
assert.match(fs.readFileSync(path.join(root, "app", "(tabs)", "cartoes.tsx"), "utf8"), /cancelarLembretesDaFatura\(cartaoAberto\.id, mesPagamento\)/,
  "Pagar a fatura pelo app precisa cancelar os lembretes de vencimento dela.");
assert.match(notificacoes, /montarLembretesAtraso\(transacoes, agora\)/, "Os avisos de atraso precisam ser agendados.");
assert.match(
  notificacoes,
  /montarLembretesVencimento\(transacoes, agora\)/,
  "A agenda completa precisa agendar os próximos dias, não só o dia em que o app foi aberto.",
);

// Periodicidade e edição de datas de séries (mesma regra do banco).
const recorrencia = carregar("lib/transacoes.ts");
const dataIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
assert.equal(dataIso(recorrencia.adicionarRecorrencia(new Date(2031, 0, 1), 2, "semanal")), "2031-01-15");
assert.equal(dataIso(recorrencia.adicionarRecorrencia(new Date(2031, 0, 31), 1, "mensal")), "2031-02-28");
assert.equal(recorrencia.sufixoRecorrencia("mensal"), "(Fixa)");
assert.equal(recorrencia.sufixoRecorrencia("semanal"), "(Fixa semanal)");
assert.ok(recorrencia.isRecorrenciaFixa("Café (Fixa semanal) [Serie:abc123]"), "A fixa semanal é reconhecida como série fixa.");
assert.equal(recorrencia.descricaoBaseRecorrencia("Café (Fixa semanal) [Serie:abc123]"), "Café");
assert.equal(
  recorrencia.substituirDescricaoBase("Café (Fixa semanal) [Serie:abc123]", "Cafezinho"),
  "Cafezinho (Fixa semanal) [Serie:abc123]",
  "Trocar a descrição mantém o rótulo da série.",
);
// Parcelas semanais: o intervalo não está na descrição, vem da distância entre os itens.
assert.equal(recorrencia.serieTemIntervaloCurto("Aula (2/4) [Serie:x]", ["2031-01-01", "2031-01-08", "2031-01-15"], "2031-01-08"), true);
assert.equal(recorrencia.serieTemIntervaloCurto("Café (Fixa semanal) [Serie:x]", [], "2031-04-01"), true);
assert.equal(recorrencia.serieTemIntervaloCurto("Geladeira (2/3) [Serie:x]", ["2031-01-31", "2031-02-28", "2031-03-31"], "2031-02-28"), false,
  "Parcelas mensais (mesmo em fevereiro) não são série curta.");
assert.equal(recorrencia.novaDataItemSerie("2031-03-30", "2031-04-01", "2031-04-03", true), "2031-04-01", "Na série curta todos andam os mesmos dias.");
assert.equal(recorrencia.novaDataItemSerie("2031-03-31", "2031-02-28", "2031-02-10", false), "2031-03-10", "Na mensal, cada item fica no seu mês, no novo dia.");
assert.equal(recorrencia.novaDataItemSerie("2031-02-15", "2031-01-31", "2031-01-31", false), "2031-02-15", "Sem mudar a data, nenhum item muda.");
assert.equal(recorrencia.novaDataItemSerie("2031-02-15", "2031-01-10", "2031-01-31", false), "2031-02-28", "O novo dia respeita o fim do mês.");
// A edição de série no Histórico usa a regra (antes, a semanal ia toda para o mesmo dia do mês).
assert.match(fs.readFileSync(path.join(root, "app", "(tabs)", "transacoes.tsx"), "utf8"), /novaDataItemSerie\(item\.data_vencimento \|\| dataFormatada, transacaoEditando\.data_vencimento, dataFormatada, intervaloCurto\)/);
// O formulário do app oferece semanal, mensal e anual (sem diária) e envia a periodicidade das parcelas.
const telaInicio = fs.readFileSync(path.join(root, "app", "(tabs)", "index.tsx"), "utf8");
assert.match(telaInicio, /\(\["semanal", "mensal", "anual"\] as const\)/);
assert.match(telaInicio, /payload\.installment_frequency = frequenciaParcelada/);
assert.doesNotMatch(telaInicio, /"diaria"/, "Não existe repetição diária.");

// Meta (receitas) e limite (despesas) mensais das categorias: fila offline,
// campos e barra em Gerenciar Categorias (o cálculo é testado no site).
const { buildOfflineUpdateCommand } = carregar("lib/offline-update-core.ts");
assert.deepEqual(
  buildOfflineUpdateCommand("update_category", 7, 3, { monthly_limit: 800, monthly_goal: null }).payload.changes,
  { monthly_limit: 800, monthly_goal: null },
  "A edição offline aceita a meta e o limite, e null para tirar o valor.",
);
assert.throws(() => buildOfflineUpdateCommand("update_category", 7, 3, { meta: 1 }), /OFFLINE_UNSUPPORTED_UPDATE_FIELD/);
assert.match(telaInicio, /progressoDasCategorias\(categorias, transacoes, comprasCartao, mesCategorias\)/);
assert.match(telaInicio, /moverMesCategorias\(-1\)/, "Gerenciar Categorias navega entre meses.");
assert.match(telaInicio, /accessibilityLabel="Fechar Gerenciar Categorias"/, "Gerenciar Categorias tem o X para fechar.");
assert.match(telaInicio, /<ProgressoMetaCategoria progresso=\{progresso\}/);
assert.match(telaInicio, /\[tipoNovaCategoria === "receita" \? "monthly_goal" : "monthly_limit"\]: alvoNovo/);
assert.match(telaInicio, /changes\[catEditando\.tipo === "receita" \? "monthly_goal" : "monthly_limit"\] = alvoDesejado/);

// Histórico: a janela do período escolhe um mês ou um período de/até.
const telaHistorico = fs.readFileSync(path.join(root, "app", "(tabs)", "transacoes.tsx"), "utf8");
assert.match(telaHistorico, /Período do histórico/);
assert.match(telaHistorico, /onPress=\{\(\) => escolherMesAno\(anoSeletor, indice \+ 1\)\}/);
assert.match(telaHistorico, /dataFiltro >= periodoHistorico\.inicio && dataFiltro <= periodoHistorico\.fim/, "O período filtra os lançamentos.");
assert.match(telaHistorico, /vencimentoFatura < periodoHistorico\.inicio \|\| vencimentoFatura > periodoHistorico\.fim/, "No período, a fatura entra pelo vencimento.");
assert.match(telaHistorico, /Aplicar período/);

// Capturas de tela liberadas (07/10/2026): só o desfoque no seletor de apps do iOS continua.
const layoutApp = fs.readFileSync(path.join(root, "app", "_layout.tsx"), "utf8");
assert.doesNotMatch(layoutApp, /preventScreenCaptureAsync/, "O app não bloqueia mais capturas de tela.");
assert.match(layoutApp, /await screenCapture\.allowScreenCaptureAsync\(CHAVE_PROTECAO_TELA\);/);
assert.match(layoutApp, /enableAppSwitcherProtectionAsync\(0\.85\)/);

testeDemo.then(
  () => console.log("App helper tests passed."),
  (erro) => {
    console.error(erro);
    process.exit(1);
  },
);
