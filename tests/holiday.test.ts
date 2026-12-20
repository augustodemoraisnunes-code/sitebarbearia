// Feriados/bloqueios: recorrência anual, recusa na API e preservação de
// agendamentos já existentes. Usa um banco temporário (BARBEARIA_DB_PATH)
// com o seed padrão — nada toca no banco real.
import "./helpers/tz";

import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Db = typeof import("@/lib/db");
type Queries = typeof import("@/lib/queries");
type Availability = typeof import("@/lib/booking/availability");
type Booking = typeof import("@/lib/booking");

let dbMod: Db;
let q: Queries;
let av: Availability;
let bk: Booking;

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-holiday-"));
  process.env.BARBEARIA_DB_PATH = path.join(dir, "test.db");
  dbMod = await import("@/lib/db");
  q = await import("@/lib/queries");
  av = await import("@/lib/booking/availability");
  bk = await import("@/lib/booking");
  dbMod.getDb(); // abre o banco: schema + seed (expediente e feriados padrão)
});

function params(date: string, nowIso = "2026-12-19T13:00:00Z") {
  return {
    date,
    duration: 30,
    hours: q.listBusinessHours(),
    breaks: q.listBreaks(),
    blocks: q.listBlocks(),
    appointments: [],
    interval: 15,
    buffer: 5,
    minNotice: 60,
    maxDays: 60,
    now: new Date(nowIso),
  };
}

test("25/12 e 01/01 nascem bloqueados com recorrência anual", () => {
  const blocks = q.listBlocks();
  const natal = blocks.find((b) => b.reason === "Natal");
  const anoNovo = blocks.find((b) => b.reason === "Ano Novo");
  assert.ok(natal, "bloqueio do Natal deve existir no primeiro acesso");
  assert.ok(anoNovo, "bloqueio do Ano Novo deve existir no primeiro acesso");
  assert.equal(natal.repeat_yearly, true);
  assert.equal(anoNovo.repeat_yearly, true);
  assert.ok(natal.start_datetime.startsWith("2026-12-25"));
  assert.ok(anoNovo.start_datetime.startsWith("2026-01-01"));
});

test("dia de feriado não oferece horários — no ano do cadastro e no seguinte", () => {
  assert.deepEqual(av.getAvailableSlots(params("2026-12-25")), []);
  assert.deepEqual(av.getAvailableSlots(params("2026-01-01")), []);
  // Recorrência anual: casa mês/dia em qualquer ano.
  assert.deepEqual(av.getAvailableSlots(params("2027-12-25")), []);
  assert.deepEqual(av.getAvailableSlots(params("2027-01-01")), []);
  // Dias comuns seguem normais (véspera e ano novo já cadastrado).
  assert.ok(av.getAvailableSlots(params("2026-12-24")).length > 0);
  assert.ok(av.getAvailableSlots(params("2026-12-28")).length > 0);
  // Motivo claro para as telas.
  assert.equal(av.dayBlockReason(params("2026-12-25")), "Natal");
  assert.equal(av.dayBlockReason(params("2026-12-24")), null);
});

test("API recusa agendamento em dia bloqueado com mensagem clara", async () => {
  await assert.rejects(
    async () =>
      bk.createBooking({
        service_id: 1,
        client_name: "Cliente Teste",
        client_phone: "(11) 99999-0001",
        date: "2026-12-25",
        start_time: "10:00",
      }),
    (err: unknown) => {
      assert.ok(err instanceof bk.BookingError);
      assert.equal(err.status, 409);
      assert.match(err.message, /bloqueado \(Natal\)/);
      return true;
    }
  );

  // Mesma recusa pela rota HTTP (chamada direta).
  const { POST } = await import("@/app/api/appointments/route");
  const res = await POST(
    new Request("http://localhost/api/appointments", {
      method: "POST",
      body: JSON.stringify({
        service_id: 1,
        client_name: "Cliente Teste",
        client_phone: "(11) 99999-0001",
        date: "2026-12-25",
        start_time: "10:00",
      }),
    })
  );
  assert.equal(res.status, 409);
  const body = (await res.json()) as { error: string };
  assert.match(body.error, /bloqueado \(Natal\)/);

  // Nada foi criado.
  assert.equal(q.listAppointments({ from: "2026-12-25", to: "2026-12-25" }).length, 0);
});

test("agendamento já existente em dia de feriado não é apagado; o conflito é sinalizável", () => {
  const client = q.upsertClient("Cliente Existente", "(11) 99999-0002");
  const appt = q.insertAppointment({
    client_id: client.id,
    service_id: 1,
    client_name: "Cliente Existente",
    client_phone: "(11) 99999-0002",
    service_name: "Corte tradicional",
    service_price: 45,
    service_duration: 40,
    date: "2026-12-25",
    start_time: "14:00",
    end_time: "14:40",
    status: "confirmed",
    notes: "",
    source: "site",
  });

  // Criar o bloqueio depois não remove nem move o agendamento.
  const still = q.getAppointment(appt.id);
  assert.ok(still, "agendamento deve continuar existindo");
  assert.equal(still.appointment_date, "2026-12-25");
  assert.equal(still.start_time, "14:00");

  // Painel consegue sinalizar o conflito (mesmo dia/horário do bloqueio).
  const reason = av.blockReasonFor(
    "2026-12-25",
    "14:00",
    "14:40",
    q.listBlocks()
  );
  assert.equal(reason, "Natal");
  // Agendamento fora do feriado não sinaliza conflito.
  assert.equal(av.blockReasonFor("2026-12-24", "14:00", "14:40", q.listBlocks()), null);
});

test("dono pode liberar o feriado pelo painel — e ele não volta sozinho", () => {
  const natal = q.listBlocks().find((b) => b.reason === "Natal");
  assert.ok(natal);

  q.deleteBlock(natal.id);
  assert.ok(
    av.getAvailableSlots(params("2026-12-25")).length > 0,
    "remover o bloqueio devolve os horários"
  );

  // ensureHolidayBlocks (roda em toda abertura/carregamento) NÃO recria:
  // a chave de settings registra que o dono já decidiu.
  dbMod.ensureHolidayBlocks(dbMod.getDb());
  assert.ok(
    !q.listBlocks().some((b) => b.reason === "Natal"),
    "feriado liberado não deve ser recriado automaticamente"
  );
  assert.ok(q.listBlocks().some((b) => b.reason === "Ano Novo"), "os demais permanecem");
});
