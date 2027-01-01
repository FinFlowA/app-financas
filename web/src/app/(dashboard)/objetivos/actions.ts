"use server";


import { compartilharNoEspacoAtual, levarParaEspacoAtual } from "@/lib/espaco-servidor";
import { revalidatePath } from "next/cache";
import {
  executeManualFinancialAction,
  executeOptimisticUpdate,
  formInteger,
  formString,
  setFinancialResourceSharing,
  type ActionResponse,
} from "@/lib/finance-action";
import { hojeEmSaoPaulo } from "@/lib/date";
import { moneyIsPositive, parseMoney } from "@/lib/money";
import { mensagemErroConclusao } from "@/lib/objetivos-conclusao";
import { createClient } from "@/lib/supabase/server";
import { CORES_OBJETIVO, ICONES_OBJETIVO } from "./goal-options";

// Os emojis antigos continuam aceitos para preservar objetivos já cadastrados.
const ICONES_OBJETIVO_LEGADOS = ["🎯", "✈️", "🏠", "🚗", "🎓", "💻", "🏖️", "💍"] as const;

export type ResultadoObjetivo = ActionResponse;

function revalidarObjetivos() {
  revalidatePath("/objetivos");
  revalidatePath("/");
  revalidatePath("/transacoes");
  revalidatePath("/relatorios");
}

function resourceIdFromResult(data: unknown): number | null {
  if (!data || typeof data !== "object") return null;
  const result = (data as Record<string, unknown>).result;
  if (!result || typeof result !== "object") return null;
  const id = Number((result as Record<string, unknown>).id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function validarCor(cor: string): string {
  return CORES_OBJETIVO.includes(cor as (typeof CORES_OBJETIVO)[number]) ? cor : CORES_OBJETIVO[0];
}

function validarIcone(icone: string): string {
  return ICONES_OBJETIVO.includes(icone as (typeof ICONES_OBJETIVO)[number])
    || ICONES_OBJETIVO_LEGADOS.includes(icone as (typeof ICONES_OBJETIVO_LEGADOS)[number])
    ? icone
    : ICONES_OBJETIVO[0];
}

function validarDataISO(value: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/.test(value)) return false;
  const [ano, mes, dia] = value.split("-").map(Number);
  const data = new Date(Date.UTC(ano, mes - 1, dia, 12));
  return data.toISOString().slice(0, 10) === value;
}

export async function criarObjetivo(formData: FormData): Promise<ResultadoObjetivo> {
  const nome = formString(formData, "nome");
  const meta = parseMoney(formData.get("meta_valor"));
  const saldoInicialInformado = formString(formData, "saldo_inicial");
  const saldoInicial = saldoInicialInformado ? parseMoney(saldoInicialInformado) : 0;
  const dataPrazo = formString(formData, "data_prazo");
  const requestId = formString(formData, "request_id");
  const compartilhado = formString(formData, "compartilhado") === "true";

  if (!nome) return { erro: "Dê um nome para o objetivo." };
  if (!moneyIsPositive(meta)) return { erro: "Informe uma meta válida." };
  if (!Number.isFinite(saldoInicial) || saldoInicial < 0) return { erro: "Informe um saldo inicial válido." };
  if (saldoInicial > meta) return { erro: "O saldo inicial não pode ser maior que a meta." };
  if (dataPrazo && !validarDataISO(dataPrazo)) return { erro: "Informe uma data-meta válida." };

  const payload: Record<string, unknown> = {
    name: nome,
    target_amount: meta,
    initial_balance: saldoInicial,
    color: validarCor(formString(formData, "cor")),
    icon: validarIcone(formString(formData, "icone")),
  };
  if (dataPrazo) payload.target_date = dataPrazo;

  if (compartilhado) {
    const bloqueio = await compartilharNoEspacoAtual();
    if (bloqueio) return { erro: bloqueio };
  }
  const resultado = await executeManualFinancialAction("create_goal", payload, requestId);
  if (!resultado.erro) {
    const espacoErro = await levarParaEspacoAtual("objetivo", resultado.data);
    if (espacoErro) {
      revalidarObjetivos();
      return { erro: `Objetivo criado. ${espacoErro}` };
    }
  }
  if (!resultado.erro && compartilhado) {
    const goalId = resourceIdFromResult(resultado.data);
    if (!goalId) {
      revalidarObjetivos();
      return { erro: "O objetivo foi criado como privado, mas não foi possível identificá-lo para o compartilhamento." };
    }
    const sharing = await setFinancialResourceSharing("goal", goalId, true, 1);
    if (sharing.erro) {
      revalidarObjetivos();
      return { erro: `O objetivo foi criado como privado. ${sharing.erro}` };
    }
  }
  if (!resultado.erro) revalidarObjetivos();
  return resultado;
}

export async function editarObjetivo(formData: FormData): Promise<ResultadoObjetivo> {
  const goalId = formInteger(formData, "goal_id");
  const expectedVersion = formInteger(formData, "expected_version");
  const nome = formString(formData, "nome");
  const meta = parseMoney(formData.get("meta_valor"));
  const saldoAtual = parseMoney(formData.get("saldo_atual"));
  const dataPrazo = formString(formData, "data_prazo");
  const requestId = formString(formData, "request_id");

  if (!Number.isInteger(goalId) || goalId <= 0 || !Number.isInteger(expectedVersion) || expectedVersion <= 0) {
    return { erro: "Objetivo inválido. Atualize a página e tente novamente." };
  }
  if (!nome) return { erro: "Dê um nome para o objetivo." };
  if (!moneyIsPositive(meta)) return { erro: "Informe uma meta válida." };
  if (dataPrazo && !validarDataISO(dataPrazo)) return { erro: "Informe uma data-meta válida." };
  if (Number.isFinite(saldoAtual) && meta < saldoAtual) {
    return { erro: "A meta não pode ser menor que o valor já guardado." };
  }

  const resultado = await executeOptimisticUpdate("update_goal", {
    goal_id: goalId,
    expected_version: expectedVersion,
    changes: {
      name: nome,
      target_amount: meta,
      color: validarCor(formString(formData, "cor")),
      icon: validarIcone(formString(formData, "icone")),
      target_date: dataPrazo || null,
    },
  }, requestId);
  if (!resultado.erro) revalidarObjetivos();
  return resultado;
}

export async function alterarEstadoObjetivo(formData: FormData): Promise<ResultadoObjetivo> {
  const goalId = formInteger(formData, "goal_id");
  const operacao = formString(formData, "operacao");
  const requestId = formString(formData, "request_id");
  if (!Number.isInteger(goalId) || goalId <= 0) return { erro: "Objetivo inválido." };
  if (!["archive_goal", "delete_goal", "reactivate_goal"].includes(operacao)) {
    return { erro: "Operação inválida." };
  }
  if (operacao === "delete_goal") {
    const supabase = await createClient();
    const { data: objetivo, error: leituraErro } = await supabase
      .from("caixinhas")
      .select("saldo_atual")
      .eq("id", goalId)
      .single();
    if (leituraErro || !objetivo) return { erro: "Objetivo não encontrado." };
    if (Math.abs(Number(objetivo.saldo_atual ?? 0)) > 0.005) {
      return { erro: "Resgate o saldo do objetivo antes de excluí-lo." };
    }
    const { error: exclusaoErro } = await supabase.from("caixinhas").delete().eq("id", goalId);
    if (exclusaoErro) return { erro: "Não foi possível excluir o objetivo." };
    revalidarObjetivos();
    return { erro: null };
  }
  const resultado = await executeManualFinancialAction(
    operacao as "archive_goal" | "delete_goal" | "reactivate_goal",
    { goal_id: goalId },
    requestId,
  );
  if (!resultado.erro) revalidarObjetivos();
  return resultado;
}

export async function alterarCompartilhamentoObjetivo(formData: FormData): Promise<ResultadoObjetivo> {
  const goalId = formInteger(formData, "goal_id");
  const expectedVersion = formInteger(formData, "expected_version");
  const sharedValue = formString(formData, "shared");
  const requestId = formString(formData, "request_id");
  if (!Number.isSafeInteger(goalId) || goalId <= 0
    || !Number.isSafeInteger(expectedVersion) || expectedVersion <= 0
    || !["true", "false"].includes(sharedValue)) {
    return { erro: "Não foi possível validar o objetivo. Atualize a página e tente novamente." };
  }

  const resultado = await setFinancialResourceSharing(
    "goal",
    goalId,
    sharedValue === "true",
    expectedVersion,
    requestId,
  );
  if (!resultado.erro) revalidarObjetivos();
  return resultado;
}

export async function registrarRendimentoObjetivo(formData: FormData): Promise<ResultadoObjetivo> {
  const goalId = formInteger(formData, "goal_id");
  const saldoReal = parseMoney(formData.get("saldo_real"));
  const date = formString(formData, "date") || hojeEmSaoPaulo();

  if (!Number.isInteger(goalId) || goalId <= 0) return { erro: "Objetivo inválido." };
  if (!Number.isFinite(saldoReal) || saldoReal < 0) return { erro: "Informe um saldo válido." };
  if (!validarDataISO(date)) return { erro: "Informe uma data válida." };
  if (date > hojeEmSaoPaulo()) return { erro: "A data do saldo não pode ser futura." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("registrar_rendimento_objetivo", {
    p_goal_id: goalId,
    p_saldo_real: saldoReal,
    p_data: date,
  });
  if (error) {
    const mensagem = error.message ?? "";
    if (mensagem.includes("FINFLOW_YIELD_BELOW_BALANCE")) {
      return { erro: "O saldo real não pode ser menor que o valor guardado. Para tirar dinheiro, use Resgatar." };
    }
    if (mensagem.includes("FINFLOW_YIELD_NO_CHANGE")) return { erro: "O saldo informado é igual ao já guardado." };
    if (mensagem.includes("FUTURE_DATE")) return { erro: "A data do saldo não pode ser futura." };
    if (mensagem.includes("GOAL_NOT_FOUND")) return { erro: "Objetivo não encontrado." };
    return { erro: "Não foi possível atualizar o saldo agora." };
  }
  revalidarObjetivos();
  return { erro: null };
}

export async function registrarRendimentoObjetivos(formData: FormData): Promise<ResultadoObjetivo> {
  const goalIds = [...new Set(formData.getAll("goal_ids").map((item) => Number(item)))];
  const saldoReal = parseMoney(formData.get("saldo_real"));
  const date = formString(formData, "date") || hojeEmSaoPaulo();

  if (goalIds.length === 0) return { erro: "Escolha pelo menos um objetivo." };
  if (goalIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) return { erro: "Objetivo inválido." };
  if (!Number.isFinite(saldoReal) || saldoReal < 0) return { erro: "Informe um saldo válido." };
  if (!validarDataISO(date)) return { erro: "Informe uma data válida." };
  if (date > hojeEmSaoPaulo()) return { erro: "A data do saldo não pode ser futura." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("registrar_rendimento_objetivos", {
    p_goal_ids: goalIds,
    p_saldo_real: saldoReal,
    p_data: date,
  });
  if (error) {
    const mensagem = error.message ?? "";
    if (mensagem.includes("FINFLOW_YIELD_BELOW_BALANCE")) {
      return { erro: "O saldo real não pode ser menor que a soma dos objetivos escolhidos. Para tirar dinheiro, use Resgatar." };
    }
    if (mensagem.includes("FINFLOW_YIELD_NO_CHANGE")) return { erro: "O saldo informado é igual à soma já guardada." };
    if (mensagem.includes("NOTHING_TO_SPLIT")) return { erro: "Os objetivos escolhidos estão sem saldo para dividir o rendimento." };
    if (mensagem.includes("FUTURE_DATE")) return { erro: "A data do saldo não pode ser futura." };
    if (mensagem.includes("GOAL_NOT_FOUND")) return { erro: "Algum objetivo não foi encontrado. Atualize a página." };
    return { erro: "Não foi possível atualizar o saldo agora." };
  }
  revalidarObjetivos();
  return { erro: null };
}

export async function movimentarObjetivo(formData: FormData): Promise<ResultadoObjetivo> {
  const goalId = formInteger(formData, "goal_id");
  const accountId = formInteger(formData, "account_id");
  const operation = formString(formData, "operation");
  const description = formString(formData, "description");
  const value = parseMoney(formData.get("value"));
  const frequency = formString(formData, "frequency") || "unica";
  const date = formString(formData, "date") || hojeEmSaoPaulo();
  const requestId = formString(formData, "request_id");

  if (!Number.isInteger(goalId) || goalId <= 0) return { erro: "Objetivo inválido." };
  if (!Number.isInteger(accountId) || accountId <= 0) return { erro: "Selecione uma conta." };
  if (operation !== "guardar" && operation !== "resgatar") return { erro: "Operação inválida." };
  if (!moneyIsPositive(value)) return { erro: "Informe um valor válido." };
  if (!["unica", "semanal", "mensal", "anual"].includes(frequency)) return { erro: "Frequência inválida." };
  if (!validarDataISO(date)) return { erro: "Informe uma data válida." };
  if (frequency === "unica" && date > hojeEmSaoPaulo()) {
    return { erro: "Um movimento realizado não pode ter data futura. Use uma recorrência para agendar." };
  }
  const payload: Record<string, unknown> = {
    operation,
    goal_id: goalId,
    account_id: accountId,
    value,
    description: description || (operation === "guardar" ? "Aporte" : "Resgate"),
    frequency,
  };
  if (frequency === "unica") payload.realization_date = date;
  else {
    payload.scheduled_date = date;
    payload.recurrence_count = frequency === "semanal" ? 260 : frequency === "mensal" ? 60 : 5;
  }

  const resultado = await executeManualFinancialAction("move_goal", payload, requestId);
  if (!resultado.erro) revalidarObjetivos();
  return resultado;
}

export async function concluirObjetivo(formData: FormData): Promise<ResultadoObjetivo> {
  const goalId = formInteger(formData, "goal_id");
  const date = formString(formData, "date") || hojeEmSaoPaulo();

  if (!Number.isSafeInteger(goalId) || goalId <= 0) return { erro: "Objetivo inválido." };
  if (!validarDataISO(date)) return { erro: "Informe uma data válida." };
  if (date > hojeEmSaoPaulo()) return { erro: "A data da conclusão não pode ser futura." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("concluir_objetivo", { p_goal_id: goalId, p_data: date });
  if (error) return { erro: mensagemErroConclusao(error.message ?? "", "concluir") };

  revalidarObjetivos();
  return { erro: null, data };
}

export async function reabrirObjetivo(formData: FormData): Promise<ResultadoObjetivo> {
  const goalId = formInteger(formData, "goal_id");
  if (!Number.isSafeInteger(goalId) || goalId <= 0) return { erro: "Objetivo inválido." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("reabrir_objetivo", { p_goal_id: goalId });
  if (error) return { erro: mensagemErroConclusao(error.message ?? "", "reabrir") };
  revalidarObjetivos();
  return { erro: null };
}
