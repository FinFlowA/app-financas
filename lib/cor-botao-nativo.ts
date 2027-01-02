import type { Platform } from "react-native";
import type { finFlowTheme } from "../constants/finflow-design";

const papeis = {
  neutral: ["textMuted", "neutralFill"],
  success: ["success", "successFill"],
  danger: ["danger", "dangerFill"],
  info: ["info", "infoFill"],
} as const;

// O Button usa color no texto no iOS e no fundo no Android e na web.
export function corBotaoNativo(
  papel: keyof typeof papeis,
  temaDaSuperficie: ReturnType<typeof finFlowTheme>,
  plataforma: typeof Platform.OS,
) {
  const [texto, fundo] = papeis[papel];
  return temaDaSuperficie[plataforma === "ios" ? texto : fundo];
}
