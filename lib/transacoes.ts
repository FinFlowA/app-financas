export type FrequenciaRecorrencia = "semanal" | "mensal" | "anual";

export interface TransacaoComDatas {
  status?: string | null;
  data_vencimento?: string | null;
  data_realizacao?: string | null;
}

export function dataEfetivaTransacao(transacao: TransacaoComDatas): string {
  if (transacao.status === "paga") {
    return transacao.data_realizacao || transacao.data_vencimento || "";
  }
  return transacao.data_vencimento || "";
}

const DESTINO_TRANSFERENCIA_REGEX = /\s*\[Destino:(\d+)\]\s*$/;
const OBJETIVO_TRANSFERENCIA_REGEX = /\s*\[Objetivo:(\d+):(guardar|resgatar)\]\s*$/;
const SERIE_REGEX = /\s*\[Serie:([A-Za-z0-9_-]+)\]/;
const SALDO_PARCIAL_REGEX = /\s*\[SaldoParcial:(\d+)\]/;
const METADADOS_INTERNOS_FINAIS_REGEX = /\s*(?:\[(?:Serie:[A-Za-z0-9_-]+|Destino:\d+|Objetivo:\d+:(?:guardar|resgatar)|SaldoParcial:\d+)\]\s*)+$/;
const MARCADORES_OBJETIVO = ["[Objetivo:", "Guardar em:", "Resgate de:"] as const;
const CACHE_MOVIMENTOS_OBJETIVO_LIMITE = 2_000;
const cacheMovimentosObjetivo = new Map<string, MovimentoObjetivo | null>();

export type OperacaoObjetivo = "guardar" | "resgatar";

export interface MovimentoObjetivo {
  objetivoId: number | null;
  operacao: OperacaoObjetivo;
  nomeLegado?: string;
}

const salvarMovimentoObjetivoNoCache = (
  texto: string,
  resultado: MovimentoObjetivo | null,
): MovimentoObjetivo | null => {
  cacheMovimentosObjetivo.set(texto, resultado);
  if (cacheMovimentosObjetivo.size > CACHE_MOVIMENTOS_OBJETIVO_LIMITE) {
    const primeiraChave = cacheMovimentosObjetivo.keys().next().value;
    if (primeiraChave !== undefined) cacheMovimentosObjetivo.delete(primeiraChave);
  }
  return resultado;
};

export function isTransferencia(descricao?: string | null): boolean {
  return (descricao ?? "").includes("[Transf.]");
}

export function getContaDestinoTransferencia(descricao?: string | null): number | null {
  const match = (descricao ?? "").match(DESTINO_TRANSFERENCIA_REGEX);
  return match ? Number(match[1]) : null;
}

export function descricaoTransferencia(descricao: string, contaDestinoId: number): string {
  return `[Transf.] ${descricao.trim()} [Destino:${contaDestinoId}]`;
}

export function adicionarIdSerie(descricao: string, serieId: string): string {
  const texto = descricao.trim();
  const metadadoFinal = texto.match(/\s*(\[(?:Destino:\d+|Objetivo:\d+:(?:guardar|resgatar))\])\s*$/);
  if (!metadadoFinal) return `${texto} [Serie:${serieId}]`;

  const inicioMetadado = metadadoFinal.index ?? texto.length - metadadoFinal[0].length;
  return `${texto.slice(0, inicioMetadado).trim()} [Serie:${serieId}] ${metadadoFinal[1]}`;
}

export function getIdSerie(descricao?: string | null): string | null {
  return (descricao ?? "").match(SERIE_REGEX)?.[1] ?? null;
}

export function getIdSaldoParcial(descricao?: string | null): number | null {
  const id = (descricao ?? "").match(SALDO_PARCIAL_REGEX)?.[1];
  return id ? Number(id) : null;
}

export function adicionarVinculoSaldoParcial(descricao: string, transacaoRestanteId: number): string {
  return `${descricao.trim()} [SaldoParcial:${transacaoRestanteId}]`;
}

export function removerVinculoSaldoParcial(descricao: string): string {
  return descricao.replace(SALDO_PARCIAL_REGEX, "").trim();
}

export function descricaoTransferenciaObjetivo(
  descricao: string,
  nomeObjetivo: string,
  objetivoId: number,
  operacao: OperacaoObjetivo,
): string {
  const texto = descricao.trim();
  const recorrenciaEncontrada = texto.match(/\s*(\(\d+\/\d+\)|\(Fixa(?: semanal| anual)?\))$/)?.[0] ?? "";
  const recorrencia = recorrenciaEncontrada ? ` ${recorrenciaEncontrada.trim()}` : "";
  const textoSemRecorrencia = recorrenciaEncontrada ? texto.slice(0, -recorrenciaEncontrada.length).trim() : texto;
  const rotuloObjetivo = operacao === "guardar" ? `Guardar em: ${nomeObjetivo}` : `Resgate de: ${nomeObjetivo}`;
  const textoVisivel = textoSemRecorrencia
    ? `${textoSemRecorrencia} · ${rotuloObjetivo}${recorrencia}`
    : `${rotuloObjetivo}${recorrencia}`;

  return `[Transf.] ${textoVisivel} [Objetivo:${objetivoId}:${operacao}]`;
}

/** Id do lançamento criado, na resposta do banco (create_transaction). */
export function idDoLancamentoCriado(resultado: unknown): number | null {
  const dados = (resultado ?? {}) as { transaction_ids?: unknown[]; transaction_id?: unknown };
  const id = Number(dados.transaction_ids?.[0] ?? dados.transaction_id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function descricaoVisivel(descricao: string): string {
  return descricao
    .replace(/\s*\[PagFatura:\d+:\d{4}-\d{2}:[^\]]+\]\s*$/, "")
    .replace(DESTINO_TRANSFERENCIA_REGEX, "")
    .replace(OBJETIVO_TRANSFERENCIA_REGEX, "")
    .replace(SERIE_REGEX, "")
    .replace(SALDO_PARCIAL_REGEX, "")
    .replace(/^\[Transf\.\]\s*/, "")
    .trim();
}

export function substituirDescricaoBase(descricaoOriginal: string, novaBase: string): string {
  const metadado = descricaoOriginal.match(METADADOS_INTERNOS_FINAIS_REGEX)?.[0] ?? "";
  const recorrencia = descricaoVisivel(descricaoOriginal).match(/\s*(\(\d+\/\d+\)|\(Fixa(?: semanal| anual)?\))$/)?.[0] ?? "";
  const prefixo = isTransferencia(descricaoOriginal) ? "[Transf.] " : "";
  return `${prefixo}${novaBase.trim()}${recorrencia}${metadado}`.trim();
}

export function getMovimentoObjetivo(descricao?: string | null): MovimentoObjetivo | null {
  const texto = descricao ?? "";

  // A imensa maioria dos lançamentos não pertence a um objetivo. Evita
  // executar a cadeia de regex/replaces abaixo em cada passe dos dashboards.
  if (!MARCADORES_OBJETIVO.some((marcador) => texto.includes(marcador))) return null;

  const resultadoEmCache = cacheMovimentosObjetivo.get(texto);
  if (resultadoEmCache !== undefined || cacheMovimentosObjetivo.has(texto)) {
    return resultadoEmCache ?? null;
  }

  const marcador = texto.match(OBJETIVO_TRANSFERENCIA_REGEX);
  if (marcador) {
    const resultado: MovimentoObjetivo = {
      objetivoId: Number(marcador[1]),
      operacao: marcador[2] as OperacaoObjetivo,
    };
    return salvarMovimentoObjetivoNoCache(texto, resultado);
  }

  const visivel = descricaoVisivel(texto)
    .replace(/\s*\(\d+\/\d+\)$/, "")
    .replace(/\s*\(Fixa(?: semanal| anual)?\)$/, "")
    .trim();
  const legado = visivel.match(/^(Guardar em|Resgate de):\s*(.+)$/);
  if (!legado) return salvarMovimentoObjetivoNoCache(texto, null);

  const resultado: MovimentoObjetivo = {
    objetivoId: null,
    operacao: legado[1] === "Guardar em" ? "guardar" : "resgatar",
    nomeLegado: legado[2].trim(),
  };
  return salvarMovimentoObjetivoNoCache(texto, resultado);
}

export function isMovimentoObjetivo(descricao?: string | null): boolean {
  return getMovimentoObjetivo(descricao) !== null;
}

export interface ParcelaRecorrencia {
  base: string;
  atual: number;
  total: number;
}

export function getParcelaRecorrencia(descricao?: string | null): ParcelaRecorrencia | null {
  const match = descricaoVisivel(descricao ?? "").match(/^(.+)\s+\((\d+)\/(\d+)\)$/);
  if (!match) return null;
  return { base: match[1].trim(), atual: Number(match[2]), total: Number(match[3]) };
}

export function sufixoRecorrencia(frequencia: FrequenciaRecorrencia): string {
  return frequencia === "mensal" ? "(Fixa)" : `(Fixa ${frequencia})`;
}

export function isRecorrenciaFixa(descricao: string): boolean {
  return /\(Fixa(?: semanal| anual)?\)(?:\s*\[(?:Serie:[A-Za-z0-9_-]+|Destino:\d+|Objetivo:\d+:(?:guardar|resgatar)|SaldoParcial:\d+)\])*$/.test(descricao);
}

export function descricaoBaseRecorrencia(descricao: string): string {
  return descricaoVisivel(descricao)
    .replace(/\s*\(\d+\/\d+\)$/, "")
    .replace(/\s*\(Fixa(?: semanal| anual)?\)$/, "")
    .trim();
}

export function adicionarRecorrencia(
  dataBase: Date,
  indice: number,
  frequencia: FrequenciaRecorrencia,
): Date {
  if (frequencia === "semanal") {
    const data = new Date(dataBase);
    data.setDate(data.getDate() + indice * 7);
    return data;
  }

  const meses = frequencia === "anual" ? indice * 12 : indice;
  const ano = dataBase.getFullYear();
  const mes = dataBase.getMonth() + meses;
  const primeiroDia = new Date(ano, mes, 1);
  const ultimoDia = new Date(
    primeiroDia.getFullYear(),
    primeiroDia.getMonth() + 1,
    0,
  ).getDate();

  return new Date(
    primeiroDia.getFullYear(),
    primeiroDia.getMonth(),
    Math.min(dataBase.getDate(), ultimoDia),
  );
}

function dataIsoParaUtc(data: string): number {
  const [ano, mes, dia] = data.slice(0, 10).split("-").map(Number);
  return Date.UTC(ano, mes - 1, dia);
}

function utcParaDataIso(instante: number): string {
  return new Date(instante).toISOString().slice(0, 10);
}

/** Dias de `de` até `ate` (datas "AAAA-MM-DD"). */
export function diasEntreDatas(de: string, ate: string): number {
  return Math.round((dataIsoParaUtc(ate) - dataIsoParaUtc(de)) / 86_400_000);
}

/**
 * A série é de intervalo curto (semanal, fixa ou parcelada) quando o
 * rótulo diz isso ou quando outro item está a menos de 28 dias da referência.
 * As parcelas não dizem o intervalo na descrição. Mesma regra do banco
 * (ai_execute_transaction_action).
 */
export function serieTemIntervaloCurto(descricao: string, datasDaSerie: readonly string[], dataReferencia: string): boolean {
  if (/\(Fixa semanal\)/.test(descricaoVisivel(descricao))) return true;
  return datasDaSerie.some((data) => {
    const distancia = Math.abs(diasEntreDatas(dataReferencia, data));
    return distancia >= 1 && distancia <= 27;
  });
}

/**
 * Nova data de um item quando a data da série é editada ("esta e as
 * próximas"). Séries de intervalo curto andam todas o mesmo número de dias;
 * as mensais e anuais mantêm cada item no seu mês, no novo dia (limitado ao
 * último dia do mês).
 */
export function novaDataItemSerie(dataItem: string, dataAntiga: string, dataNova: string, intervaloCurto: boolean): string {
  if (dataAntiga === dataNova) return dataItem;
  if (intervaloCurto) return utcParaDataIso(dataIsoParaUtc(dataItem) + diasEntreDatas(dataAntiga, dataNova) * 86_400_000);
  const [ano, mes] = dataItem.slice(0, 10).split("-").map(Number);
  const novoDia = Number(dataNova.slice(8, 10));
  const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return `${ano}-${String(mes).padStart(2, "0")}-${String(Math.min(novoDia, ultimoDia)).padStart(2, "0")}`;
}

/** Todos os ids criados por uma ação (série parcelada ou fixa inclui todos). */
export function idsDosLancamentosCriados(resultado: unknown): number[] {
  const dados = (resultado ?? {}) as { transaction_ids?: unknown[]; transaction_id?: unknown };
  const ids = dados.transaction_ids ?? [dados.transaction_id];
  return ids.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}
