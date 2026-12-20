// Motor de disponibilidade: calcula os horários reais considerando expediente,
// pausas, bloqueios, agendamentos existentes, intervalo entre atendimentos,
// antecedência mínima e limite de dias futuros.
import type {
  Appointment,
  BlockedSlot,
  BusinessBreak,
  BusinessHour,
} from "@/lib/types";

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function toHHMM(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function addMinutes(hhmm: string, minutes: number): string {
  return toHHMM(toMinutes(hhmm) + minutes);
}

export type Segment = { start: number; end: number };

export type AvailabilityParams = {
  date: string; // YYYY-MM-DD
  duration: number; // minutos do serviço
  hours: BusinessHour[];
  breaks: BusinessBreak[];
  blocks: BlockedSlot[];
  /** Apenas os agendamentos que ocupam horário (pendentes/confirmados). */
  appointments?: Appointment[];
  interval: number; // passo da grade de horários (min)
  buffer: number; // intervalo entre atendimentos (min)
  minNotice: number; // antecedência mínima (min)
  maxDays: number; // limite de dias futuros
  now?: Date;
};

/* ------------------------------------------------------------------ */
/* Fuso horário do negócio                                             */
/*                                                                     */
/* O relógio do servidor (UTC nas functions da Netlify) NÃO pode       */
/* decidir "hoje": a antecedência mínima, a virada do dia e o limite    */
/* de dias futuros seguem America/Sao_Paulo. Todas as telas (site       */
/* público, dashboard e formulário manual) leem daqui para nunca       */
/* divergirem.                                                          */
/* ------------------------------------------------------------------ */

export const BUSINESS_TZ = "America/Sao_Paulo";

const zonedFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Data (YYYY-MM-DD) e minutos desde 00:00 de `now` em America/Sao_Paulo. */
export function zonedNow(now: Date = new Date()): {
  date: string;
  minutes: number;
} {
  const parts = zonedFormatter.formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "00";
  // `hour12: false` pode devolver "24" para a meia-noite em alguns ambientes.
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: hour * 60 + minute,
  };
}

/** Data local do negócio (America/Sao_Paulo) para o instante informado. */
export function todayISO(now: Date = new Date()): string {
  return zonedNow(now).date;
}

/** Minutos desde 00:00 no fuso do negócio — base da antecedência mínima. */
export function nowMinutes(now: Date = new Date()): number {
  return zonedNow(now).minutes;
}

/** Dia da semana (0=domingo) de uma data YYYY-MM-DD, independente do fuso. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Soma/subtrai dias em aritmética de calendário pura (sem fuso). */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(
    t.getUTCDate()
  )}`;
}

export function hoursForDate(date: string, hours: BusinessHour[]): BusinessHour | null {
  const weekday = weekdayOf(date);
  return hours.find((h) => h.weekday === weekday) ?? null;
}

/** Janela em que um bloqueio cobre a data (null se não cobre). */
function blockWindowOn(
  blk: BlockedSlot,
  date: string
): Segment | null {
  const [bsDate, bsTime] = blk.start_datetime.split("T");
  const [beDate, beTime] = blk.end_datetime.split("T");
  if (blk.repeat_yearly) {
    // Recorrência anual (feriado fixo): casa apenas mês e dia.
    if (bsDate.slice(5) !== date.slice(5)) return null;
    return {
      start: toMinutes(bsTime || "00:00"),
      end: beDate === bsDate ? toMinutes(beTime || "23:59") : 1440,
    };
  }
  if (bsDate > date) return null;
  if (beDate < date) return null;
  return {
    start: bsDate < date ? 0 : toMinutes(bsTime || "00:00"),
    end: beDate > date ? 1440 : toMinutes(beTime || "00:00"),
  };
}

/** Janelas abertas do dia, já descontando pausas e bloqueios. */
export function daySegments(params: Pick<AvailabilityParams, "date" | "hours" | "breaks" | "blocks">): Segment[] {
  const { date, hours, breaks, blocks } = params;
  const hour = hoursForDate(date, hours);
  if (!hour || !hour.is_open) return [];

  const dayStart = toMinutes(hour.opening_time);
  const dayEnd = toMinutes(hour.closing_time);
  if (dayEnd <= dayStart) return [];

  let segments: Segment[] = [{ start: dayStart, end: dayEnd }];

  // Pausas do dia da semana
  const weekday = weekdayOf(date);
  breaks
    .filter((b) => b.weekday === weekday)
    .forEach((b) => {
      segments = subtract(segments, {
        start: toMinutes(b.start_time),
        end: toMinutes(b.end_time),
      });
    });

  // Bloqueios manuais/férias (podem cruzar a meia-noite ou ser anuais)
  blocks.forEach((blk) => {
    const window = blockWindowOn(blk, date);
    if (window) segments = subtract(segments, window);
  });

  return segments.filter((s) => s.end > s.start);
}

/**
 * Motivo do bloqueio que cobre o expediente inteiro da data, ou null quando
 * o dia não está bloqueado (fechado normal, pausa parcial etc.).
 */
export function dayBlockReason(
  params: Pick<AvailabilityParams, "date" | "hours" | "breaks" | "blocks">
): string | null {
  const hour = hoursForDate(params.date, params.hours);
  if (!hour || !hour.is_open) return null;
  if (daySegments(params).length > 0) return null;

  const dayStart = toMinutes(hour.opening_time);
  const dayEnd = toMinutes(hour.closing_time);
  const covering = params.blocks.find((blk) => {
    const w = blockWindowOn(blk, params.date);
    return w && w.start <= dayStart && w.end >= dayEnd;
  });
  return covering ? covering.reason.trim() || "Bloqueio" : "Bloqueio";
}

/**
 * Motivo do bloqueio que atinge um horário específico da data, ou null.
 * Usado pelo painel para sinalizar conflitos com agendamentos já existentes.
 */
export function blockReasonFor(
  date: string,
  startTime: string,
  endTime: string,
  blocks: BlockedSlot[]
): string | null {
  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  for (const blk of blocks) {
    const w = blockWindowOn(blk, date);
    if (w && w.start < end && start < w.end) {
      return blk.reason.trim() || "Bloqueio";
    }
  }
  return null;
}

function subtract(segments: Segment[], cut: Segment): Segment[] {
  const out: Segment[] = [];
  segments.forEach((s) => {
    if (cut.end <= s.start || cut.start >= s.end) {
      out.push(s);
      return;
    }
    if (cut.start > s.start) out.push({ start: s.start, end: cut.start });
    if (cut.end < s.end) out.push({ start: cut.end, end: s.end });
  });
  return out;
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export function isPastDate(date: string, now = new Date()): boolean {
  return date < todayISO(now);
}

/** Gera os horários disponíveis para uma data/serviço. */
export function getAvailableSlots(params: AvailabilityParams): string[] {
  const { date, duration, appointments, interval, buffer, minNotice, maxDays, now = new Date() } = params;

  if (isPastDate(date, now)) return [];
  const today = todayISO(now);
  if (maxDays > 0 && date > shiftDate(today, maxDays)) return [];

  const segments = daySegments(params);
  if (!segments.length || duration <= 0) return [];

  // Horário mais cedo permitido (data de hoje + antecedência mínima),
  // sempre no fuso do negócio (America/Sao_Paulo).
  let earliest = 0;
  if (date === today) {
    earliest = nowMinutes(now) + minNotice;
  }

  const busy = (appointments ?? [])
    .filter((a) => a.status === "pending" || a.status === "confirmed")
    .map((a) => ({
      start: toMinutes(a.start_time) - buffer,
      end: toMinutes(a.end_time) + buffer,
    }));

  const step = Math.max(5, interval || 15);
  const slots = new Set<string>();

  segments.forEach((seg) => {
    for (let start = seg.start; start + duration <= seg.end; start += step) {
      if (start < earliest) continue;
      const end = start + duration;
      const conflict = busy.some((b) => overlaps(start, end, b.start, b.end));
      if (!conflict) slots.add(toHHMM(start));
    }
  });

  return Array.from(slots).sort();
}

/** Indica se a data tem algum horário livre (usado no calendário). */
export function dayHasAvailability(params: AvailabilityParams): boolean {
  return getAvailableSlots(params).length > 0;
}

/** Mapa de disponibilidade de um mês inteiro: { 'YYYY-MM-DD': true/false }. */
export function monthAvailability(
  year: number,
  month: number, // 1-12
  base: Omit<AvailabilityParams, "date">,
  loadAppointments?: (date: string) => Appointment[]
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const lastDay = new Date(year, month, 0).getDate();
  for (let d = 1; d <= lastDay; d++) {
    const date = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    out[date] = dayHasAvailability({
      ...base,
      date,
      appointments: loadAppointments ? loadAppointments(date) : base.appointments,
    });
  }
  return out;
}

/** Valida se um horário específico pode ser reservado. */
export function isSlotAvailable(
  params: AvailabilityParams & { start_time: string }
): boolean {
  const slots = getAvailableSlots(params);
  return slots.includes(params.start_time);
}
