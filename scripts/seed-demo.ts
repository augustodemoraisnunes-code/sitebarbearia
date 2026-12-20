// Seed demonstrativo removível para os Relatórios do painel.
//
//   ALLOW_DEMO_SEED=true npm run seed:demo           -> gera o lote no banco LOCAL
//   npm run seed:demo:clear                          -> remove SOMENTE o lote local
//   npm run seed:demo:verify                         -> confere banco x manifesto
//
// Modo produção (Netlify Blobs — exige NETLIFY_AUTH_TOKEN no ambiente):
//
//   ALLOW_DEMO_SEED=true npm run seed:demo:prod          -> baixa o snapshot da
//       produção, gera o lote por cima (sem tocar nos dados reais) e grava de
//       volta com trava de ETag — com BACKUP antes de qualquer escrita
//   npm run seed:demo:clear:prod                         -> remove só o lote da produção
//   npm run seed:demo:verify:prod                        -> confere a produção
//
// Nunca roda sozinho: sem deploy/build/migração/startup, apenas comando manual.
// Gera agendamentos fictícios relativos à data de execução respeitando
// expediente, pausas, bloqueios, dias fechados e a duração real de cada
// serviço (sem sobreposição com agendamentos reais).
import {
  DEMO_CLIENT_NOTES,
  DEMO_APPT_NOTES,
  DEMO_CLIENT_NAMES,
  DEFAULT_SERVICE_WEIGHT,
  DEMO_SOURCE,
  FUTURE_CONFIRMED_SHARE,
  PAST_STATUS_SHARE,
  SERVICE_WEIGHTS,
  BUFFER_MIN,
  SLOT_STEP,
  PEAK_BIAS,
  assertLocalFileDb,
  assertSeedAllowed,
  clearDemoBatch,
  computeBatchStats,
  demoPhone,
  demoRange,
  isPeak,
  makeRng,
  manifestPath,
  pickInt,
  removeManifest,
  weightedIndex,
  writeManifest,
  type BaselineAppointment,
  type DemoRange,
} from "./demo/shared";
import {
  backupRemoteSnapshot,
  openProdStore,
  prepareTempDbPath,
  readRemoteSnapshot,
  wantsBlobs,
  writeRemoteSnapshot,
} from "./demo/blobs";
import { getDb } from "@/lib/db";
import { applySnapshot, dumpSnapshot } from "@/lib/storage/snapshot";
import { listAppointments } from "@/lib/queries";
import { daySegments, toMinutes, toHHMM } from "@/lib/booking/availability";
import type { AppointmentStatus, Service } from "@/lib/types";
import { formatBRL, formatPercent } from "@/lib/format";

type Busy = { start: number; end: number };

type Placed = {
  date: string;
  startMin: number;
  endMin: number;
  service: Service;
  /** Atribuído depois, com peso (recorrentes). */
  clientId: number;
};

/* ------------------------------------------------------------------ */
/* Meta diária (volume realista de um barbeiro)                        */
/* ------------------------------------------------------------------ */

/**
 * [mín, máx] por dia da semana conforme a janela:
 *   30 dias anteriores: seg–qui 6–7, sex 7–8, sáb 8–9;
 *   últimos 30 dias e futuro: seg–qui 7, sex 8–9, sáb 9–10
 *   (≈10% mais volume nos recentes; domingo fechado => 0).
 *   Todos os alvos ficam dentro das faixas do spec (5–7 / 7–9 / 8–10).
 */
function dayTarget(date: string, referenceDate: string, rng: () => number): number {
  const wd = new Date(`${date}T00:00:00`).getDay();
  if (wd === 0) return 0; // domingo fechado
  const days = Math.round(
    (new Date(`${date}T00:00:00`).getTime() -
      new Date(`${referenceDate}T00:00:00`).getTime()) /
      86400000
  );
  const older = days < -30;
  if (wd >= 1 && wd <= 4) return older ? pickInt(rng, 6, 7) : 7;
  if (wd === 5) return older ? pickInt(rng, 7, 8) : pickInt(rng, 8, 9);
  return older ? pickInt(rng, 8, 9) : pickInt(rng, 9, 10); // sábado
}

/* ------------------------------------------------------------------ */
/* Colocação num dia (sem sobreposição, dentro dos segmentos)          */
/* ------------------------------------------------------------------ */

function overlaps(aStart: number, aEnd: number, b: Busy): boolean {
  return aStart < b.end && b.start < aEnd;
}

function placeDay(opts: {
  date: string;
  referenceDate: string;
  nowMin: number;
  segments: Array<{ start: number; end: number }>;
  target: number;
  services: Service[];
  busy: Busy[];
  rng: () => number;
}): Placed[] {
  const { date, referenceDate, nowMin, segments, target, services, busy, rng } =
    opts;
  if (!segments.length || target <= 0) return [];

  // Hoje: só horários com antecedência razoável (90 min).
  const earliest = date === referenceDate ? nowMin + 90 : 0;

  const placed: Placed[] = [];

  for (let i = 0; i < target; i++) {
    // Candidatos (início, serviços que cabem ali) — se nenhum serviço cabe
    // em nenhum lugar, o dia está no limite e a geração do dia termina.
    const candidates: Array<{ start: number; fits: Service[] }> = [];
    segments.forEach((seg) => {
      for (
        let s = Math.ceil(seg.start / SLOT_STEP) * SLOT_STEP;
        s < seg.end;
        s += SLOT_STEP
      ) {
        if (s < earliest) continue;
        const fits = services.filter(
          (sv) =>
            s + sv.duration_minutes + BUFFER_MIN <= seg.end &&
            !busy.some((b) => overlaps(s, s + sv.duration_minutes + BUFFER_MIN, b))
        );
        if (fits.length) candidates.push({ start: s, fits });
      }
    });
    if (!candidates.length) return placed;

    // Viés de pico: 9h–11h e 14h–19h (85% das escolhas).
    const peak = candidates.filter((c) => isPeak(c.start));
    const pool = rng() < PEAK_BIAS && peak.length ? peak : candidates;

    // Empacota cedo: escolhe entre os 3 primeiros horários livres do pool
    // (evita buracos que deixam o dia abaixo da meta).
    pool.sort((a, b) => a.start - b.start);
    const chosen = pool[Math.floor(rng() * Math.min(3, pool.length))];

    // Serviço entre os que cabem neste horário (mix ponderado preservado).
    const fitWeights = chosen.fits.map(
      (sv) => SERVICE_WEIGHTS[sv.name] ?? DEFAULT_SERVICE_WEIGHT
    );
    const service = chosen.fits[weightedIndex(rng, fitWeights)];
    const end = chosen.start + service.duration_minutes + BUFFER_MIN;

    placed.push({
      date,
      startMin: chosen.start,
      endMin: end,
      service,
      clientId: 0, // atribuído depois (applyWeightedClients)
    });
    busy.push({ start: chosen.start, end });
  }
  return placed;
}

/* ------------------------------------------------------------------ */
/* Atribuição de status (propções exatas do spec)                      */
/* ------------------------------------------------------------------ */

function assignStatuses(
  past: number,
  future: number,
  rng: () => number
): { past: AppointmentStatus[]; future: AppointmentStatus[] } {
  const pastList: AppointmentStatus[] = [];
  const completed = Math.round(past * PAST_STATUS_SHARE.completed);
  const cancelled = Math.round(past * PAST_STATUS_SHARE.cancelled);
  for (let i = 0; i < completed; i++) pastList.push("completed");
  for (let i = 0; i < cancelled; i++) pastList.push("cancelled");
  while (pastList.length < past) pastList.push("no_show");

  const futureList: AppointmentStatus[] = [];
  const confirmed = Math.round(future * FUTURE_CONFIRMED_SHARE);
  for (let i = 0; i < confirmed; i++) futureList.push("confirmed");
  while (futureList.length < future) futureList.push("pending");

  const shuffle = (arr: AppointmentStatus[]) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  };
  shuffle(pastList);
  shuffle(futureList);
  return { past: pastList, future: futureList };
}

/* ------------------------------------------------------------------ */
/* Limpeza (--clear)                                                   */
/* ------------------------------------------------------------------ */

function printClear(
  appointments: number,
  clients: number,
  alvo: string
): void {
  console.log(`Lote demonstrativo removido de ${alvo}.`);
  console.log(`  agendamentos apagados: ${appointments}`);
  console.log(`  clientes [DEMO] apagados: ${clients}`);
  console.log("  manifesto removido (se existia).");
  console.log("Dados reais não foram tocados.");
}

function runClearFile(): void {
  assertLocalFileDb();
  const { appointments, clients } = clearDemoBatch();
  removeManifest();
  printClear(appointments, clients, "o banco local");
}

/* ------------------------------------------------------------------ */
/* Estado real antes do seed (baseline) — prova de integridade         */
/* ------------------------------------------------------------------ */

function captureBaseline(): {
  appointments: BaselineAppointment[];
  clientCount: number;
  serviceCount: number;
} {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM appointments WHERE source <> ? ORDER BY id ASC`
    )
    .all(DEMO_SOURCE) as Array<Record<string, unknown>>;
  const appointments: BaselineAppointment[] = rows.map((r) => ({
    id: Number(r.id),
    date: String(r.appointment_date),
    start: String(r.start_time),
    end: String(r.end_time),
    status: String(r.status),
    name: String(r.client_name_snapshot),
    phone: String(r.client_phone_snapshot),
    service: String(r.service_name_snapshot),
    price: Number(r.service_price_snapshot),
    source: String(r.source ?? "site"),
  }));
  const count = (sql: string): number =>
    Number((db.prepare(sql).get() as { c: number }).c);
  return {
    appointments,
    clientCount: count("SELECT COUNT(*) c FROM clients WHERE notes NOT LIKE '[DEMO]%'"),
    serviceCount: count("SELECT COUNT(*) c FROM services"),
  };
}

/** Log de confirmação: o que é real e será preservado. */
function printBaseline(b: ReturnType<typeof captureBaseline>): void {
  console.log(
    `Dados reais no banco: ${b.appointments.length} agendamento(s), ` +
      `${b.clientCount} cliente(s), ${b.serviceCount} serviço(s).`
  );
  b.appointments.forEach((a) =>
    console.log(
      `  - ${a.date} ${a.start}–${a.end} · ${a.name} · ${a.service} · ${a.status} [${a.source}]`
    )
  );
  console.log(
    "Esses horários entram na ocupação ANTES da geração: o lote demonstrativo não os sobrepõe."
  );
}

/* ------------------------------------------------------------------ */
/* Geração                                                             */
/* ------------------------------------------------------------------ */

type SeedResult = {
  stats: ReturnType<typeof computeBatchStats>;
  range: DemoRange;
  generatedAt: string;
};

/**
 * Gera o lote completo sobre o banco ABERTO no momento (arquivo local ou
 * banco temporário já carregado com o snapshot da produção).
 * Não grava manifesto nem faz upload — quem chama decide.
 */
function generateBatch(): SeedResult {
  const db = getDb();
  const rngRange = demoRange();
  const rng = makeRng(rngRange.referenceDate);
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const services = (
    db
      .prepare("SELECT * FROM services WHERE is_active = 1 ORDER BY sort_order ASC")
      .all() as Array<Record<string, unknown>>
  ).map(
    (r) =>
      ({
        id: Number(r.id),
        name: String(r.name),
        description: String(r.description ?? ""),
        price: Number(r.price),
        duration_minutes: Number(r.duration_minutes),
        image_url: String(r.image_url ?? ""),
        is_active: true,
        sort_order: Number(r.sort_order ?? 0),
      }) as Service
  );
  if (!services.length) {
    console.error("ERRO: nenhum serviço ativo cadastrado. Nada foi gravado.");
    process.exit(1);
  }

  const hours = (
    db.prepare("SELECT * FROM business_hours").all() as Array<Record<string, unknown>>
  ).map((r) => ({
    id: Number(r.id),
    weekday: Number(r.weekday),
    is_open: r.is_open === 1,
    opening_time: String(r.opening_time),
    closing_time: String(r.closing_time),
  }));
  const breaks = (
    db.prepare("SELECT * FROM business_breaks").all() as Array<Record<string, unknown>>
  ).map((r) => ({
    id: Number(r.id),
    weekday: Number(r.weekday),
    start_time: String(r.start_time),
    end_time: String(r.end_time),
    description: String(r.description ?? ""),
  }));
  const blocks = (
    db.prepare("SELECT * FROM blocked_slots").all() as Array<Record<string, unknown>>
  ).map((r) => ({
    id: Number(r.id),
    start_datetime: String(r.start_datetime),
    end_datetime: String(r.end_datetime),
    reason: String(r.reason ?? ""),
    repeat_yearly: Number(r.repeat_yearly ?? 0) === 1,
    created_at: String(r.created_at),
  }));

  db.exec("BEGIN");
  try {
    // 1) Substitui o lote anterior (idempotência) e cria os clientes.
    clearDemoBatch();

    const insertClient = db.prepare(
      "INSERT INTO clients (name, phone, notes) VALUES (?, ?, ?)"
    );
    const clientIds: number[] = [];
    DEMO_CLIENT_NAMES.forEach((name, i) => {
      const info = insertClient.run(name, demoPhone(i + 1), DEMO_CLIENT_NOTES);
      clientIds.push(Number(info.lastInsertRowid));
    });
    // Recorrentes: os 18 primeiros têm ~2x mais chance de serem escolhidos.
    const clientPool = clientIds.map((id, i) => ({
      id,
      weight: i < 18 ? 2 : 1,
    }));

    // 2) Ocupação existente (agendamentos reais não cancelados) por data.
    const busyByDate = new Map<string, Busy[]>();
    listAppointments().forEach((a) => {
      if (a.source === DEMO_SOURCE || a.status === "cancelled") return;
      const list = busyByDate.get(a.appointment_date) ?? [];
      list.push({
        start: toMinutes(a.start_time),
        end: toMinutes(a.end_time),
      });
      busyByDate.set(a.appointment_date, list);
    });

    // 3) Gera as colocações passado + futuro.
    const placed: Placed[] = [];
    for (let d = -60; d <= 7; d++) {
      const date = shift(d, rngRange.referenceDate);
      const segments = daySegments({ date, hours, breaks, blocks });
      if (!segments.length) continue; // dia fechado
      const target = dayTarget(date, rngRange.referenceDate, rng);
      const busy = busyByDate.get(date) ?? [];
      const dayPlaced = placeDay({
        date,
        referenceDate: rngRange.referenceDate,
        nowMin,
        segments,
        target,
        services,
        busy,
        rng,
      });
      dayPlaced.forEach((p) => placed.push(p));
      busyByDate.set(date, busy);
    }

    // Clientes com peso (recorrentes mais frequentes no top).
    applyWeightedClients(placed, clientPool, rng);

    // 4) Status com proporções exatas.
    const pastPlaced = placed.filter((p) => p.date < rngRange.referenceDate);
    const futurePlaced = placed.filter((p) => p.date >= rngRange.referenceDate);
    const statuses = assignStatuses(pastPlaced.length, futurePlaced.length, rng);

    // 5) Insere tudo.
    const insert = db.prepare(
      `INSERT INTO appointments (
        client_id, service_id, client_name_snapshot, client_phone_snapshot,
        service_name_snapshot, service_price_snapshot, service_duration_snapshot,
        appointment_date, start_time, end_time, status, notes, source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const clientById = new Map<number, { name: string; phone: string }>();
    clientIds.forEach((id) => {
      const row = db
        .prepare("SELECT name, phone FROM clients WHERE id = ?")
        .get(id) as { name: string; phone: string };
      clientById.set(id, row);
    });

    pastPlaced.forEach((p, i) => {
      const client = clientById.get(p.clientId)!;
      insert.run(
        p.clientId,
        p.service.id,
        client.name,
        client.phone,
        p.service.name,
        p.service.price,
        p.service.duration_minutes,
        p.date,
        toHHMM(p.startMin),
        toHHMM(p.endMin),
        statuses.past[i],
        DEMO_APPT_NOTES,
        DEMO_SOURCE
      );
    });
    futurePlaced.forEach((p, i) => {
      const client = clientById.get(p.clientId)!;
      insert.run(
        p.clientId,
        p.service.id,
        client.name,
        client.phone,
        p.service.name,
        p.service.price,
        p.service.duration_minutes,
        p.date,
        toHHMM(p.startMin),
        toHHMM(p.endMin),
        statuses.future[i],
        DEMO_APPT_NOTES,
        DEMO_SOURCE
      );
    });

    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    console.error("ERRO durante a geração — nada foi gravado (rollback).");
    console.error(err);
    process.exit(1);
  }

  return { stats: computeBatchStats(rngRange), range: rngRange, generatedAt: now.toISOString() };
}

/** Resumo do lote (usado pelo modo arquivo e pelo modo produção). */
function printSeedSummary(
  result: SeedResult,
  alvo: string,
  baseline: ReturnType<typeof captureBaseline>
): void {
  const stats = result.stats;
  const rngRange = result.range;
  const pct = (n: number) => formatPercent(stats.total ? (n / stats.total) * 100 : 0);
  console.log(`=== Lote demonstrativo gerado em ${alvo} ===`);
  console.log(
    `Janela: ${rngRange.pastFrom} a ${rngRange.futureTo} (referência ${rngRange.referenceDate})`
  );
  console.log(`Total: ${stats.total} agendamentos`);
  console.log(
    `Por status: concluídos ${stats.counts.completed} (${pct(stats.counts.completed)}) · ` +
      `cancelados ${stats.counts.cancelled} (${pct(stats.counts.cancelled)}) · ` +
      `faltas ${stats.counts.no_show} (${pct(stats.counts.no_show)}) · ` +
      `confirmados ${stats.counts.confirmed} · pendentes ${stats.counts.pending}`
  );
  console.log(`Faturamento realizado: ${formatBRL(stats.revenueRealized)}`);
  console.log(`Perdas com cancelamentos: ${formatBRL(stats.lostCancelled)}`);
  console.log(`Perdas com faltas: ${formatBRL(stats.lostNoShow)}`);
  console.log(`Faturamento previsto: ${formatBRL(stats.revenuePending)}`);
  console.log(`Ticket médio: ${formatBRL(stats.ticketAvg)}`);
  console.log(
    `Ocupação da janela gerada: ${formatPercent(stats.occupancyRate * 100)} ` +
      `(${stats.occupiedMinutes}/${stats.availableMinutes} min)`
  );
  console.log(
    `Volume: últimos 30 dias ${stats.recent30} vs 30 anteriores ${stats.previous30} ` +
      `(${stats.growthPct >= 0 ? "+" : ""}${formatPercent(stats.growthPct)})`
  );
  console.log(`Clientes demonstrativos: ${clientIdsCount()}`);
  console.log(`Dados reais preservados: ${baseline.appointments.length} agendamento(s), ${baseline.clientCount} cliente(s), ${baseline.serviceCount} serviço(s).`);
  console.log(`Manifesto: ${manifestPath()}`);
  console.log(
    alvo.includes("produção")
      ? "Remover com: npm run seed:demo:clear:prod"
      : "Remover com: npm run seed:demo:clear"
  );
}

/* ------------------------------------------------------------------ */
/* Modo arquivo (banco local em arquivo)                               */
/* ------------------------------------------------------------------ */

function runSeedFile(): void {
  assertSeedAllowed();
  assertLocalFileDb();
  const baseline = captureBaseline();
  const result = generateBatch();
  writeManifest({
    version: 1,
    generatedAt: result.generatedAt,
    target: "file",
    range: result.range,
    stats: result.stats,
    baseline,
  });
  printSeedSummary(result, "o banco local", baseline);
}

/* ------------------------------------------------------------------ */
/* Modo produção (Netlify Blobs)                                       */
/* ------------------------------------------------------------------ */

const MAX_WRITE_ATTEMPTS = 4;

/** Lê o snapshot da produção e aborta se não existir. */
async function requireRemoteSnapshot(store: Awaited<ReturnType<typeof openProdStore>>) {
  const remote = await readRemoteSnapshot(store);
  if (!remote) {
    console.error(
      "ERRO: nenhuma chave 'banco-principal' encontrada na store " +
        "'barbearia-dados' da produção. Nada foi gravado."
    );
    process.exit(1);
  }
  return remote;
}

async function runSeedBlobs(): Promise<void> {
  assertSeedAllowed(); // trava ANTES de qualquer acesso à rede
  const store = await openProdStore(); // aborta se não houver token
  const initial = await requireRemoteSnapshot(store);

  // BACKUP antes de qualquer escrita (arquivo local + cópia no Blobs).
  const backup = await backupRemoteSnapshot(store, initial.data);
  console.log("Backup do banco de produção salvo ANTES de qualquer escrita:");
  console.log(`  arquivo local: ${backup.file}`);
  console.log(`  Netlify Blobs: ${backup.blobKey}`);

  prepareTempDbPath();

  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    const remote =
      attempt === 1 ? initial : (await readRemoteSnapshot(store));
    if (!remote) {
      console.error(
        "ERRO: o snapshot da produção sumiu durante a operação. " +
          "Nada foi gravado (backup preservado)."
      );
      process.exit(1);
    }
    // Estado temporário = exatamente o que está na produção agora.
    applySnapshot(getDb(), remote.data);
    const baseline = captureBaseline();
    printBaseline(baseline);

    const result = generateBatch();

    const written = await writeRemoteSnapshot(
      store,
      dumpSnapshot(getDb()),
      remote.etag
    );
    if (written) {
      writeManifest({
        version: 1,
        generatedAt: result.generatedAt,
        target: "blobs",
        range: result.range,
        stats: result.stats,
        baseline,
      });
      printSeedSummary(result, "a produção (Netlify Blobs)", baseline);
      return;
    }
    console.log(
      `Escrita concorrente detectada (tentativa ${attempt}/${MAX_WRITE_ATTEMPTS}): ` +
        "relendo o estado atual da produção e reexecutando..."
    );
  }
  console.error(
    `ERRO: não foi possível gravar após ${MAX_WRITE_ATTEMPTS} tentativas ` +
      "(escrita concorrente na produção). O backup está preservado e " +
      "nenhum dado parcial foi mantido."
  );
  process.exit(1);
}

async function runClearBlobs(): Promise<void> {
  const store = await openProdStore();
  const initial = await readRemoteSnapshot(store);
  if (!initial) {
    removeManifest();
    console.log("Nada a remover: sem snapshot na produção.");
    return;
  }
  const backup = await backupRemoteSnapshot(store, initial.data);
  console.log("Backup do banco de produção salvo ANTES de qualquer escrita:");
  console.log(`  arquivo local: ${backup.file}`);
  console.log(`  Netlify Blobs: ${backup.blobKey}`);

  prepareTempDbPath();

  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    const remote = attempt === 1 ? initial : (await readRemoteSnapshot(store));
    if (!remote) {
      console.error("ERRO: o snapshot da produção sumiu durante a operação.");
      process.exit(1);
    }
    applySnapshot(getDb(), remote.data);
    const { appointments, clients } = clearDemoBatch();
    const written = await writeRemoteSnapshot(
      store,
      dumpSnapshot(getDb()),
      remote.etag
    );
    if (written) {
      removeManifest();
      printClear(appointments, clients, "a produção");
      return;
    }
    console.log(
      `Escrita concorrente detectada (tentativa ${attempt}/${MAX_WRITE_ATTEMPTS}): relendo...`
    );
  }
  console.error(
    `ERRO: não foi possível gravar após ${MAX_WRITE_ATTEMPTS} tentativas. ` +
      "O backup está preservado."
  );
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  const clear = process.argv.includes("--clear");
  if (wantsBlobs()) {
    if (clear) await runClearBlobs();
    else await runSeedBlobs();
  } else if (clear) {
    runClearFile();
  } else {
    runSeedFile();
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function shift(days: number, from: string): string {
  const d = new Date(`${from}T00:00:00`);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

/** Escolhe cliente com peso (recorrentes) — aplicado após a colocação. */
function applyWeightedClients(
  placed: Placed[],
  pool: Array<{ id: number; weight: number }>,
  rng: () => number
): void {
  const weights = pool.map((c) => c.weight);
  placed.forEach((p) => {
    p.clientId = pool[weightedIndex(rng, weights)].id;
  });
}

function clientIdsCount(): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS c FROM clients WHERE notes LIKE '[DEMO]%'")
    .get() as { c: number };
  return Number(row.c);
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
