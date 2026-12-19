// Relatórios financeiros e operacionais do painel.
//
// Tudo é calculado com dados que JÁ existem no banco — nenhuma migração:
//
//   - `appointments.service_price_snapshot`: preço vigente no momento do
//     agendamento (gravado na criação). Alterar o preço do serviço depois
//     NÃO muda o faturamento de períodos anteriores;
//   - status: pending | confirmed | completed | cancelled | no_show;
//   - business_hours / business_breaks / blocked_slots + `daySegments()`:
//     expediente líquido da mesma forma que a disponibilidade pública.
//
// Remarcação é a edição do MESMO agendamento (`editAppointment`), nunca
// "cancelar + criar" — por isso não infla o valor perdido.
import {
  listAppointments,
  listBlocks,
  listBreaks,
  listBusinessHours,
} from "@/lib/queries";
import {
  daySegments,
  shiftDate,
  todayISO,
  toMinutes,
} from "@/lib/booking/availability";
import { formatPercent, formatShortDate } from "@/lib/format";
import type {
  Appointment,
  AppointmentStatus,
  BlockedSlot,
  BusinessBreak,
  BusinessHour,
} from "@/lib/types";

/* ------------------------------------------------------------------ */
/* Períodos                                                            */
/* ------------------------------------------------------------------ */

export type PeriodPreset = "hoje" | "7d" | "mes" | "mes_passado" | "custom";

export type Period = { from: string; to: string };

export type ResolvedPeriod = {
  preset: PeriodPreset;
  current: Period;
  previous: Period;
  label: string;
  previousLabel: string;
};

export const PERIOD_PRESETS: Array<{ value: PeriodPreset; label: string }> = [
  { value: "hoje", label: "Hoje" },
  { value: "7d", label: "Últimos 7 dias" },
  { value: "mes", label: "Este mês" },
  { value: "mes_passado", label: "Mês passado" },
  { value: "custom", label: "Personalizado" },
];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function monthPeriod(year: number, month: number): Period {
  const mm = String(month).padStart(2, "0");
  const lastDay = new Date(year, month, 0).getDate();
  return {
    from: `${year}-${mm}-01`,
    to: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
}

/** Mesmo número de dias do período atual, terminando na véspera do início. */
function previousCustomPeriod(current: Period): Period {
  const start = new Date(`${current.from}T00:00:00`).getTime();
  const end = new Date(`${current.to}T00:00:00`).getTime();
  const days = Math.max(1, Math.round((end - start) / 86400000) + 1);
  const prevTo = shiftDate(current.from, -1);
  const prevFrom = shiftDate(prevTo, -(days - 1));
  return { from: prevFrom, to: prevTo };
}

/**
 * Resolve o período selecionado e o período anterior equivalente
 * (ontem / 7 dias anteriores / mês passado / mesmo tamanho anterior).
 */
export function resolvePeriod(
  presetRaw: string | undefined | null,
  fromRaw: string | undefined | null,
  toRaw: string | undefined | null,
  now = new Date()
): ResolvedPeriod {
  const today = todayISO(now);
  const valid = (v?: string | null) => (v && DATE_RE.test(v) ? v : null);
  const y = now.getFullYear();
  const m = now.getMonth() + 1;

  const asPrevMonth = (year: number, month: number) =>
    month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };

  const sevenDays = (): Omit<ResolvedPeriod, "preset"> => ({
    current: { from: shiftDate(today, -6), to: today },
    previous: { from: shiftDate(today, -13), to: shiftDate(today, -7) },
    label: "Últimos 7 dias",
    previousLabel: "7 dias anteriores",
  });

  let preset: PeriodPreset =
    presetRaw === "hoje" ||
    presetRaw === "7d" ||
    presetRaw === "mes" ||
    presetRaw === "mes_passado" ||
    presetRaw === "custom"
      ? presetRaw
      : "7d";

  let rest: Omit<ResolvedPeriod, "preset">;

  switch (preset) {
    case "hoje": {
      const yesterday = shiftDate(today, -1);
      rest = {
        current: { from: today, to: today },
        previous: { from: yesterday, to: yesterday },
        label: "Hoje",
        previousLabel: "ontem",
      };
      break;
    }
    case "mes": {
      const pm = asPrevMonth(y, m);
      rest = {
        current: monthPeriod(y, m),
        previous: monthPeriod(pm.y, pm.m),
        label: "Este mês",
        previousLabel: "mês passado",
      };
      break;
    }
    case "mes_passado": {
      const pm = asPrevMonth(y, m);
      const ppm = asPrevMonth(pm.y, pm.m);
      rest = {
        current: monthPeriod(pm.y, pm.m),
        previous: monthPeriod(ppm.y, ppm.m),
        label: "Mês passado",
        previousLabel: "mês anterior",
      };
      break;
    }
    case "custom": {
      const f = valid(fromRaw);
      const t = valid(toRaw);
      if (f && t) {
        const from = f <= t ? f : t;
        const to = f <= t ? t : f;
        const current = { from, to };
        rest = {
          current,
          previous: previousCustomPeriod(current),
          label: `${formatShortDate(from)} a ${formatShortDate(to)}`,
          previousLabel: "período anterior",
        };
      } else {
        // Sem datas válidas: cai para os últimos 7 dias.
        preset = "7d";
        rest = sevenDays();
      }
      break;
    }
    default:
      rest = sevenDays();
      break;
  }

  return { preset, ...rest };
}

/* ------------------------------------------------------------------ */
/* Dados do relatório                                                  */
/* ------------------------------------------------------------------ */

export type DailyPoint = {
  date: string;
  revenue: number; // faturamento realizado (concluídos) no dia
  count: number;
};

export type ServiceRank = {
  name: string;
  count: number;
  revenue: number;
  share: number; // 0..1 do faturamento realizado
};

export type HeatmapData = {
  weekdays: number[]; // ordem seg..dom (1..6, 0)
  hours: number[]; // horas cheias de coluna
  cells: number[][]; // [índice de weekday][índice de hora]
  max: number;
};

export type ClientRank = {
  name: string;
  phone: string;
  visits: number; // atendimentos concluídos
  total: number;
};

export type ReportData = {
  period: Period;
  total: number;
  counts: Record<AppointmentStatus, number>;
  revenueRealized: number;
  revenuePending: number;
  lostCancelled: number;
  lostNoShow: number;
  completedCount: number;
  ticketAvg: number;
  cancelRate: number; // 0..1
  noShowRate: number; // 0..1
  occupiedMinutes: number;
  availableMinutes: number;
  occupancyRate: number; // pode exceder 1 em dados anômalos (mostrado como está)
  daily: DailyPoint[];
  services: ServiceRank[];
  heatmap: HeatmapData;
  topClients: ClientRank[];
  losses: Appointment[]; // cancelados + faltas, mais recentes primeiro
  /** Agendamentos do lote demonstrativo (source='demo_seed') no período. */
  demoCount: number;
};

const zeroCounts = (): Record<AppointmentStatus, number> => ({
  pending: 0,
  confirmed: 0,
  completed: 0,
  cancelled: 0,
  no_show: 0,
});

/** Lista as datas YYYY-MM-DD do período (com teto de segurança). */
export function periodDates(period: Period, cap = 400): string[] {
  const out: string[] = [];
  let d = period.from;
  let guard = 0;
  while (d <= period.to && guard < cap) {
    out.push(d);
    d = shiftDate(d, 1);
    guard += 1;
  }
  return out;
}

const WEEKDAYS_HEAT = [1, 2, 3, 4, 5, 6, 0]; // seg..dom

export function buildReport(period: Period): ReportData {
  const appointments = listAppointments({ from: period.from, to: period.to });
  const today = todayISO();

  const counts = zeroCounts();
  let revenueRealized = 0;
  let revenuePending = 0;
  let lostCancelled = 0;
  let lostNoShow = 0;
  let completedCount = 0;

  appointments.forEach((a) => {
    counts[a.status] = (counts[a.status] ?? 0) + 1;
    const price = a.service_price_snapshot;
    switch (a.status) {
      case "completed":
        revenueRealized += price;
        completedCount += 1;
        break;
      case "pending":
      case "confirmed":
        // Previsto = agendamentos futuros (ou de hoje) ainda não realizados.
        if (a.appointment_date >= today) revenuePending += price;
        break;
      case "cancelled":
        lostCancelled += price;
        break;
      case "no_show":
        lostNoShow += price;
        break;
    }
  });

  const total = appointments.length;
  const cancelRate = total ? counts.cancelled / total : 0;
  const noShowRate = total ? counts.no_show / total : 0;
  const ticketAvg = completedCount ? revenueRealized / completedCount : 0;

  // ---- Ocupação: expediente líquido (pausas e bloqueios descontados) ----
  const hours: BusinessHour[] = listBusinessHours();
  const breaks: BusinessBreak[] = listBreaks();
  const blocks: BlockedSlot[] = listBlocks();

  let availableMinutes = 0;
  periodDates(period).forEach((date) => {
    const segments = daySegments({ date, hours, breaks, blocks });
    availableMinutes += segments.reduce((sum, s) => sum + (s.end - s.start), 0);
  });

  // Ocupado = tudo que NÃO cancelou o horário (pendente, confirmado,
  // concluído e falta — a falha não devolveu o slot aos demais).
  let occupiedMinutes = 0;
  appointments.forEach((a) => {
    if (a.status === "cancelled") return;
    occupiedMinutes += Math.max(
      0,
      toMinutes(a.end_time) - toMinutes(a.start_time)
    );
  });
  const occupancyRate = availableMinutes
    ? occupiedMinutes / availableMinutes
    : 0;

  // ---- Faturamento por dia ----
  const revenueByDay = new Map<string, { revenue: number; count: number }>();
  appointments.forEach((a) => {
    if (a.status !== "completed") return;
    const cur = revenueByDay.get(a.appointment_date) ?? { revenue: 0, count: 0 };
    cur.revenue += a.service_price_snapshot;
    cur.count += 1;
    revenueByDay.set(a.appointment_date, cur);
  });
  const daily: DailyPoint[] = periodDates(period).map((date) => ({
    date,
    revenue: revenueByDay.get(date)?.revenue ?? 0,
    count: revenueByDay.get(date)?.count ?? 0,
  }));

  // ---- Serviços mais vendidos (base: concluídos) ----
  const byService = new Map<string, { count: number; revenue: number }>();
  appointments.forEach((a) => {
    if (a.status !== "completed") return;
    const cur = byService.get(a.service_name_snapshot) ?? {
      count: 0,
      revenue: 0,
    };
    cur.count += 1;
    cur.revenue += a.service_price_snapshot;
    byService.set(a.service_name_snapshot, cur);
  });
  const services: ServiceRank[] = Array.from(byService.entries())
    .map(([name, v]) => ({
      name,
      count: v.count,
      revenue: v.revenue,
      share: revenueRealized ? v.revenue / revenueRealized : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue || b.count - a.count);

  // ---- Mapa de calor: dia da semana × hora (agendamentos não cancelados) ----
  let minHour = 24;
  let maxHour = -1;
  hours
    .filter((h) => h.is_open)
    .forEach((h) => {
      minHour = Math.min(minHour, Math.floor(toMinutes(h.opening_time) / 60));
      maxHour = Math.max(maxHour, Math.ceil(toMinutes(h.closing_time) / 60));
    });
  const counted = appointments.filter((a) => a.status !== "cancelled");
  counted.forEach((a) => {
    const h = Math.floor(toMinutes(a.start_time) / 60);
    minHour = Math.min(minHour, h);
    maxHour = Math.max(maxHour, h + 1);
  });
  if (minHour > maxHour || maxHour - minHour > 24) {
    minHour = 9;
    maxHour = 19;
  }
  const heatHours: number[] = [];
  for (let h = Math.max(0, minHour); h < Math.min(24, maxHour); h++) {
    heatHours.push(h);
  }
  const cells = WEEKDAYS_HEAT.map(() => heatHours.map(() => 0));
  let heatMax = 0;
  counted.forEach((a) => {
    const wdIndex = WEEKDAYS_HEAT.indexOf(
      new Date(`${a.appointment_date}T00:00:00`).getDay()
    );
    const hIndex = heatHours.indexOf(
      Math.floor(toMinutes(a.start_time) / 60)
    );
    if (wdIndex < 0 || hIndex < 0) return;
    cells[wdIndex][hIndex] += 1;
    heatMax = Math.max(heatMax, cells[wdIndex][hIndex]);
  });
  const heatmap: HeatmapData = {
    weekdays: WEEKDAYS_HEAT,
    hours: heatHours,
    cells,
    max: heatMax,
  };

  // ---- Top clientes (base: concluídos) ----
  const byClient = new Map<string, ClientRank>();
  appointments.forEach((a) => {
    if (a.status !== "completed") return;
    const key = a.client_phone_snapshot || a.client_name_snapshot;
    const cur = byClient.get(key) ?? {
      name: a.client_name_snapshot,
      phone: a.client_phone_snapshot,
      visits: 0,
      total: 0,
    };
    cur.visits += 1;
    cur.total += a.service_price_snapshot;
    byClient.set(key, cur);
  });
  const topClients = Array.from(byClient.values()).sort(
    (a, b) => b.total - a.total || b.visits - a.visits
  );

  // ---- Cancelamentos e faltas recentes ----
  const losses = appointments
    .filter((a) => a.status === "cancelled" || a.status === "no_show")
    .sort(
      (a, b) =>
        b.appointment_date.localeCompare(a.appointment_date) ||
        b.start_time.localeCompare(a.start_time)
    );

  // ---- Dados demonstrativos (seed manual de apresentação) ----
  const demoCount = appointments.filter((a) => a.source === "demo_seed").length;

  return {
    period,
    total,
    counts,
    revenueRealized,
    revenuePending,
    lostCancelled,
    lostNoShow,
    completedCount,
    ticketAvg,
    cancelRate,
    noShowRate,
    occupiedMinutes,
    availableMinutes,
    occupancyRate,
    daily,
    services,
    heatmap,
    topClients,
    losses,
    demoCount,
  };
}

/* ------------------------------------------------------------------ */
/* Variação vs. período anterior                                       */
/* ------------------------------------------------------------------ */

export type Variation = {
  /** Ex.: "+12,5%" ou "−3,0 p.p." */
  text: string;
  direction: "up" | "down" | "flat";
  /** A subida é boa para esta métrica? */
  favorable: boolean;
};

/**
 * Variação entre períodos.
 * - `relative`: percentual relativo (dinheiro/contagens); `null` quando o
 *   período anterior é zero (sem base de comparação).
 * - `points`: diferença em pontos percentuais (taxas) — funciona com base 0.
 */
export function variation(
  current: number,
  previous: number,
  kind: "relative" | "points",
  higherIsBetter: boolean
): Variation | null {
  const direction =
    current > previous ? "up" : current < previous ? "down" : "flat";
  const favorable =
    direction === "flat" ? false : higherIsBetter ? direction === "up" : direction === "down";

  if (kind === "relative") {
    if (previous === 0) return null;
    const pct = ((current - previous) / Math.abs(previous)) * 100;
    const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
    return {
      text: `${sign}${formatPercent(Math.abs(pct))}`,
      direction,
      favorable,
    };
  }

  const diff = (current - previous) * 100;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  // Pontos percentuais sem o símbolo "%": "−25,0 p.p.".
  const abs = new Intl.NumberFormat("pt-BR", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(Math.abs(diff));
  return {
    text: `${sign}${abs} p.p.`,
    direction,
    favorable,
  };
}
