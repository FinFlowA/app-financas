"use client";

import { useEffect, useRef } from "react";
import { formatarReais } from "@/lib/format";
import { mostrarConfete, textoCelebracao, type Celebracao } from "@/lib/objetivos-conclusao";

export default function CelebracaoObjetivo({ conquista, fechar }: {
  conquista: Celebracao;
  fechar: () => void;
}) {
  const confetes = useRef<HTMLDivElement>(null);
  const { titulo, detalhe } = textoCelebracao(conquista, formatarReais);

  useEffect(() => {
    const temporizador = window.setTimeout(fechar, 4500);
    return () => window.clearTimeout(temporizador);
  }, [fechar]);

  useEffect(() => {
    const preferencia = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!mostrarConfete(conquista, preferencia.matches) || !confetes.current) return;
    const animacoes = Array.from(confetes.current.children, (parte, indice) => {
      const x = (indice - 7.5) * 18;
      const altura = 32 + (indice * 13) % 42;
      return parte.animate([
        { transform: "translate(0, 0)", opacity: 0 },
        { transform: `translate(${x * 0.7}px, -${altura}px) rotate(140deg)`, opacity: 1, offset: 0.35 },
        { transform: `translate(${x}px, 85px) rotate(400deg)`, opacity: 0 },
      ], { duration: 1050 + (indice % 4) * 120, easing: "ease-out" });
    });
    const parar = () => animacoes.forEach((animacao) => animacao.cancel());
    preferencia.addEventListener("change", parar);
    return () => {
      preferencia.removeEventListener("change", parar);
      parar();
    };
  }, [conquista]);

  return (
    <div className="fixed inset-x-3 top-20 z-[110] mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-primary/50 bg-surface p-4 text-foreground shadow-xl">
      <div ref={confetes} aria-hidden="true" className="pointer-events-none absolute left-1/2 top-0 motion-reduce:hidden">
        {Array.from({ length: 16 }, (_, i) => (
          <span key={i} className={`absolute h-2 w-1 rounded-sm opacity-0 ${i % 3 === 0 ? "bg-orange" : i % 2 ? "bg-mint" : "bg-primary"}`} />
        ))}
      </div>
      <span aria-hidden="true" className="text-2xl">🏆</span>
      <div role="status" className="min-w-0 flex-1 break-words">
        <strong className="text-primary">{titulo}</strong>
        <p data-private-value="true" className="text-sm font-semibold">{detalhe}</p>
      </div>
      <button type="button" onClick={fechar} aria-label="Fechar celebração" className="ff-focus h-10 w-10 rounded-full bg-surface-muted text-lg">×</button>
    </div>
  );
}
