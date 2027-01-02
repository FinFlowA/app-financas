import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import { cookies, headers } from "next/headers";
import { CHAVE_TEMA, resolverTema, THEME_INIT_SCRIPT } from "@/lib/tema-preferencia";
import { ThemeInitializer } from "@/components/layout/display-controls";
import WebPlatform from "@/components/platform/web-platform";
import "@fontsource/material-icons";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "FinFlow", template: "%s | FinFlow" },
  description: "Controle financeiro pessoal, compartilhado e assistido por IA.",
  applicationName: "FinFlow 2.0",
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  colorScheme: "dark light",
  themeColor: "#0d1216",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // A CSP usa um nonce novo por resposta. Forçar renderização por requisição
  // garante que o Next aplique esse nonce também aos scripts das páginas que
  // seriam estaticamente otimizadas (login, cadastro e documentos legais).
  await connection();
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const tema = resolverTema(null, (await cookies()).get(CHAVE_TEMA)?.value);
  return (
    <html lang="pt-BR" className={tema === "dark" ? "dark h-full antialiased" : "h-full antialiased"} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full"><ThemeInitializer />{children}<WebPlatform /></body>
    </html>
  );
}
