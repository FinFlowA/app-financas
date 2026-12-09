import { espacoAtual } from "@/lib/espaco-servidor";
import { valorDoEspaco } from "@/lib/espacos";
import CompanyManager from "./company-manager";

export default async function EmpresasPage() {
  const { espaco, empresas, disponivel } = await espacoAtual();
  return (
    <div className="w-full">
      <header className="ff-page-hero mb-6 px-5 py-6 sm:px-7 sm:py-7">
        <div className="relative">
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-primary">Controle empresarial</p>
          <h1 className="mt-2 text-3xl font-extrabold text-foreground">Empresas</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-foreground-muted">
            Cada empresa tem contas, categorias, cartões e objetivos próprios. Troque o espaço no menu lateral: o Início,
            o Histórico, o Fluxo de caixa e os relatórios mostram só o espaço aberto. Transferências entre o Pessoal e uma
            empresa (aporte ou retirada) aparecem nos dois lados, sem virar receita nem despesa.
          </p>
        </div>
      </header>
      <CompanyManager empresas={empresas} atual={valorDoEspaco(espaco)} disponivel={disponivel} />
    </div>
  );
}
