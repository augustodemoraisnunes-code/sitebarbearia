import { NextResponse } from "next/server";
import { getCurrentAdmin } from "@/lib/auth";
import { buildReport, resolvePeriod } from "@/lib/reports";
import { formatDateBR } from "@/lib/format";
import { APPOINTMENT_STATUS_LABEL } from "@/lib/types";

export const dynamic = "force-dynamic";

/** Escapa um campo CSV (delimitador ";", decimal "," — padrão pt-BR). */
function esc(value: string | number): string {
  const s = String(value);
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Número no formato decimal pt-BR para planilhas. */
function num(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

function pct(value: number): string {
  return (value * 100).toFixed(1).replace(".", ",");
}

/**
 * GET /api/admin/export — exporta o relatório do período em CSV.
 * Autenticado como as demais rotas do painel (cookie de sessão).
 */
export async function GET(request: Request) {
  const admin = await getCurrentAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const resolved = resolvePeriod(
      searchParams.get("preset"),
      searchParams.get("from"),
      searchParams.get("to")
    );
    const data = buildReport(resolved.current);

    const rows: string[][] = [];
    rows.push(["Relatório — Casa Navalha"]);
    rows.push([
      "Período",
      formatDateBR(resolved.current.from),
      "a",
      formatDateBR(resolved.current.to),
    ]);
    rows.push([]);

    rows.push(["Indicador", "Valor"]);
    rows.push(["Faturamento realizado", num(data.revenueRealized)]);
    rows.push(["Faturamento previsto", num(data.revenuePending)]);
    rows.push(["Perdido em cancelamentos", num(data.lostCancelled)]);
    rows.push(["Perdido em faltas", num(data.lostNoShow)]);
    rows.push(["Ticket médio", num(data.ticketAvg)]);
    rows.push(["Atendimentos concluídos", String(data.completedCount)]);
    rows.push(["Taxa de cancelamento (%)", pct(data.cancelRate)]);
    rows.push(["Taxa de falta (%)", pct(data.noShowRate)]);
    rows.push([
      "Taxa de ocupação (%)",
      pct(Math.min(1, data.occupancyRate)),
    ]);
    rows.push(["Agendamentos no período", String(data.total)]);
    rows.push([]);

    rows.push(["Status", "Quantidade"]);
    Object.entries(APPOINTMENT_STATUS_LABEL).forEach(([status, label]) => {
      rows.push([
        label,
        String(data.counts[status as keyof typeof data.counts] ?? 0),
      ]);
    });
    rows.push([]);

    rows.push(["Data", "Faturamento realizado", "Concluídos"]);
    data.daily.forEach((d) => {
      rows.push([d.date, num(d.revenue), String(d.count)]);
    });
    rows.push([]);

    rows.push([
      "Serviço",
      "Concluídos",
      "Faturamento",
      "Participação (%)",
    ]);
    data.services.forEach((s) => {
      rows.push([
        s.name,
        String(s.count),
        num(s.revenue),
        pct(s.share),
      ]);
    });
    rows.push([]);

    rows.push(["Cliente", "Telefone", "Visitas", "Total gasto"]);
    data.topClients.forEach((c) => {
      rows.push([c.name, c.phone, String(c.visits), num(c.total)]);
    });
    rows.push([]);

    rows.push([
      "Data",
      "Hora",
      "Cliente",
      "Telefone",
      "Serviço",
      "Status",
      "Valor perdido",
    ]);
    data.losses.forEach((a) => {
      rows.push([
        a.appointment_date,
        a.start_time,
        a.client_name_snapshot,
        a.client_phone_snapshot,
        a.service_name_snapshot,
        APPOINTMENT_STATUS_LABEL[a.status],
        num(a.service_price_snapshot),
      ]);
    });

    const csv = rows.map((r) => r.map(esc).join(";")).join("\r\n");
    // BOM para o Excel reconhecer UTF-8.
    const body = `\uFEFF${csv}`;

    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="relatorios-casa-navalha-${resolved.current.from}_${resolved.current.to}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Não foi possível gerar o CSV." },
      { status: 500 }
    );
  }
}
