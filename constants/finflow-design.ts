// Design Tokens v1.0 — ramps teal/green/mint da marca
export const FinFlowColors = {
  onAccent: "#FFFFFF",
  accentShade: "rgba(0,0,0,0.18)",
  primary: "#34A164",
  primaryDark: "#2A8552",
  primarySoft: "#ECF8F0",
  mint: "#6FCB84",
  blue: "#4D76E8",
  orange: "#F28A55",
  red: "#C0392E",
  purple: "#805AD5",
} as const;

const light = {
  primary: "#006747",
  success: "#006348",
  danger: "#A52332",
  warning: "#814000",
  info: "#175781",
} as const;

export const finFlowTheme = (isDark: boolean) => ({
  background: isDark ? "#0C161A" : "#F1F5F6",
  surface: isDark ? "#142226" : "#FFFFFF",
  surfaceElevated: isDark ? "#1F3237" : "#FAFCFC",
  surfaceMuted: isDark ? "#1A2A2F" : "#F3F6F7",
  text: isDark ? "#F2F6F6" : "#142D32",
  textMuted: isDark ? "#A2B2B5" : "#364B52",
  border: isDark ? "#2A3639" : "#BCCCD0",
  fieldBorder: isDark ? "#738B90" : "#708187",
  focusRing: !isDark,
  focus: isDark ? FinFlowColors.primary : "#005C43",
  success: isDark ? "#48C4B3" : light.success,
  danger: isDark ? "#FF947B" : light.danger,
  warning: isDark ? "#F4A261" : light.warning,
  info: isDark ? "#78BCE6" : light.info,
  accent: isDark ? "#B69AFF" : "#623A9F",
  // Preserva as diferentes intensidades de ícones, botões e texto no escuro.
  error: isDark ? "#FF8780" : light.danger,
  pending: isDark ? "#F59E0B" : light.warning,
  overdue: isDark ? "#E9A15B" : light.warning,
  destructive: isDark ? "#FF8080" : light.danger,
  notice: isDark ? FinFlowColors.orange : light.warning,
  link: isDark ? "#8FAEFF" : light.info,
  // Fundos para rótulos brancos, separados das cores de texto e ícones.
  action: isDark ? "#288351" : light.primary,
  successFill: isDark ? "#1E8275" : light.success,
  dangerFill: isDark ? "#C14E4F" : light.danger,
  warningFill: isDark ? "#A46626" : light.warning,
  infoFill: isDark ? "#497996" : light.info,
  accentFill: isDark ? "#8360CA" : "#623A9F",
  neutralFill: isDark ? "#69767A" : "#364B52",
  onLight: light.primary,
  confirm: isDark ? "#348257" : "#005C43",
  primary: isDark ? "#52B87A" : light.primary,
  primaryDark: isDark ? "#79CD98" : "#005438",
  primarySoft: isDark ? "#19432E" : "#DCF3E7",
  header: isDark ? "#0A2B32" : "#074A44",
  overlay: "rgba(2, 12, 15, 0.78)",
});

// Mantém o matiz escolhido e limita a luminosidade apenas na apresentação.
// Um card com luminância <= 0,13 dá ao branco contraste de pelo menos 5,83.
export function visualAccent(color: string, isDark: boolean, usage: "foreground" | "fill" | "button" = "foreground") {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  const channels = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (isDark && usage === "foreground") {
    // Mistura com branco em luz linear para destacar tons escuros sobre os cards.
    if (luminance >= 0.34) return color;
    const mix = (0.34 - luminance) / (1 - luminance);
    return toHex([r, g, b].map((c) => c + (1 - c) * mix));
  }
  // O botão precisa se distinguir também da superfície ao redor.
  const limit = usage === "button" ? 0.18 : 0.13;
  if (luminance <= limit) return color;
  const scale = limit / luminance;
  return toHex([r, g, b].map((c) => c * scale));
}

function toHex(channels: number[]) {
  return "#" + channels.map((c) => {
    const srgb = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.floor(srgb * 255).toString(16).padStart(2, "0");
  }).join("");
}

export const FinFlowRadius = {
  small: 10,
  medium: 16,
  large: 22,
  pill: 999,
} as const;

export const FinFlowShadow = {
  shadowColor: "#021B12",
  shadowOffset: { width: 0, height: 6 },
  shadowOpacity: 0.12,
  shadowRadius: 14,
  elevation: 5,
} as const;

/**
 * Medidas compartilhadas do topo verde das abas principais.
 * Manter estes valores centralizados evita que cada tela volte a adotar
 * uma altura ou curvatura diferente.
 */
export const FinFlowTabHeader = {
  expandedHeight: 120,
  compactHeight: 72,
  expandedRadius: 24,
  compactRadius: 17,
} as const;

export const FLOATING_BAR_HEIGHT = 58;
export const FLOATING_BAR_GAP = 14;

export const tabContentPadding = (bottomInset: number) =>
  FLOATING_BAR_HEIGHT + FLOATING_BAR_GAP + Math.max(bottomInset, 14) + 24;
