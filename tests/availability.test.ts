// Testes do motor de disponibilidade com relógio controlado.
//
// O processo roda com TZ=UTC (tests/helpers/tz.ts), igual às functions da
// Netlify: qualquer leitura de hora/data no fuso LOCAL do servidor reproduz
// exatamente o bug da auditoria (sábado 14:27 SP = 17:27 UTC).
import "./helpers/tz";

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  daySegments,
  getAvailableSlots,
  isPastDate,
  todayISO,
  type AvailabilityParams,
} from "@/lib/booking/availability";
import type { BusinessHour } from "@/lib/types";

/** Sábado 2026-12-19, expediente 09:00–17:00, sem pausa (cenário da auditoria). */
const SATURDAY = "2026-12-19";
const HOURS: BusinessHour[] = [
  { id: 1, weekday: 0, is_open: false, opening_time: "09:00", closing_time: "19:00" },
  { id: 2, weekday: 1, is_open: true, opening_time: "09:00", closing_time: "19:00" },
  { id: 3, weekday: 2, is_open: true, opening_time: "09:00", closing_time: "19:00" },
  { id: 4, weekday: 3, is_open: true, opening_time: "09:00", closing_time: "19:00" },
  { id: 5, weekday: 4, is_open: true, opening_time: "09:00", closing_time: "19:00" },
  { id: 6, weekday: 5, is_open: true, opening_time: "09:00", closing_time: "19:00" },
  { id: 7, weekday: 6, is_open: true, opening_time: "09:00", closing_time: "17:00" },
];

/** 14:27 de sábado em America/Sao_Paulo (UTC-3) = 17:27 em UTC. */
const SAT_1427_SP = new Date("2026-12-19T17:27:00Z");

function base(
  date: string,
  duration: number,
  now: Date,
  extra: Partial<AvailabilityParams> = {}
): AvailabilityParams {
  return {
    date,
    duration,
    hours: HOURS,
    breaks: [],
    blocks: [],
    appointments: [],
    interval: 15,
    buffer: 5,
    minNotice: 60,
    maxDays: 60,
    now,
    ...extra,
  };
}

/* ------------------------------------------------------------------ */
/* Problema 1 — dia atual totalmente indisponível                      */
/* ------------------------------------------------------------------ */

test("sábado 14:27 SP, serviço de 30 min: slots das 15:30 às 16:30 (grade de 15)", () => {
  const slots = getAvailableSlots(base(SATURDAY, 30, SAT_1427_SP));
  assert.deepEqual(slots, [
    "15:30", "15:45", "16:00", "16:15", "16:30",
  ]);
});

test("sábado 14:27 SP, serviço de 60 min: 15:30, 15:45 e 16:00", () => {
  const slots = getAvailableSlots(base(SATURDAY, 60, SAT_1427_SP));
  assert.deepEqual(slots, ["15:30", "15:45", "16:00"]);
});

test("a antecedência mínima é por horário, não bloqueia o dia inteiro", () => {
  // Às 12:00 SP a partir das 13:00 já está liberado (12:00 + 60 min).
  const noon = new Date("2026-12-19T15:00:00Z"); // 12:00 SP
  const slots = getAvailableSlots(base(SATURDAY, 30, noon));
  assert.ok(slots.includes("13:00"), `esperava 13:00 em ${slots.join(",")}`);
  assert.ok(!slots.includes("12:45"), "12:45 está dentro da antecedência");
  assert.ok(!slots.includes("09:00"), "horário passado não pode aparecer");
});

test("a virada do dia respeita America/Sao_Paulo: UTC virou, SP ainda não", () => {
  // 2026-12-20 01:00 UTC = 2026-12-19 22:00 em São Paulo.
  const now = new Date("2026-12-20T01:00:00Z");
  assert.equal(todayISO(now), "2026-12-19");
  assert.equal(isPastDate("2026-12-19", now), false);
  assert.equal(isPastDate("2026-12-18", now), true);
  // E o dia ainda não passou na regra de antecedência.
  const slots = getAvailableSlots(base("2026-12-19", 30, now));
  assert.deepEqual(slots, [], "22:00 SP já passou do expediente");
});

test("manhã cedo em SP: hoje é o dia de SP, não o de ontem em UTC", () => {
  // 2026-12-21 03:30 UTC = 2026-12-21 00:30 em São Paulo (segunda-feira).
  const now = new Date("2026-12-21T03:30:00Z");
  assert.equal(todayISO(now), "2026-12-21");
  // 00:30 SP: o dia inteiro ainda está adiante (antecedência 60 min).
  const slots = getAvailableSlots(base("2026-12-21", 30, now));
  assert.ok(slots.length > 0, "o dia deve estar disponível");
  assert.ok(slots.includes("09:00"), "primeiro horário do expediente liberado");
  assert.ok(!slots.includes("08:45"), "antes da abertura não aparece");
});

/* ------------------------------------------------------------------ */
/* Regressão — regras que continuam valendo                            */
/* ------------------------------------------------------------------ */

test("domingo continua fechado", () => {
  const sunday = new Date("2026-12-20T13:00:00Z"); // 10:00 SP
  assert.deepEqual(getAvailableSlots(base("2026-12-20", 30, sunday)), []);
  assert.deepEqual(daySegments(base("2026-12-20", 30, sunday)), []);
});

test("pausa de almoço continua bloqueando (segunda 12:00–13:30)", () => {
  const monday = new Date("2026-12-21T13:00:00Z"); // 10:00 SP
  const breaks = [
    { id: 1, weekday: 1, start_time: "12:00", end_time: "13:30", description: "Almoço" },
  ];
  const slots = getAvailableSlots(
    base("2026-12-21", 60, monday, { breaks })
  );
  assert.ok(!slots.includes("11:45"), "11:45+60min cai na pausa");
  assert.ok(!slots.includes("12:00"));
  assert.ok(slots.includes("13:30"), "após a pausa volta a liberar");
  assert.ok(!slots.includes("18:45"), "60 min não cabe antes das 19:00");
});

test("horário ocupado com margem (buffer) continua bloqueado", () => {
  const now = new Date("2026-12-19T13:00:00Z"); // 10:00 SP
  const appointments = [
    {
      id: 1, client_id: null, service_id: 1,
      client_name_snapshot: "X", client_phone_snapshot: "(11) 99999-0001",
      service_name_snapshot: "Corte", service_price_snapshot: 45,
      service_duration_snapshot: 40, appointment_date: SATURDAY,
      start_time: "15:00", end_time: "15:40", status: "confirmed" as const,
      notes: "", source: "site", created_at: "", updated_at: "",
    },
  ];
  const slots = getAvailableSlots(base(SATURDAY, 30, now, { appointments }));
  // buffer 5 min: 14:55–15:45 ocupado.
  assert.ok(!slots.includes("14:45"), "14:45–15:15 invade a margem");
  assert.ok(!slots.includes("15:15"), "15:15–15:45 invade a margem");
  assert.ok(slots.includes("15:45"), "15:45 começa após a margem");
  // Cancelados não bloqueiam.
  const cancelled = [{ ...appointments[0], status: "cancelled" as const }];
  const slots2 = getAvailableSlots(base(SATURDAY, 30, now, { appointments: cancelled }));
  assert.ok(slots2.includes("15:00"), "cancelado não ocupa horário");
});

test("fora do expediente e limite de dias futuros continuam bloqueados", () => {
  const now = new Date("2026-12-19T13:00:00Z"); // 10:00 SP
  // Sábado fecha às 17:00 e a antecedência libera a partir das 11:00:
  // um serviço de 8h não cabe em nenhuma janela.
  assert.deepEqual(getAvailableSlots(base(SATURDAY, 480, now)), []);
  // maxDays = 60: 2027-02-18 está além de 2026-12-19 + 60.
  assert.deepEqual(getAvailableSlots(base("2027-02-18", 30, now)), []);
  // Data no passado.
  assert.deepEqual(getAvailableSlots(base("2026-12-18", 30, now)), []);
});
