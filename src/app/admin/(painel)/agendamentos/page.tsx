import Link from "next/link";
import { Pencil, Phone, Search, Trash2 } from "lucide-react";
import PageHeader from "@/components/admin/PageHeader";
import { FlashMessages, getFlash } from "@/components/admin/Flash";
import DangerForm from "@/components/admin/DangerForm";
import ManualAppointmentForm from "@/components/admin/ManualAppointmentForm";
import EditAppointmentForm from "@/components/admin/EditAppointmentForm";
import {
  changeAppointmentStatus,
  removeAppointment,
} from "@/lib/actions/appointments";
import { getAppointment, listAppointments, listServices, listBlocks, countAppointments } from "@/lib/queries";
import { formatBRL, formatPhoneBR } from "@/lib/format";
import { blockReasonFor } from "@/lib/booking/availability";
import { getBookingConfig } from "@/lib/booking";
import {
  resolveAppointmentsFilter,
  describeFilter,
  emptyStateMessage,
} from "@/lib/appointments-view";
import { APPOINTMENT_STATUS_LABEL, type AppointmentStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const STATUS_BADGE: Record<AppointmentStatus, string> = {
  pending: "bg-amber-100 text-amber-700",
  confirmed: "bg-emerald-100 text-emerald-700",
  completed: "bg-sky-100 text-sky-700",
  cancelled: "bg-neutral-200 text-neutral-600",
  no_show: "bg-red-100 text-red-700",
};

export default async function AppointmentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    from?: string;
    to?: string;
    status?: string;
    q?: string;
    editar?: string;
    err?: string;
    ok?: string;
  }>;
}) {
  const p = await searchParams;
  const { err, ok } = getFlash(p);
  const services = listServices(true);

  // Padrão da tela: de HOJE até o fim da janela máxima de agendamento —
  // os próximos agendamentos aparecem sem preencher "Até" (nada é escondido
  // dentro do horizonte configurado). Ver src/lib/appointments-view.ts.
  const filter = resolveAppointmentsFilter(p, {
    maxDays: getBookingConfig().maxDays,
  });

  let appointments = listAppointments({
    from: filter.from,
    to: filter.to ?? undefined,
    status: (filter.status || undefined) as AppointmentStatus | undefined,
    limit: 300,
  });
  if (filter.q) {
    const q = filter.q.toLowerCase();
    appointments = appointments.filter(
      (a) =>
        a.client_name_snapshot.toLowerCase().includes(q) ||
        a.client_phone_snapshot.includes(q) ||
        a.service_name_snapshot.toLowerCase().includes(q)
    );
  }
  const totalRegistered = countAppointments();
  const blocks = listBlocks();

  const editing = p.editar ? getAppointment(Number(p.editar)) : null;

  return (
    <>
      <PageHeader
        title="Gestão de agendamentos"
        description="Consulte, crie, edite e altere o status das reservas."
      />

      <FlashMessages err={err} ok={ok} />

      {editing ? (
        <div className="mb-8">
          <EditAppointmentForm appointment={editing} services={services.filter((s) => s.is_active || s.id === editing.service_id)} />
        </div>
      ) : (
        <div className="mb-8">
          <ManualAppointmentForm services={services.filter((s) => s.is_active)} />
        </div>
      )}

      {/* Filtros */}
      <form
        method="get"
        className="mb-6 flex flex-wrap items-end gap-3 rounded-lg border border-ink/8 bg-white p-4"
      >
        <div>
          <label className="label !text-ink/60" htmlFor="f-from">
            De
          </label>
          <input
            id="f-from"
            type="date"
            name="from"
            defaultValue={filter.from}
            className="field field-light w-auto !py-2.5 text-sm"
          />
        </div>
        <div>
          <label className="label !text-ink/60" htmlFor="f-to">
            Até
          </label>
          <input
            id="f-to"
            type="date"
            name="to"
            defaultValue={filter.to ?? ""}
            className="field field-light w-auto !py-2.5 text-sm"
          />
        </div>
        <div>
          <label className="label !text-ink/60" htmlFor="f-status">
            Status
          </label>
          <select
            id="f-status"
            name="status"
            defaultValue={filter.status}
            className="field field-light w-auto !py-2.5 text-sm"
          >
            <option value="">Todos</option>
            {Object.entries(APPOINTMENT_STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-52 flex-1">
          <label className="label !text-ink/60" htmlFor="f-q">
            Buscar cliente / telefone
          </label>
          <input
            id="f-q"
            name="q"
            defaultValue={filter.q}
            placeholder="Nome ou telefone"
            className="field field-light !py-2.5 text-sm"
          />
        </div>
        <button type="submit" className="btn btn-ghost-dark !py-3">
          <Search size={14} /> Filtrar
        </button>
      </form>

      {/* Filtro aplicado + contagem + caminho de volta ao padrão */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-cream px-4 py-3">
        <p className="text-xs text-ink/60">
          <span className="font-semibold text-ink/70">Filtro aplicado:</span>{" "}
          {describeFilter(filter)} ·{" "}
          <span className="font-semibold text-ink/70">
            {appointments.length} registro
            {appointments.length === 1 ? "" : "s"}
          </span>
        </p>
        <Link
          href="/admin/agendamentos"
          className="text-xs font-bold uppercase tracking-[0.1em] text-bronze-deep hover:text-bronze"
        >
          Limpar filtros
        </Link>
      </div>

      {/* Lista */}
      <div className="overflow-hidden rounded-lg border border-ink/8 bg-white">
        {appointments.length === 0 ? (
          <p className="px-6 py-14 text-center text-sm text-ink/55">
            {emptyStateMessage(totalRegistered, appointments.length)}
          </p>
        ) : (
          <ul className="divide-y divide-ink/6">
            {appointments.map((a) => {
              // Conflito com bloqueio (feriado/folga) para o dono decidir:
              // nada é apagado ou movido automaticamente.
              const conflict =
                a.status === "pending" || a.status === "confirmed"
                  ? blockReasonFor(
                      a.appointment_date,
                      a.start_time,
                      a.end_time,
                      blocks
                    )
                  : null;
              return (
              <li key={a.id} className="px-5 py-4">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex flex-wrap items-center gap-4">
                    <span className="display-title w-28 text-lg text-bronze-deep">
                      {a.appointment_date.split("-").reverse().slice(0, 2).join("/")}{" "}
                      {a.start_time}
                    </span>
                    <span>
                      <span className="flex flex-wrap items-center gap-2 text-sm font-bold text-ink">
                        {a.client_name_snapshot}
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[0.56rem] font-bold uppercase tracking-[0.1em] ${STATUS_BADGE[a.status]}`}
                        >
                          {APPOINTMENT_STATUS_LABEL[a.status]}
                        </span>
                        {conflict && (
                          <span
                            className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[0.56rem] font-bold uppercase tracking-[0.1em] text-amber-700"
                            title="Dia/horário bloqueado no painel — decida se remarca ou cancela. Nada é alterado automaticamente."
                          >
                            Conflito: {conflict}
                          </span>
                        )}
                      </span>
                      <span className="mt-1 block text-xs text-ink/60">
                        {a.service_name_snapshot} · {a.service_duration_snapshot} min ·{" "}
                        {formatBRL(a.service_price_snapshot)}
                      </span>
                      <a
                        href={`tel:${a.client_phone_snapshot.replace(/\D/g, "")}`}
                        className="mt-1 flex items-center gap-1.5 text-xs text-ink/55 hover:text-bronze-deep"
                      >
                        <Phone size={12} /> {formatPhoneBR(a.client_phone_snapshot)}
                      </a>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {a.status === "pending" && (
                      <DangerForm
                        action={changeAppointmentStatus}
                        confirmMessage="Confirmar este agendamento?"
                      >
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="status" value="confirmed" />
                        <button className="rounded-md bg-emerald-600 px-3 py-2 text-[0.6rem] font-bold uppercase tracking-[0.1em] text-white hover:bg-emerald-700">
                          Confirmar
                        </button>
                      </DangerForm>
                    )}
                    {(a.status === "pending" || a.status === "confirmed") && (
                      <DangerForm
                        action={changeAppointmentStatus}
                        confirmMessage="Marcar como concluído?"
                      >
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="status" value="completed" />
                        <button className="rounded-md bg-sky-600 px-3 py-2 text-[0.6rem] font-bold uppercase tracking-[0.1em] text-white hover:bg-sky-700">
                          Concluir
                        </button>
                      </DangerForm>
                    )}
                    {(a.status === "pending" || a.status === "confirmed") && (
                      <DangerForm
                        action={changeAppointmentStatus}
                        confirmMessage="Marcar como falta (cliente não compareceu)?"
                      >
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="status" value="no_show" />
                        <button className="rounded-md bg-red-600 px-3 py-2 text-[0.6rem] font-bold uppercase tracking-[0.1em] text-white hover:bg-red-700">
                          Falta
                        </button>
                      </DangerForm>
                    )}
                    {a.status !== "cancelled" && a.status !== "completed" && (
                      <DangerForm
                        action={changeAppointmentStatus}
                        confirmMessage="Cancelar este agendamento? O horário será liberado."
                      >
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="status" value="cancelled" />
                        <button className="rounded-md border border-ink/15 px-3 py-2 text-[0.6rem] font-bold uppercase tracking-[0.1em] text-ink/70 hover:border-red-400 hover:text-red-600">
                          Cancelar
                        </button>
                      </DangerForm>
                    )}
                    <Link
                      href={`/admin/agendamentos?editar=${a.id}&from=${filter.from}${filter.to ? `&to=${filter.to}` : ""}`}
                      className="flex items-center gap-1.5 rounded-md border border-ink/15 px-3 py-2 text-[0.6rem] font-bold uppercase tracking-[0.1em] text-ink/70 hover:border-bronze-deep hover:text-bronze-deep"
                    >
                      <Pencil size={12} /> Editar
                    </Link>
                    <DangerForm
                      action={removeAppointment}
                      confirmMessage={`Excluir definitivamente o agendamento de ${a.client_name_snapshot}?`}
                    >
                      <input type="hidden" name="id" value={a.id} />
                      <button
                        aria-label="Excluir agendamento"
                        className="flex items-center gap-1.5 rounded-md border border-ink/15 px-3 py-2 text-[0.6rem] font-bold uppercase tracking-[0.1em] text-ink/55 hover:border-red-400 hover:text-red-600"
                      >
                        <Trash2 size={12} />
                      </button>
                    </DangerForm>
                  </div>
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </div>

      <p className="mt-4 text-xs text-ink/50">
        Agendamentos cancelados liberam o horário automaticamente.
      </p>
    </>
  );
}
