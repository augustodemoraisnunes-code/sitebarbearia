// Verificação do lote demonstrativo: recalcula os totais DIRETO do banco
// (apenas registros marcados) e compara com o manifesto; além disso confere
// as invariantes de qualidade do seed.
//
//   npm run seed:demo:verify
//
// Sai com código 1 se qualquer conferência falhar.
import {
  DEMO_SOURCE,
  DEMO_PHONE_RE,
  computeBatchStats,
  demoRange,
  loadSchedule,
  readManifest,
  type DemoManifest,
} from "./demo/shared";
import { getDb } from "@/lib/db";
import { daySegments, toMinutes } from "@/lib/booking/availability";
import type { Appointment, AppointmentStatus } from "@/lib/types";

type Check = { name: string; pass: boolean; detail: string };

const checks: Check[] = [];
function check(name: string, pass: boolean, detail = ""): void {
  checks.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} | ${name}${detail ? ` | ${detail}` : ""}`);
}

function loadDemoRows(): Appointment[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM appointments WHERE source = ?
       ORDER BY appointment_date ASC, start_time ASC`
    )
    .all(DEMO_SOURCE) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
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
  }));
}

const money = (v: number) => v.toFixed(2);
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol;

const manifest: DemoManifest | null = readManifest();
if (!manifest) {
  console.error(
    `FAIL | manifesto demo-seed.manifest.json não encontrado — rode "npm run seed:demo" antes.`
  );
  process.exit(1);
}

const rows = loadDemoRows();
const range = manifest.range;
const stats = computeBatchStats(range);

console.log(`Lote marcado no banco: ${rows.length} agendamentos\n`);

/* ---------------- Totais x manifesto ---------------- */
check("total de agendamentos bate com o manifesto", stats.total === manifest.stats.total,
  `banco=${stats.total} manifesto=${manifest.stats.total}`);

const statusKeys: AppointmentStatus[] = [
  "pending", "confirmed", "completed", "cancelled", "no_show",
];
const statusMismatch = statusKeys.filter(
  (k) => stats.counts[k] !== manifest.stats.counts[k]
);
check("contagem por status bate com o manifesto", statusMismatch.length === 0,
  statusMismatch.length
    ? statusMismatch.map((k) => `${k}: ${stats.counts[k]}!=${manifest.stats.counts[k]}`).join(", ")
    : statusKeys.map((k) => `${k}=${stats.counts[k]}`).join(" "));

check("faturamento realizado bate com o manifesto",
  near(stats.revenueRealized, manifest.stats.revenueRealized),
  `banco=R$${money(stats.revenueRealized)} manifesto=R$${money(manifest.stats.revenueRealized)}`);
check("perdas com cancelamentos batem com o manifesto",
  near(stats.lostCancelled, manifest.stats.lostCancelled),
  `banco=R$${money(stats.lostCancelled)}`);
check("perdas com faltas batem com o manifesto",
  near(stats.lostNoShow, manifest.stats.lostNoShow),
  `banco=R$${money(stats.lostNoShow)}`);
check("faturamento previsto bate com o manifesto",
  near(stats.revenuePending, manifest.stats.revenuePending),
  `banco=R$${money(stats.revenuePending)}`);
check("ocupação bate com o manifesto",
  near(stats.occupancyRate, manifest.stats.occupancyRate, 0.001),
  `banco=${(stats.occupancyRate * 100).toFixed(1)}% manifesto=${(manifest.stats.occupancyRate * 100).toFixed(1)}%`);

/* ---------------- Faixas do spec ---------------- */
const occ = stats.occupancyRate * 100;
check("ocupação da janela entre 55% e 70%", occ >= 55 && occ <= 70,
  `${occ.toFixed(1)}%`);

check("crescimento ~10% (5% a 15%) entre os últimos 30 dias e os 30 anteriores",
  stats.growthPct >= 5 && stats.growthPct <= 15,
  `${stats.recent30} vs ${stats.previous30} (+${stats.growthPct.toFixed(1)}%)`);

const pastRows = rows.filter((a) => a.appointment_date < range.referenceDate);
const futureRows = rows.filter((a) => a.appointment_date >= range.referenceDate);
const pastTotal = pastRows.length || 1;
const share = (s: AppointmentStatus) =>
  pastRows.filter((a) => a.status === s).length / pastTotal;

check("passado: nenhum pendente/confirmado",
  pastRows.every((a) => a.status !== "pending" && a.status !== "confirmed"),
  `${pastRows.length} passados`);
check("passado: ~78% concluídos (±3 p.p.)",
  Math.abs(share("completed") - 0.78) <= 0.03,
  `${(share("completed") * 100).toFixed(1)}%`);
check("passado: ~12% cancelados (±3 p.p.)",
  Math.abs(share("cancelled") - 0.12) <= 0.03,
  `${(share("cancelled") * 100).toFixed(1)}%`);
check("passado: ~10% faltas (±3 p.p.)",
  Math.abs(share("no_show") - 0.1) <= 0.03,
  `${(share("no_show") * 100).toFixed(1)}%`);

const futureTotal = futureRows.length || 1;
const confirmedShare =
  futureRows.filter((a) => a.status === "confirmed").length / futureTotal;
check("futuro: apenas confirmados/pendentes",
  futureRows.every((a) => a.status === "pending" || a.status === "confirmed"),
  `${futureRows.length} futuros`);
check("futuro: ~75% confirmados (±10 p.p.)",
  Math.abs(confirmedShare - 0.75) <= 0.1,
  `${(confirmedShare * 100).toFixed(1)}%`);

/* ---------------- Snapshots e marcação ---------------- */
check("snapshot de preço presente em todos (>0)",
  rows.every((a) => a.service_price_snapshot > 0));
check("snapshot de duração presente em todos (>0)",
  rows.every((a) => a.service_duration_snapshot > 0));
check("snapshot de serviço presente em todos",
  rows.every((a) => a.service_name_snapshot.trim().length > 0));
check("observação de todos começa com [DEMO]",
  rows.every((a) => a.notes.startsWith("[DEMO]")));

const demoClients = getDb()
  .prepare("SELECT name, phone FROM clients WHERE notes LIKE '[DEMO]%'")
  .all() as Array<{ name: string; phone: string }>;
check("45 clientes demonstrativos", demoClients.length === 45,
  `encontrados=${demoClients.length}`);
check("telefones fictícios sequenciais (11) 99999-00XX",
  demoClients.every((c) => DEMO_PHONE_RE.test(c.phone)));

/* ---------------- Recorrência (top clientes) ---------------- */
const visitsByPhone = new Map<string, number>();
rows.forEach((a) => {
  if (a.status !== "completed") return;
  visitsByPhone.set(
    a.client_phone_snapshot,
    (visitsByPhone.get(a.client_phone_snapshot) ?? 0) + 1
  );
});
const recurring = [...visitsByPhone.values()].filter((v) => v >= 6 && v <= 10);
check("clientes recorrentes com 6–10 visitas concluídas (top clientes plausível)",
  recurring.length >= 8,
  `${recurring.length} clientes na faixa 6–10 (máx=${Math.max(0, ...visitsByPhone.values())})`);

/* ---------------- Agendamento válido (expediente/sobreposição) ---------------- */
const { hours, breaks, blocks } = loadSchedule();

let outsideHours = 0;
let onClosedDay = 0;
let duringBreak = 0;
rows.forEach((a) => {
  const segments = daySegments({ date: a.appointment_date, hours, breaks, blocks });
  const s = toMinutes(a.start_time);
  const e = toMinutes(a.end_time);
  if (!segments.length) {
    onClosedDay += 1;
    return;
  }
  const inside = segments.some((seg) => s >= seg.start && e <= seg.end);
  if (!inside) outsideHours += 1;
  const wd = new Date(`${a.appointment_date}T00:00:00`).getDay();
  const hitBreak = breaks.some(
    (b) => b.weekday === wd && s < toMinutes(b.end_time) && toMinutes(b.start_time) < e
  );
  if (hitBreak) duringBreak += 1;
});
check("nenhum agendamento em dia fechado", onClosedDay === 0, `encontrados=${onClosedDay}`);
check("nenhum agendamento fora do expediente (inclusive bloqueios)", outsideHours === 0,
  `encontrados=${outsideHours}`);
check("nenhum agendamento na pausa", duringBreak === 0, `encontrados=${duringBreak}`);

// Sobreposição: demo x demo e demo x (não cancelado real), por data.
const byDate = new Map<string, Appointment[]>();
rows.forEach((a) => {
  const list = byDate.get(a.appointment_date) ?? [];
  list.push(a);
  byDate.set(a.appointment_date, list);
});
const others = (
  getDb()
    .prepare(
      `SELECT * FROM appointments WHERE source <> ? AND status <> 'cancelled'
       ORDER BY appointment_date, start_time`
    )
    .all(DEMO_SOURCE) as Array<Record<string, unknown>>
).map((r) => ({
  date: String(r.appointment_date),
  start: toMinutes(String(r.start_time)),
  end: toMinutes(String(r.end_time)),
}));

let overlaps = 0;
byDate.forEach((list, date) => {
  const sorted = [...list].sort((a, b) => toMinutes(a.start_time) - toMinutes(b.start_time));
  for (let i = 1; i < sorted.length; i++) {
    if (toMinutes(sorted[i - 1].end_time) > toMinutes(sorted[i].start_time)) overlaps += 1;
  }
  others
    .filter((o) => o.date === date)
    .forEach((o) => {
      sorted.forEach((a) => {
        if (toMinutes(a.start_time) < o.end && o.start < toMinutes(a.end_time)) {
          overlaps += 1;
        }
      });
    });
});
check("nenhum agendamento sobreposto", overlaps === 0, `encontrados=${overlaps}`);

/* ---------------- Volume diário e picos ---------------- */
let bandViolations = 0;
const bands: Record<number, [number, number]> = {
  1: [5, 7], 2: [5, 7], 3: [5, 7], 4: [5, 7], // seg–qui
  5: [7, 9], // sexta
  6: [8, 10], // sábado
};
byDate.forEach((list, date) => {
  if (date >= range.referenceDate) return; // futuro fora da faixa do spec
  const wd = new Date(`${date}T00:00:00`).getDay();
  if (wd === 0) {
    if (list.length !== 0) bandViolations += 1;
    return;
  }
  const [lo, hi] = bands[wd];
  if (list.length < lo || list.length > hi) bandViolations += 1;
});
check("volume diário dentro das faixas (seg–qui 5–7, sex 7–9, sáb 8–10, dom 0)",
  bandViolations === 0, `dias fora da faixa=${bandViolations}`);

const peakCount = rows.filter((a) => {
  const m = toMinutes(a.start_time);
  return (m >= 9 * 60 && m < 11 * 60) || (m >= 14 * 60 && m < 19 * 60);
}).length;
const peakShare = rows.length ? peakCount / rows.length : 0;
check("concentração de horários de pico (≥70% entre 9h–11h e 14h–19h)",
  peakShare >= 0.7, `${(peakShare * 100).toFixed(1)}%`);

/* ---------------- Mix de serviços ---------------- */
const byService = new Map<string, number>();
rows.forEach((a) => {
  if (a.status !== "completed") return;
  byService.set(
    a.service_name_snapshot,
    (byService.get(a.service_name_snapshot) ?? 0) + 1
  );
});
const ranked = [...byService.entries()].sort((a, b) => b[1] - a[1]);
const top2 = ranked.slice(0, 2).map(([name]) => name);
const wantTop2 = top2.includes("Corte + barba") && top2.includes("Degradê / Fade");
check("serviços mais vendidos: corte+barba e degradê no topo", wantTop2,
  top2.join(" · "));

/* ---------------- Janela do lote ---------------- */
const expected = demoRange(new Date(`${range.referenceDate}T12:00:00`));
check("janela do manifesto coerente com a data de referência",
  range.pastFrom === expected.pastFrom && range.futureTo === expected.futureTo,
  `${range.pastFrom}..${range.futureTo}`);

/* ---------------- Resumo ---------------- */
const fails = checks.filter((c) => !c.pass);
console.log(`\n=== VERIFICAÇÃO: ${checks.length - fails.length}/${checks.length} passaram ===`);
if (fails.length) {
  fails.forEach((f) => console.log(`  - ${f.name}: ${f.detail}`));
  process.exit(1);
}
console.log("Lote demonstrativo íntegro e coerente com o manifesto.");
