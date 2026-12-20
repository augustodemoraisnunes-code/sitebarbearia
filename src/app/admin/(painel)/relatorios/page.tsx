import { Fragment } from "react";
import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import {
  ArrowDown,
  ArrowUp,
  CalendarRange,
  CheckCircle2,
  Download,
  Gauge,
  Minus,
  MessageCircle,
  Receipt,
  Sparkles,
  TrendingDown,
  UserMinus,
  UserX,
  Wallet,
  XCircle,
} from "lucide-react";
import PageHeader from "@/components/admin/PageHeader";
import {
  PERIOD_PRESETS,
  buildReport,
  resolvePeriod,
  variation,
  type Variation,
} from "@/lib/reports";
import {
  formatBRL,
  formatDateBR,
  formatPercent,
  formatPhoneBR,
  formatShortDate,
  whatsappLink,
} from "@/lib/format";
import { APPOINTMENT_STATUS_LABEL, type AppointmentStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const STATUS_ORDER: AppointmentStatus[] = [
  "completed",
  "confirmed",
  "pending",
  "cancelled",
  "no_show",
];

const STATUS_COLOR: Record<AppointmentStatus, string> = {
  completed: "#0284c7",
  confirmed: "#059669",
  pending: "#d97706",
  cancelled: "#78716c",
  no_show: "#dc2626",
};

const WEEKDAY_SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const WEEKDAY_FULL = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
];

type Kpi = {
  key: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  value: string;
  variation: Variation | null;
};

function KpiCard({ kpi, previousLabel }: { kpi: Kpi; previousLabel: string }) {
  const v = kpi.variation;
  const tone = !v
    ? "text-ink/40"
    : v.favorable
      ? "text-emerald-700"
      : v.direction === "flat"
        ? "text-ink/45"
        : "text-red-600";

  return (
    <div className="rounded-lg border border-ink/8 bg-white p-5">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[0.62rem] font-bold uppercase tracking-[0.16em] text-ink/70">
          {kpi.label}
        </p>
        <kpi.icon size={16} className="shrink-0 text-bronze-deep" />
      </div>
      <p className="display-title mt-3 text-2xl text-ink md:text-3xl">
        {kpi.value}
      </p>
      {v ? (
        <p
          className={`mt-2 flex flex-wrap items-center gap-1 text-[0.68rem] font-semibold ${tone}`}
          title={`Comparado com ${previousLabel}`}
        >
          {v.direction === "up" ? (
            <ArrowUp size={12} />
          ) : v.direction === "down" ? (
            <ArrowDown size={12} />
          ) : (
            <Minus size={12} />
          )}
          {v.text}
          <span className="font-normal text-ink/40">vs. {previousLabel}</span>
        </p>
      ) : (
        <p className="mt-2 text-[0.68rem] text-ink/40">
          Sem base de comparação (período anterior = 0)
        </p>
      )}
      <p className="mt-1 text-[0.66rem] text-ink/45">{kpi.hint}</p>
    </div>
  );
}

function Panel({
  title,
  hint,
  children,
  className = "",
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-lg border border-ink/8 bg-white ${className}`}>
      <div className="border-b border-ink/8 px-5 py-4">
        <h2 className="text-sm font-bold uppercase tracking-[0.14em] text-ink">
          {title}
        </h2>
        {hint && <p className="mt-1 text-[0.68rem] text-ink/50">{hint}</p>}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

function Empty({ message }: { message: string }) {
  return (
    <p className="rounded-md border border-dashed border-ink/12 px-4 py-10 text-center text-sm text-ink/50">
      {message}
    </p>
  );
}

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ preset?: string; from?: string; to?: string }>;
}) {
  const p = await searchParams;
  const resolved = resolvePeriod(p.preset, p.from, p.to);
  const data = buildReport(resolved.current);
  const prev = buildReport(resolved.previous);

  const { counts } = data;
  const total = data.total;

  const kpis: Kpi[] = [
    {
      key: "realized",
      label: "Faturamento realizado",
      hint: "serviços concluídos no período",
      icon: Wallet,
      value: formatBRL(data.revenueRealized),
      variation: variation(data.revenueRealized, prev.revenueRealized, "relative", true),
    },
    {
      key: "pending",
      label: "Faturamento previsto",
      hint: "confirmados/pendentes futuros no período",
      icon: CalendarRange,
      value: formatBRL(data.revenuePending),
      variation: variation(data.revenuePending, prev.revenuePending, "relative", true),
    },
    {
      key: "lost-cancel",
      label: "Perdido em cancelamentos",
      hint: "valor de agendamentos cancelados",
      icon: TrendingDown,
      value: formatBRL(data.lostCancelled),
      variation: variation(data.lostCancelled, prev.lostCancelled, "relative", false),
    },
    {
      key: "lost-noshow",
      label: "Perdido em faltas",
      hint: "valor de quem não compareceu",
      icon: UserX,
      value: formatBRL(data.lostNoShow),
      variation: variation(data.lostNoShow, prev.lostNoShow, "relative", false),
    },
    {
      key: "ticket",
      label: "Ticket médio",
      hint: "faturamento realizado ÷ concluídos",
      icon: Receipt,
      value: formatBRL(data.ticketAvg),
      variation: variation(data.ticketAvg, prev.ticketAvg, "relative", true),
    },
    {
      key: "completed",
      label: "Atendimentos concluídos",
      hint: "serviços finalizados no período",
      icon: CheckCircle2,
      value: String(data.completedCount),
      variation: variation(data.completedCount, prev.completedCount, "relative", true),
    },
    {
      key: "cancel-rate",
      label: "Taxa de cancelamento",
      hint: "cancelados ÷ agendamentos do período",
      icon: XCircle,
      value: formatPercent(data.cancelRate * 100),
      variation: variation(data.cancelRate, prev.cancelRate, "points", false),
    },
    {
      key: "noshow-rate",
      label: "Taxa de falta",
      hint: "faltas ÷ agendamentos do período",
      icon: UserMinus,
      value: formatPercent(data.noShowRate * 100),
      variation: variation(data.noShowRate, prev.noShowRate, "points", false),
    },
    {
      key: "occupancy",
      label: "Taxa de ocupação da agenda",
      hint: "minutos ocupados ÷ expediente disponível",
      icon: Gauge,
      value: formatPercent(data.occupancyRate * 100),
      variation: variation(data.occupancyRate, prev.occupancyRate, "points", true),
    },
  ];

  // ---- Faturamento por dia ----
  const hasDaily = data.daily.some((d) => d.count > 0);
  const maxDaily = Math.max(1, ...data.daily.map((d) => d.revenue));

  // ---- Rosca por status ----
  const CIRC = 2 * Math.PI * 42;
  let cum = 0;
  const donutSegments = STATUS_ORDER.filter((s) => counts[s] > 0).map((s) => {
    const len = (counts[s] / total) * CIRC;
    const seg = { status: s, len, cum };
    cum += len;
    return seg;
  });

  const csvHref = `/api/admin/export?preset=${resolved.preset}&from=${resolved.current.from}&to=${resolved.current.to}`;

  return (
    <>
      <PageHeader
        title="Relatórios"
        description="Faturamento, perdas e desempenho da agenda por período."
        actions={
          <a href={csvHref} className="btn btn-ghost-dark !py-3">
            <Download size={14} /> Exportar CSV
          </a>
        }
      />

      {/* Filtro de período */}
      <div className="mb-6 rounded-lg border border-ink/8 bg-white p-4">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            {PERIOD_PRESETS.map((preset) => {
              const active = resolved.preset === preset.value;
              const href =
                preset.value === "custom"
                  ? `/admin/relatorios?preset=custom&from=${resolved.current.from}&to=${resolved.current.to}`
                  : `/admin/relatorios?preset=${preset.value}`;
              return (
                <Link
                  key={preset.value}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={
                    active
                      ? "rounded-md bg-ink px-4 py-2.5 text-[0.65rem] font-bold uppercase tracking-[0.12em] text-bronze"
                      : "rounded-md border border-ink/15 px-4 py-2.5 text-[0.65rem] font-bold uppercase tracking-[0.12em] text-ink/70 transition-colors hover:border-bronze-deep hover:text-bronze-deep"
                  }
                >
                  {preset.label}
                </Link>
              );
            })}
          </div>

          <form
            method="get"
            // `key` força a remontagem ao trocar de preset: os campos
            // acompanham o período aplicado (não ficam com datas antigas).
            key={`${resolved.preset}:${resolved.current.from}:${resolved.current.to}`}
            className="flex flex-wrap items-end gap-3 border-t border-ink/8 pt-4 xl:border-l xl:border-t-0 xl:pl-6 xl:pt-0"
          >
            <input type="hidden" name="preset" value="custom" />
            <div>
              <label className="label !text-ink/60" htmlFor="r-from">
                Data inicial
              </label>
              <input
                id="r-from"
                type="date"
                name="from"
                defaultValue={resolved.current.from}
                className="field field-light w-auto !py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="label !text-ink/60" htmlFor="r-to">
                Data final
              </label>
              <input
                id="r-to"
                type="date"
                name="to"
                defaultValue={resolved.current.to}
                className="field field-light w-auto !py-2.5 text-sm"
              />
            </div>
            <button type="submit" className="btn btn-ghost-dark !py-2.5">
              Aplicar
            </button>
          </form>
        </div>
      </div>

      {/* Resumo do período */}
      <p className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink/55">
        <CalendarRange size={14} className="text-bronze-deep" />
        <span className="font-semibold text-ink/70">{resolved.label}:</span>
        {formatDateBR(resolved.current.from)} a{" "}
        {formatDateBR(resolved.current.to)}
        <span className="text-ink/35">·</span>
        comparado a{" "}
        <span className="font-semibold text-ink/70">
          {resolved.previousLabel}
        </span>
        : {formatDateBR(resolved.previous.from)} a{" "}
        {formatDateBR(resolved.previous.to)}
      </p>

      {/* Transparência: lote de apresentação presente no período filtrado */}
      {data.demoCount > 0 && (
        <p className="mb-6 flex w-fit items-center gap-2 rounded-md border border-bronze/40 bg-bronze/8 px-3.5 py-2 text-[0.66rem] font-semibold text-bronze-deep">
          <Sparkles size={13} className="shrink-0" />
          Inclui dados demonstrativos desta apresentação.
        </p>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        {kpis.map((kpi) => (
          <KpiCard key={kpi.key} kpi={kpi} previousLabel={resolved.previousLabel} />
        ))}
      </div>

      <p className="mb-8 mt-3 text-[0.66rem] leading-relaxed text-ink/45">
        Valores são estimativas baseadas nos serviços agendados e concluídos —
        não substituem o controle financeiro/caixa da barbearia e não incluem
        produtos, gorjetas, descontos ou taxas.
      </p>

      {/* Faturamento por dia */}
      <Panel
        title="Faturamento realizado por dia"
        hint="Soma dos serviços concluídos em cada dia do período"
        className="mb-6"
      >
        {hasDaily ? (
          <>
            <div className="mb-2 flex items-center justify-between text-[0.62rem] text-ink/45">
              <span>R$ 0</span>
              <span>teto: {formatBRL(maxDaily)}</span>
            </div>
            <div className="overflow-x-auto pb-1">
              <div
                className="flex h-44 items-end gap-[3px]"
                style={{
                  minWidth: `${Math.max(data.daily.length * 12, 240)}px`,
                }}
              >
                {data.daily.map((pt) => (
                  <div
                    key={pt.date}
                    className="min-w-[4px] flex-1 rounded-t-[3px] bg-bronze/80 transition-colors hover:bg-bronze"
                    style={{
                      height:
                        pt.revenue > 0
                          ? `${Math.max(4, (pt.revenue / maxDaily) * 100)}%`
                          : "0%",
                    }}
                    title={`${formatShortDate(pt.date)} — ${formatBRL(pt.revenue)} · ${pt.count} concluído(s)`}
                  />
                ))}
              </div>
            </div>
            <div className="mt-2 flex justify-between text-[0.6rem] text-ink/45">
              <span>{formatShortDate(data.daily[0].date)}</span>
              <span>
                {formatShortDate(data.daily[Math.floor(data.daily.length / 2)].date)}
              </span>
              <span>{formatShortDate(data.daily[data.daily.length - 1].date)}</span>
            </div>
          </>
        ) : (
          <Empty message="Nenhum serviço concluído neste período — sem faturamento realizado para exibir." />
        )}
      </Panel>

      {/* Rosca + Serviços */}
      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel title="Agendamentos por status" hint={`${total} agendamento(s) no período`}>
          {total > 0 ? (
            <div className="flex flex-col items-center gap-6 sm:flex-row">
              <div className="relative shrink-0">
                <svg viewBox="0 0 100 100" className="h-40 w-40 -rotate-90">
                  <circle
                    cx="50"
                    cy="50"
                    r="42"
                    fill="none"
                    stroke="#eceae9"
                    strokeWidth="13"
                  />
                  {donutSegments.map((seg) => (
                    <circle
                      key={seg.status}
                      cx="50"
                      cy="50"
                      r="42"
                      fill="none"
                      stroke={STATUS_COLOR[seg.status]}
                      strokeWidth="13"
                      strokeDasharray={`${seg.len} ${CIRC}`}
                      strokeDashoffset={-seg.cum}
                    />
                  ))}
                </svg>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="display-title text-2xl text-ink">{total}</span>
                  <span className="text-[0.55rem] uppercase tracking-[0.14em] text-ink/45">
                    agendamentos
                  </span>
                </div>
              </div>
              <ul className="w-full space-y-2.5">
                {STATUS_ORDER.map((s) => (
                  <li key={s} className="flex items-center gap-2 text-xs">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: STATUS_COLOR[s] }}
                    />
                    <span className="flex-1 text-ink/70">
                      {APPOINTMENT_STATUS_LABEL[s]}
                    </span>
                    <span className="font-bold text-ink">{counts[s]}</span>
                    <span className="w-16 text-right text-ink/45">
                      {formatPercent(total ? (counts[s] / total) * 100 : 0)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <Empty message="Nenhum agendamento no período selecionado." />
          )}
        </Panel>

        <Panel
          title="Serviços mais vendidos"
          hint="Base: atendimentos concluídos no período"
        >
          {data.services.length > 0 ? (
            <ol className="space-y-4">
              {data.services.map((s, i) => (
                <li key={s.name}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm font-semibold text-ink">
                      <span className="mr-2 font-bold text-bronze-deep">
                        {i + 1}.
                      </span>
                      {s.name}
                    </span>
                    <span className="shrink-0 text-sm font-bold text-ink">
                      {formatBRL(s.revenue)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink/8">
                    <div
                      className="h-full rounded-full bg-bronze"
                      style={{ width: `${Math.max(2, s.share * 100)}%` }}
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-[0.64rem] text-ink/50">
                    <span>{s.count} atendimento(s)</span>
                    <span>{formatPercent(s.share * 100)} do faturamento</span>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <Empty message="Nenhum serviço concluído no período selecionado." />
          )}
        </Panel>
      </div>

      {/* Mapa de calor */}
      <Panel
        title="Horários de pico"
        hint="Agendamentos não cancelados por dia da semana e hora — células claras indicam horários ociosos"
        className="mb-6"
      >
        {data.heatmap.max > 0 ? (
          <>
            <div className="overflow-x-auto pb-1">
              <div className="min-w-[520px]">
                <div
                  className="grid"
                  style={{
                    gridTemplateColumns: `56px repeat(${data.heatmap.hours.length}, minmax(0, 1fr))`,
                  }}
                >
                  <span />
                  {data.heatmap.hours.map((h) => (
                    <span
                      key={h}
                      className="pb-1 text-center text-[0.55rem] text-ink/45"
                    >
                      {h}h
                    </span>
                  ))}
                  {data.heatmap.weekdays.map((wd, wi) => (
                    <Fragment key={wd}>
                      <span className="flex items-center pr-2 text-[0.6rem] text-ink/55">
                        {WEEKDAY_SHORT[wd]}
                      </span>
                      {data.heatmap.hours.map((h, hi) => {
                        const v = data.heatmap.cells[wi][hi];
                        const alpha =
                          v === 0 ? 0.05 : 0.2 + 0.8 * (v / data.heatmap.max);
                        return (
                          <span
                            key={h}
                            className="m-px flex h-7 items-center justify-center rounded-[3px] text-[0.55rem] font-bold"
                            style={{
                              backgroundColor: `rgba(198, 161, 100, ${alpha})`,
                              color:
                                v > 0 && alpha >= 0.55
                                  ? "#ffffff"
                                  : "rgba(10, 10, 11, 0.45)",
                            }}
                            title={`${WEEKDAY_FULL[wd]} às ${String(h).padStart(2, "0")}:00 — ${v} agendamento(s)`}
                          >
                            {v > 0 ? v : ""}
                          </span>
                        );
                      })}
                    </Fragment>
                  ))}
                </div>
              </div>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 text-[0.6rem] text-ink/45">
              <span>menos</span>
              {[0.05, 0.3, 0.55, 0.8, 1].map((a) => (
                <span
                  key={a}
                  className="h-3 w-6 rounded-[2px]"
                  style={{ backgroundColor: `rgba(198, 161, 100, ${a})` }}
                />
              ))}
              <span>mais</span>
            </div>
          </>
        ) : (
          <Empty message="Nenhum agendamento no período — todos os horários estão ociosos." />
        )}
      </Panel>

      {/* Tabelas */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel
          title="Top clientes por valor gasto"
          hint="Atendimentos concluídos no período"
        >
          {data.topClients.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-ink/8 text-[0.6rem] uppercase tracking-[0.12em] text-ink/45">
                    <th className="pb-2 pr-3 font-bold">#</th>
                    <th className="pb-2 pr-3 font-bold">Cliente</th>
                    <th className="pb-2 pr-3 text-right font-bold">Visitas</th>
                    <th className="pb-2 text-right font-bold">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink/6">
                  {data.topClients.slice(0, 10).map((c, i) => (
                    <tr key={c.phone || c.name}>
                      <td className="py-2.5 pr-3 font-bold text-bronze-deep">
                        {i + 1}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className="block font-semibold text-ink">
                          {c.name}
                        </span>
                        {c.phone && (
                          <span className="block text-[0.64rem] text-ink/45">
                            {formatPhoneBR(c.phone)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-right text-ink/70">
                        {c.visits}
                      </td>
                      <td className="py-2.5 text-right font-bold text-ink">
                        {formatBRL(c.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty message="Nenhum atendimento concluído no período." />
          )}
        </Panel>

        <Panel
          title="Cancelamentos e faltas recentes"
          hint="Chame o cliente pelo WhatsApp para reagendar"
        >
          {data.losses.length > 0 ? (
            <ul className="space-y-3">
              {data.losses.slice(0, 15).map((a) => {
                const msg = `Olá ${a.client_name_snapshot}, tudo bem? Seu agendamento de ${a.service_name_snapshot} (${formatShortDate(a.appointment_date)} às ${a.start_time}) ${a.status === "cancelled" ? "foi cancelado" : "não pôde ser atendido"}. Podemos remarcar?`;
                return (
                  <li
                    key={a.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ink/8 bg-cream/60 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
                        {a.client_name_snapshot}
                        <span
                          className={`rounded-full px-2 py-0.5 text-[0.55rem] font-bold uppercase tracking-[0.1em] ${
                            a.status === "cancelled"
                              ? "bg-neutral-200 text-neutral-600"
                              : "bg-red-100 text-red-700"
                          }`}
                        >
                          {APPOINTMENT_STATUS_LABEL[a.status]}
                        </span>
                      </p>
                      <p className="mt-0.5 text-xs text-ink/55">
                        {a.service_name_snapshot} ·{" "}
                        {formatShortDate(a.appointment_date)} às {a.start_time} ·
                        perdido {formatBRL(a.service_price_snapshot)}
                      </p>
                    </div>
                    <a
                      href={whatsappLink(a.client_phone_snapshot, msg)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-2 text-[0.6rem] font-bold uppercase tracking-[0.1em] text-white transition-colors hover:bg-emerald-700"
                    >
                      <MessageCircle size={12} /> WhatsApp
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty message="Nenhum cancelamento ou falta neste período." />
          )}
        </Panel>
      </div>

      {/* Metodologia */}
      <div className="mt-8 rounded-lg border border-ink/8 bg-cream/60 p-5 text-xs leading-relaxed text-ink/55">
        <p className="mb-2 font-bold uppercase tracking-[0.14em] text-ink/70">
          Como os números são calculados
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Faturamento realizado = serviços concluídos pelo{" "}
            <strong>preço registrado no agendamento</strong> — alterar o preço do
            serviço depois não muda períodos anteriores.
          </li>
          <li>
            Faturamento previsto = agendamentos confirmados/pendentes com data
            futura dentro do período.
          </li>
          <li>
            Remarcação edita o mesmo agendamento (não é cancelar + criar) e por
            isso não conta como valor perdido.
          </li>
          <li>
            Taxa de ocupação = minutos de agendamentos não cancelados ÷ minutos
            de expediente do período, já descontando pausas e bloqueios.
          </li>
        </ul>
      </div>
    </>
  );
}
