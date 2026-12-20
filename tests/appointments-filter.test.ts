// Filtro padrão da tela de Agendamentos: ao abrir sem parâmetros, os
// PRÓXIMOS agendamentos (hoje em diante) devem aparecer sem preencher "Até".
import "./helpers/tz";

import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  describeFilter,
  emptyStateMessage,
  resolveAppointmentsFilter,
} from "@/lib/appointments-view";

type Queries = typeof import("@/lib/queries");

let q: Queries;

const TODAY = "2026-12-19";

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "barbearia-agenda-"));
  process.env.BARBEARIA_DB_PATH = path.join(dir, "test.db");
  const db = await import("@/lib/db");
  q = await import("@/lib/queries");
  db.getDb();

  // Registros de teste: passado, hoje e futuro.
  const client = q.upsertClient("Cliente Filtro", "(11) 99999-0010");
  const mk = (date: string, start: string, end: string) =>
    q.insertAppointment({
      client_id: client.id,
      service_id: 1,
      client_name: "Cliente Filtro",
      client_phone: "(11) 99999-0010",
      service_name: "Corte tradicional",
      service_price: 45,
      service_duration: 40,
      date,
      start_time: start,
      end_time: end,
      status: "confirmed",
      notes: "",
      source: "site",
    });
  mk("2026-12-10", "10:00", "10:40"); // passado
  mk("2026-12-24", "09:00", "09:40"); // futuro (dentro da janela)
  mk("2027-02-20", "10:00", "10:40"); // futuro além da janela de 60 dias
});

test("padrão: de hoje até a janela máxima, sem precisar preencher Até", () => {
  const f = resolveAppointmentsFilter({}, { today: TODAY, maxDays: 60 });
  assert.equal(f.from, TODAY);
  assert.equal(f.to, "2027-02-17"); // hoje + 60 dias
  assert.equal(f.isDefault, true);
});

test("o padrão lista os futuros de hoje em diante (ordenado do mais próximo)", () => {
  const f = resolveAppointmentsFilter({}, { today: TODAY, maxDays: 60 });
  const rows = q.listAppointments({ from: f.from, to: f.to ?? undefined });
  const dates = rows.map((r) => r.appointment_date);
  assert.deepEqual(dates, ["2026-12-24"], `esperava só 24/12, veio: ${dates.join(", ")}`);
  // Passado não aparece no padrão; futuro além da janela também não
  // (teto documentado = janela máxima de agendamento).
  assert.ok(!dates.includes("2026-12-10"));
  assert.ok(!dates.includes("2027-02-20"));
  // Ordenação do mais próximo para o mais distante.
  assert.deepEqual([...dates].sort(), dates);
});

test("sem teto quando só o De é informado; filtros explícitos são respeitados", () => {
  const f = resolveAppointmentsFilter(
    { from: "2026-12-01" },
    { today: TODAY, maxDays: 60 }
  );
  assert.equal(f.from, "2026-12-01");
  assert.equal(f.to, null, "Até vazio = sem teto artificial");
  assert.equal(f.isDefault, false);

  const rows = q.listAppointments({ from: f.from, to: undefined });
  assert.ok(rows.some((r) => r.appointment_date === "2027-02-20"));

  // Status inválido cai para "todos"; busca e status seguem funcionando.
  const bad = resolveAppointmentsFilter(
    { status: "inventado" },
    { today: TODAY }
  );
  assert.equal(bad.status, "");
  const ok = resolveAppointmentsFilter({ status: "confirmed" }, { today: TODAY });
  assert.equal(ok.status, "confirmed");
  const searched = resolveAppointmentsFilter({ q: "  filtro " }, { today: TODAY });
  assert.equal(searched.q, "filtro");
});

test("datas inválidas no padrão caem no padrão da tela", () => {
  const f = resolveAppointmentsFilter(
    { from: "abc", to: "99/99/9999" },
    { today: TODAY, maxDays: 60 }
  );
  assert.equal(f.from, TODAY);
  assert.equal(f.to, "2027-02-17");
  assert.equal(f.isDefault, true);
});

test("linha do filtro aplicado descreve o período e a busca", () => {
  const f = resolveAppointmentsFilter({}, { today: TODAY, maxDays: 60 });
  assert.match(describeFilter(f), /De 19\/12\/2026 até 17\/02\/2027/);
  const custom = resolveAppointmentsFilter(
    { from: "2026-12-01", to: "2026-12-31", status: "confirmed", q: "ana" },
    { today: TODAY }
  );
  const desc = describeFilter(custom);
  assert.match(desc, /De 01\/12\/2026 até 31\/12\/2026/);
  assert.match(desc, /status: Confirmado/);
  assert.match(desc, /busca: "ana"/);
});

test("estado vazio distingue nada cadastrado de nada no período", () => {
  assert.equal(emptyStateMessage(0, 0), "Nenhum agendamento cadastrado ainda.");
  assert.match(
    emptyStateMessage(10, 0),
    /Nenhum agendamento no período filtrado/
  );
  assert.match(
    emptyStateMessage(10, 3),
    /Nenhum agendamento encontrado para os filtros/
  );
});
