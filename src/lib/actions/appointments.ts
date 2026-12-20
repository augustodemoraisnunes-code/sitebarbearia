"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin-guard";
import { buildAvailabilityParams } from "@/lib/booking";
import { getAvailableSlots, dayBlockReason } from "@/lib/booking/availability";
import { actionError, actionOk } from "@/lib/feedback";
import {
  deleteAppointment,
  getAppointment,
  getService,
  insertAppointment,
  listAppointments,
  updateAppointment,
  updateAppointmentStatus,
  upsertClient,
} from "@/lib/queries";
import type { AppointmentStatus } from "@/lib/types";
import { getDb } from "@/lib/db";
import { runMutation } from "@/lib/storage";

function refresh() {
  revalidatePath("/admin");
  revalidatePath("/");
}

export async function createManualAppointment(formData: FormData) {
  await requireAdmin();

  const serviceId = Number(formData.get("service_id"));
  const date = String(formData.get("date") ?? "");
  const start = String(formData.get("start_time") ?? "");
  const name = String(formData.get("client_name") ?? "").trim();
  const phone = String(formData.get("client_phone") ?? "").trim();
  const notes = String(formData.get("notes") ?? "");
  const status = String(formData.get("status") ?? "confirmed") as AppointmentStatus;

  // Validação e escrita dentro da mesma mutação: o estado é sincronizado
  // antes de validar e persistido logo depois, evitando duplicidades.
  await runMutation(() => {
    const service = getService(serviceId);
    if (!service) actionError("/admin/agendamentos", "Serviço inválido.");

    const [h, m] = start.split(":").map(Number);
    const endMin = h * 60 + m + service.duration_minutes;
    const end = `${String(Math.floor(endMin / 60)).padStart(2, "0")}:${String(
      endMin % 60
    ).padStart(2, "0")}`;

    const params = buildAvailabilityParams(date, service.duration_minutes);
    const blocked = dayBlockReason(params);
    if (blocked) {
      actionError(
        "/admin/agendamentos",
        blocked === "Bloqueio"
          ? "Este dia está bloqueado e não recebe agendamentos."
          : `Este dia está bloqueado (${blocked}) e não recebe agendamentos.`
      );
    }
    const slots = getAvailableSlots(params);
    if (!slots.includes(start)) {
      actionError("/admin/agendamentos", "Horário indisponível para este serviço.");
    }

    const db = getDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      const client = upsertClient(name, phone);
      insertAppointment({
        client_id: client.id,
        service_id: service.id,
        client_name: name,
        client_phone: phone,
        service_name: service.name,
        service_price: service.price,
        service_duration: service.duration_minutes,
        date,
        start_time: start,
        end_time: end,
        status: status === "pending" ? "pending" : "confirmed",
        notes,
        source: "painel",
      });
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  });

  refresh();
  actionOk("/admin/agendamentos", "Agendamento criado com sucesso.");
}

export async function changeAppointmentStatus(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const status = String(formData.get("status")) as AppointmentStatus;
  const allowed: AppointmentStatus[] = [
    "pending",
    "confirmed",
    "completed",
    "cancelled",
    "no_show",
  ];
  if (!allowed.includes(status)) actionError("/admin/agendamentos", "Status inválido.");
  await runMutation(() => updateAppointmentStatus(id, status));
  refresh();
}

export async function editAppointment(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const date = String(formData.get("date") ?? "");
  const start = String(formData.get("start_time") ?? "");
  const name = String(formData.get("client_name") ?? "").trim();
  const phone = String(formData.get("client_phone") ?? "").trim();
  const notes = String(formData.get("notes") ?? "");
  const serviceId = Number(formData.get("service_id") || 0);

  // Validação contra o estado sincronizado e escrita na mesma mutação.
  await runMutation(() => {
    const current = getAppointment(id);
    if (!current) actionError("/admin/agendamentos", "Agendamento não encontrado.");

    const finalDate = date || current.appointment_date;
    const finalStart = start || current.start_time;
    const finalName = (name || current.client_name_snapshot).trim();
    const finalPhone = (phone || current.client_phone_snapshot).trim();
    const finalNotes = notes || current.notes;
    const finalServiceId = serviceId || current.service_id || 0;

    const service = getService(finalServiceId);
    const duration = service?.duration_minutes ?? current.service_duration_snapshot;

    const [h, m] = finalStart.split(":").map(Number);
    const endMin = h * 60 + m + duration;
    const end = `${String(Math.floor(endMin / 60)).padStart(2, "0")}:${String(
      endMin % 60
    ).padStart(2, "0")}`;

    // Valida disponibilidade ignorando o próprio agendamento
    const params = buildAvailabilityParams(finalDate, duration);
    const others = (params.appointments ?? []).filter((a) => a.id !== id);
    const slots = getAvailableSlots({
      ...params,
      appointments: others,
    });
    if (!slots.includes(finalStart)) {
      actionError("/admin/agendamentos", "Horário indisponível.");
    }

    updateAppointment(id, {
      client_name: finalName,
      client_phone: finalPhone,
      date: finalDate,
      start_time: finalStart,
      end_time: end,
      notes: finalNotes,
      service_name: service?.name ?? current.service_name_snapshot,
      service_price: service?.price ?? current.service_price_snapshot,
      service_duration: duration,
    });
  });

  refresh();
  actionOk("/admin/agendamentos", "Agendamento atualizado.");
}

export async function removeAppointment(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  await runMutation(() => deleteAppointment(id));
  refresh();
  actionOk("/admin/agendamentos", "Agendamento removido.");
}

export async function listAppointmentsBetween(from: string, to: string) {
  await requireAdmin();
  return listAppointments({ from, to });
}
