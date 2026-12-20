// Filtro da tela de Agendamentos (painel).
//
// Padrão ao abrir a tela: de HOJE até o fim da janela máxima de agendamento
// (`max_days_ahead`, hoje 60 dias) — assim os próximos agendamentos aparecem
// sem precisar preencher "Até", sem esconder nada dentro do horizonte
// configurado. "Até" vazio em filtros manuais significa sem teto.
//
// Módulo puro (sem banco) para ser testável com relógio controlado.
import { shiftDate, todayISO } from "@/lib/booking/availability";
import { APPOINTMENT_STATUS_LABEL } from "@/lib/types";

export type AppointmentsSearch = {
  from?: string;
  to?: string;
  status?: string;
  q?: string;
};

export type AppointmentsFilter = {
  from: string;
  /** null = sem teto (só "De" informado). */
  to: string | null;
  status: string;
  q: string;
  /** true quando nenhuma busca explícita foi feita (padrão da tela). */
  isDefault: boolean;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function resolveAppointmentsFilter(
  search: AppointmentsSearch,
  opts: { today?: string; maxDays?: number } = {}
): AppointmentsFilter {
  const today = opts.today ?? todayISO();
  const maxDays = opts.maxDays ?? 60;

  const from = search.from && DATE_RE.test(search.from) ? search.from : null;
  const to = search.to && DATE_RE.test(search.to) ? search.to : null;
  const status =
    search.status && search.status in APPOINTMENT_STATUS_LABEL
      ? search.status
      : "";
  const q = (search.q ?? "").trim();

  if (from === null && to === null && !status && !q) {
    // Padrão da tela: hoje → fim da janela máxima de agendamento.
    return {
      from: today,
      to: shiftDate(today, maxDays),
      status: "",
      q: "",
      isDefault: true,
    };
  }

  return {
    from: from ?? today,
    to,
    status,
    q,
    isDefault: false,
  };
}

/** Linha resumindo o filtro aplicado (visível acima da lista). */
export function describeFilter(f: AppointmentsFilter): string {
  const parts = [
    `De ${f.from.split("-").reverse().join("/")}${
      f.to ? ` até ${f.to.split("-").reverse().join("/")}` : " em diante"
    }`,
  ];
  if (f.status) parts.push(`status: ${APPOINTMENT_STATUS_LABEL[f.status as keyof typeof APPOINTMENT_STATUS_LABEL]}`);
  if (f.q) parts.push(`busca: "${f.q}"`);
  return parts.join(" · ");
}

/** Estado vazio distingue "nada cadastrado" de "nada no período filtrado". */
export function emptyStateMessage(
  totalRegistered: number,
  filteredCount: number
): string {
  if (totalRegistered === 0) {
    return "Nenhum agendamento cadastrado ainda.";
  }
  if (filteredCount === 0) {
    return "Nenhum agendamento no período filtrado. Ajuste as datas ou limpe os filtros.";
  }
  return "Nenhum agendamento encontrado para os filtros selecionados.";
}
