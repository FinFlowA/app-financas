type Objetivo = {
  status?: string;
  arquivado?: boolean;
  meta_valor: number;
  saldo_atual: number;
  concluido_em?: string | null;
  valor_concluido?: number | null;
};

export function estadoObjetivo(objetivo: Objetivo) {
  const concluido = objetivo.status === "concluido";
  const meta = Number(objetivo.meta_valor);
  const valor = Number(concluido ? objetivo.valor_concluido : objetivo.saldo_atual);
  const falta = Math.max(0, Math.round((meta - valor) * 100) / 100);
  return {
    concluido,
    alcancado: concluido || valor >= meta,
    valor,
    falta,
    progresso: meta > 0 ? Math.min(1, Math.max(0, valor / meta)) : 0,
  };
}

export function agruparObjetivos<T extends Objetivo>(objetivos: T[]) {
  const visiveis = objetivos.filter((item) => !item.arquivado);
  const ativos: T[] = [];
  const anos = new Map<string, T[]>();
  let alcancados = 0;
  for (const item of visiveis) {
    const estado = estadoObjetivo(item);
    if (estado.alcancado) alcancados++;
    if (!estado.concluido) {
      ativos.push(item);
      continue;
    }
    const ano = item.concluido_em?.slice(0, 4) ?? "";
    if (!anos.has(ano)) anos.set(ano, []);
    anos.get(ano)?.push(item);
  }
  const secoes = [{ titulo: "Ativos", itens: ativos }];
  for (const ano of [...anos.keys()].sort().reverse()) {
    const itens = anos.get(ano) ?? [];
    itens.sort((a, b) => (b.concluido_em ?? "").localeCompare(a.concluido_em ?? ""));
    secoes.push({ titulo: `Concluídos em ${ano}`, itens });
  }
  return { secoes, alcancados, total: visiveis.length };
}

export function celebracaoObjetivo(evento: "carregar" | "concluir" | "reabrir", reduzirMovimento = true) {
  const mostrar = evento === "concluir";
  return { mostrar, confete: mostrar && !reduzirMovimento };
}

export function hojeEmSaoPaulo(agora = new Date()) {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(agora);
  return ["year", "month", "day"].map((tipo) => partes.find((p) => p.type === tipo)?.value).join("-");
}
