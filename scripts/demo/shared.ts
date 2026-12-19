// Base compartilhada do seed demonstrativo (scripts/seed-demo.ts e
// scripts/verify-demo.ts).
//
// Segurança:
//   - o seed SÓ roda com ALLOW_DEMO_SEED=true (trava de ambiente);
//   - aborta se o banco resolver para memória/cloud (só arquivo local);
//   - nunca roda sozinho: nada em deploy, build, migração ou startup.
//
// Marcação e remoção:
//   - agendamentos: coluna `source` = "demo_seed" (schema já existia);
//   - clientes: `notes` começando com "[DEMO]" (nenhuma migração);
//   - limpeza apaga SOMENTE esses registros — dados reais intactos.
import fs from "node:fs";
import path from "node:path";
import { getDb, isCloudPersistence } from "@/lib/db";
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
import { periodDates } from "@/lib/reports";
import type {
  Appointment,
  AppointmentStatus,
  BlockedSlot,
  BusinessBreak,
  BusinessHour,
} from "@/lib/types";

/* ------------------------------------------------------------------ */
/* Constantes                                                          */
/* ------------------------------------------------------------------ */

export const DEMO_SOURCE = "demo_seed";
export const DEMO_APPT_NOTES = "[DEMO] Agendamento gerado para apresentação.";
export const DEMO_CLIENT_NOTES = "[DEMO] Cliente criado para apresentação.";
export const MANIFEST_FILE = "demo-seed.manifest.json";
export const SEED_VERSION = 1;

/** Passado: 60 dias; futuro: 7 dias (inclui hoje, só horários futuros). */
export const PAST_DAYS = 60;
export const FUTURE_DAYS = 7;

/** Espelha as configurações `buffer_minutes`/`slot_interval_minutes`. */
export const BUFFER_MIN = 5;
export const SLOT_STEP = 15;

/** Janelas de pico (minutos desde 00:00): 9h–11h e 14h–19h. */
export const PEAK_WINDOWS: Array<[number, number]> = [
  [9 * 60, 11 * 60],
  [14 * 60, 19 * 60],
];
/** Probabilidade de escolher um horário dentro do pico. */
export const PEAK_BIAS = 0.85;

/** Meta de status do lote passado (78% / 12% / 10%). */
export const PAST_STATUS_SHARE: Record<
  "completed" | "cancelled" | "no_show",
  number
> = { completed: 0.78, cancelled: 0.12, no_show: 0.1 };
/** Meta de status do lote futuro (75% confirmados / 25% pendentes). */
export const FUTURE_CONFIRMED_SHARE = 0.75;

/**
 * Mix de serviços ponderado (serviços mais vendidos primeiro; sobrancelha e
 * acabamento menos frequentes). Chaves casam os nomes cadastrados — serviços
 * desconhecidos caem em DEFAULT_SERVICE_WEIGHT.
 */
export const SERVICE_WEIGHTS: Record<string, number> = {
  "Corte + barba": 38,
  "Degradê / Fade": 27,
  "Corte tradicional": 14,
  Barba: 10,
  "Corte infantil": 6,
  Acabamento: 3,
  Sobrancelha: 2,
};
export const DEFAULT_SERVICE_WEIGHT = 5;

/** 45 nomes fictícios (nenhuma pessoa real conhecida). */
export const DEMO_CLIENT_NAMES: string[] = [
  "Alessandro Braga", "Anderson Prado", "Caio Figueiredo", "Danilo Sampaio",
  "Diego Barreto", "Edson Vilanova", "Fábio Queiroga", "Geraldo Peixoto",
  "Hugo Castilho", "Igor Bandeira", "Jonas Ervilha", "Kaique Fontoura",
  "Leandro Assunção", "Murilo Guimarães", "Nathan Beserra", "Otávio Lins",
  "Paulo Sérgio Doria", "Renan Tourinho", "Sérgio Prata", "Tiago Gondim",
  "Ulisses Siqueira", "Vitor Hugo Mesquita", "Wesley Peçanha", "Yuri Damasceno",
  "Ze Carlos Nogueira", "Alan Rocha", "Bruno Sarmento", "Cássio Vilalva",
  "Douglas Furtado", "Emanuel Cavalcanti", "Fábio Junqueira", "Gilmar Aparício",
  "Heitor Nascimento", "Ítalo Brandão", "Jader Fontes", "Kleverson Sousa",
  "Luan Cordeiro", "Márcio Bittencourt", "Nando Vasques", "Osvaldo Régis",
  "Patrick Menezes", "Quirino Barros", "Rafael Quintanilha", "Sandro Guerreiro",
  "Tadeu Marinho",
];

/** Telefone fictício e sequencial: (11) 99999-0001 .. 0045. */
export function demoPhone(index: number): string {
  return `(11) 99999-${String(index).padStart(4, "0")}`;
}

export const DEMO_PHONE_RE = /^\(11\) 99999-00\d{2}$/;

/* ------------------------------------------------------------------ */
/* Trava de ambiente e banco                                           */
/* ------------------------------------------------------------------ */

/** Aborte antes de TOCAR em qualquer coisa se a trava não estiver aberta. */
export function assertSeedAllowed(): void {
  if (process.env.ALLOW_DEMO_SEED === "true") return;
  console.error(
    [
      "ERRO: geração de dados demonstrativos bloqueada.",
      "Defina a variável de ambiente ALLOW_DEMO_SEED=true para liberar:",
      "  ALLOW_DEMO_SEED=true npm run seed:demo",
      "Nada foi gravado.",
    ].join("\n")
  );
  process.exit(1);
}

/** Só banco local em arquivo: em memória/cloud o seed seria perdido/confuso. */
export function assertLocalFileDb(): void {
  const explicit = process.env.BARBEARIA_DB_PATH;
  const memory = process.env.BARBEARIA_STORAGE === "memory";
  if (memory || (!explicit && isCloudPersistence())) {
    console.error(
      "ERRO: banco em memória/cloud detectado (Netlify Blobs). " +
        "O seed demonstrativo só grava em banco local em arquivo. " +
        "Nada foi gravado."
    );
    process.exit(1);
  }
}

export function manifestPath(): string {
  return path.resolve(process.cwd(), MANIFEST_FILE);
}

/* ------------------------------------------------------------------ */
/* RNG determinístico (reexecução no mesmo dia = mesmo lote)           */
/* ------------------------------------------------------------------ */

export function makeRng(referenceDate: string): () => number {
  let h = 2166136261 >>> 0;
  const key = `demo-seed-v${SEED_VERSION}:${referenceDate}`;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickInt(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

export function weightedIndex(rng: () => number, weights: number[]): number {
  const total = weights.reduce((s, w) => s + w, 0);
  let r = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i];
    if (r <= 0) return i;
  }
  return weights.length - 1;
}

/* ------------------------------------------------------------------ */
/* Janelas de tempo                                                    */
/* ------------------------------------------------------------------ */

export function isPeak(startMin: number): boolean {
  return PEAK_WINDOWS.some(([s, e]) => startMin >= s && startMin < e);
}

export type DemoRange = {
  referenceDate: string;
  pastFrom: string;
  pastTo: string;
  futureFrom: string;
  futureTo: string;
};

export function demoRange(now = new Date()): DemoRange {
  const referenceDate = todayISO(now);
  return {
    referenceDate,
    pastFrom: shiftDate(referenceDate, -PAST_DAYS),
    pastTo: shiftDate(referenceDate, -1),
    futureFrom: referenceDate,
    futureTo: shiftDate(referenceDate, FUTURE_DAYS),
  };
}

/* ------------------------------------------------------------------ */
/* Estatísticas do lote (reutilizadas pelo seed e pela verificação)     */
/* ------------------------------------------------------------------ */

export type BatchCounts = Record<AppointmentStatus, number>;

export type BatchStats = {
  counts: BatchCounts;
  total: number;
  revenueRealized: number;
  revenuePending: number;
  lostCancelled: number;
  lostNoShow: number;
  completedCount: number;
  ticketAvg: number;
  /** Ocupação da JANELA GERADA com a fórmula dos Relatórios (todos os
   * agendamentos não cancelados, inclusive reais). */
  occupancyRate: number;
  occupiedMinutes: number;
  availableMinutes: number;
  /** Volume por janela de 30 dias e crescimento relativo (spec ~10%). */
  previous30: number;
  recent30: number;
  growthPct: number;
};

const zeroCounts = (): BatchCounts => ({
  pending: 0,
  confirmed: 0,
  completed: 0,
  cancelled: 0,
  no_show: 0,
});

/** Totais do lote Marcado (source='demo_seed') + ocupação da janela. */
export function computeBatchStats(range: DemoRange): BatchStats {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM appointments WHERE source = ?
       ORDER BY appointment_date ASC, start_time ASC`
    )
    .all(DEMO_SOURCE) as Array<Record<string, unknown>>;

  const demo = rows.map(mapRow);
  const counts = zeroCounts();
  let revenueRealized = 0;
  let revenuePending = 0;
  let lostCancelled = 0;
  let lostNoShow = 0;
  let completedCount = 0;

  demo.forEach((a) => {
    counts[a.status] += 1;
    switch (a.status) {
      case "completed":
        revenueRealized += a.service_price_snapshot;
        completedCount += 1;
        break;
      case "pending":
      case "confirmed":
        if (a.appointment_date >= range.referenceDate) {
          revenuePending += a.service_price_snapshot;
        }
        break;
      case "cancelled":
        lostCancelled += a.service_price_snapshot;
        break;
      case "no_show":
        lostNoShow += a.service_price_snapshot;
        break;
    }
  });

  // Ocupação: mesma fórmula dos Relatórios sobre a janela gerada.
  const hours = listBusinessHours();
  const breaks = listBreaks();
  const blocks = listBlocks();
  const window: { from: string; to: string } = {
    from: range.pastFrom,
    to: range.futureTo,
  };
  let availableMinutes = 0;
  periodDates(window).forEach((date) => {
    const segments = daySegments({ date, hours, breaks, blocks });
    availableMinutes += segments.reduce((sum, s) => sum + (s.end - s.start), 0);
  });

  const windowRows = listAppointments(window);
  let occupiedMinutes = 0;
  windowRows.forEach((a) => {
    if (a.status === "cancelled") return;
    occupiedMinutes += Math.max(
      0,
      toMinutes(a.end_time) - toMinutes(a.start_time)
    );
  });

  const inWindow = (date: string, from: string, to: string) =>
    date >= from && date <= to;
  const previous30From = range.pastFrom;
  const previous30To = shiftDate(range.referenceDate, -31);
  const recent30From = shiftDate(range.referenceDate, -30);
  const recent30To = shiftDate(range.referenceDate, -1);
  const previous30 = demo.filter((a) =>
    inWindow(a.appointment_date, previous30From, previous30To)
  ).length;
  const recent30 = demo.filter((a) =>
    inWindow(a.appointment_date, recent30From, recent30To)
  ).length;
  const growthPct = previous30
    ? ((recent30 - previous30) / previous30) * 100
    : 0;

  return {
    counts,
    total: demo.length,
    revenueRealized,
    revenuePending,
    lostCancelled,
    lostNoShow,
    completedCount,
    ticketAvg: completedCount ? revenueRealized / completedCount : 0,
    occupancyRate: availableMinutes ? occupiedMinutes / availableMinutes : 0,
    occupiedMinutes,
    availableMinutes,
    previous30,
    recent30,
    growthPct,
  };
}

function mapRow(r: Record<string, unknown>): Appointment {
  return {
    id: Number(r.id),
    client_id: r.client_id == null ? null : Number(r.client_id),
    service_id: r.service_id == null ? null : Number(r.service_id),
    client_name_snapshot: String(r.client_name_snapshot),
    client_phone_snapshot: String(r.client_phone_snapshot),
    service_name_snapshot: String(r.service_name_snapshot),
    service_price_snapshot: Number(r.service_price_snapshot),
    service_duration_snapshot: Number(r.service_duration_snapshot),
    appointment_date: String(r.appointment_date),
    start_time: String(r.start_time),
    end_time: String(r.end_time),
    status: String(r.status) as AppointmentStatus,
    notes: String(r.notes ?? ""),
    source: String(r.source ?? "site"),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

/** Remove SOMENTE o lote demonstrativo. Retorna linhas afetadas. */
export function clearDemoBatch(): { appointments: number; clients: number } {
  const db = getDb();
  const appts = db
    .prepare("DELETE FROM appointments WHERE source = ?")
    .run(DEMO_SOURCE);
  const clients = db
    .prepare("DELETE FROM clients WHERE notes LIKE '[DEMO]%'")
    .run();
  return {
    appointments: Number(appts.changes ?? 0),
    clients: Number(clients.changes ?? 0),
  };
}

/* ------------------------------------------------------------------ */
/* Manifesto (JSON fora do banco)                                      */
/* ------------------------------------------------------------------ */

/** Agendamento REAL (não demo) no momento do seed — prova de integridade. */
export type BaselineAppointment = {
  id: number;
  date: string;
  start: string;
  end: string;
  status: string;
  name: string;
  phone: string;
  service: string;
  price: number;
  source: string;
};

/** Estado real anterior ao seed, para a verificação confirmar intacto. */
export type DemoBaseline = {
  appointments: BaselineAppointment[];
  clientCount: number;
  serviceCount: number;
};

export type DemoManifest = {
  version: number;
  generatedAt: string;
  /** Onde o lote foi gravado: banco local em arquivo ou Netlify Blobs. */
  target: "file" | "blobs";
  range: DemoRange;
  stats: BatchStats;
  /** Dados reais encontrados ANTES do seed (devem seguir intactos). */
  baseline: DemoBaseline;
};

export function writeManifest(m: DemoManifest): void {
  fs.writeFileSync(manifestPath(), `${JSON.stringify(m, null, 2)}\n`, "utf8");
}

export function readManifest(): DemoManifest | null {
  const p = manifestPath();
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8")) as DemoManifest;
}

export function removeManifest(): void {
  const p = manifestPath();
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

/* ------------------------------------------------------------------ */
/* Expediente (para a verificação)                                     */
/* ------------------------------------------------------------------ */

export type ScheduleConfig = {
  hours: BusinessHour[];
  breaks: BusinessBreak[];
  blocks: BlockedSlot[];
};

export function loadSchedule(): ScheduleConfig {
  return {
    hours: listBusinessHours(),
    breaks: listBreaks(),
    blocks: listBlocks(),
  };
}
