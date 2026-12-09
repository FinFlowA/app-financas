import Link from "next/link";
import { espacoAtual } from "@/lib/espaco-servidor";
import { totaisPorContato, type Contato } from "@/lib/contatos";
import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/pagination";
import { filtroTransacoesDoUsuario } from "@/lib/supabase/transacoes-visiveis";
import ContactManager from "./contact-manager";

export default async function ContatosPage() {
  const { espaco, empresas } = await espacoAtual();
  const empresa = empresas.find((item) => item.id === espaco.empresaId);
  const supabase = await createClient();

  let contatos: Contato[] = [];
  let totais: Record<number, ReturnType<typeof totaisPorContato> extends Map<number, infer T> ? T : never> = {};
  if (empresa) {
    const filtro = await filtroTransacoesDoUsuario(supabase);
    const [contatosResult, transacoesResult, comprasResult] = await Promise.all([
      supabase.from("contatos").select("id, empresa_id, tipo, nome, documento, email, telefone, observacao, arquivado").eq("empresa_id", empresa.id).order("nome"),
      fetchAllRows((from, to) => supabase.from("transacoes").select("id, contato_id, tipo, valor, status").or(filtro).not("contato_id", "is", null).order("id").range(from, to)),
      // Compras no cartão com fornecedor: pagas quando a fatura foi quitada.
      fetchAllRows((from, to) => supabase.from("fatura_itens").select("id, contato_id, valor, pago").not("contato_id", "is", null).order("id").range(from, to)),
    ]);
    if (contatosResult.error || transacoesResult.error || comprasResult.error) throw new Error("Não foi possível carregar clientes e fornecedores agora.");
    contatos = (contatosResult.data ?? []) as Contato[];
    const compras = ((comprasResult.data ?? []) as { contato_id: number; valor: number; pago: boolean }[])
      .map((compra) => ({ contato_id: compra.contato_id, tipo: "despesa", valor: compra.valor, status: compra.pago ? "paga" : "pendente" }));
    totais = Object.fromEntries(totaisPorContato([...((transacoesResult.data ?? []) as { contato_id: number; tipo: string; valor: number; status: string }[]), ...compras]));
  }

  return (
    <div className="w-full">
      <header className="ff-page-hero mb-6 px-5 py-6 sm:px-7 sm:py-7">
        <div className="relative">
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-primary">{empresa ? empresa.nome : "Controle empresarial"}</p>
          <h1 className="mt-2 text-3xl font-extrabold text-foreground">Clientes e fornecedores</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-foreground-muted">
            Cadastre quem compra e quem vende para a empresa. Ao lançar uma receita, escolha o cliente; numa despesa, o fornecedor.
            Aqui você vê quanto cada um já movimentou.
          </p>
        </div>
      </header>
      {empresa
        ? <ContactManager contatos={contatos} totais={totais} />
        : <p className="rounded-xl border border-orange/35 bg-orange/10 px-4 py-3 text-sm leading-6 text-foreground">Clientes e fornecedores são de cada empresa. Abra uma empresa no menu lateral{empresas.length === 0 ? <> ou crie uma em <Link href="/empresas" className="font-bold text-primary underline">Empresas</Link></> : null} para ver o cadastro.</p>}
    </div>
  );
}
