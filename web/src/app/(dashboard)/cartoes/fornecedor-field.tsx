"use client";

import Link from "next/link";
import { useState } from "react";
import FinFlowSelect from "@/components/ui/finflow-select";
import { contatosParaLancamento, type Contato } from "@/lib/contatos";
import styles from "./cartoes.module.css";

export type FornecedorOpcao = Pick<Contato, "id" | "nome" | "tipo" | "arquivado">;

/** Fornecedor opcional da compra no cartão; só aparece com uma empresa aberta. */
export default function FornecedorField({ fornecedores, atual = null, className }: {
  fornecedores: FornecedorOpcao[] | null;
  atual?: number | null;
  className?: string;
}) {
  const [valor, setValor] = useState(atual ? String(atual) : "");
  if (!fornecedores) return null;
  const opcoes = contatosParaLancamento(fornecedores, "despesa", atual);
  const selecionado = opcoes.some((contato) => String(contato.id) === valor) ? valor : "";
  return (
    <label className={className}>
      <span className={styles.fieldLabel}>Fornecedor (opcional)</span>
      {opcoes.length > 0
        ? <FinFlowSelect searchable value={selecionado} onChange={setValor} options={[{ value: "", label: "Sem fornecedor" }, ...opcoes.map((contato) => ({ value: String(contato.id), label: contato.nome }))]} />
        : <p className={styles.helperText}>Nenhum fornecedor cadastrado. <Link href="/contatos" className="font-bold text-primary underline">Cadastrar</Link></p>}
      <input type="hidden" name="contact_id" value={selecionado || "0"} />
    </label>
  );
}
