import type { Prisma } from '@prisma/client';

export interface AlertDto {
  id: string;
  type: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  status: 'ACTIVE' | 'ACKNOWLEDGED' | 'RESOLVED';
  animalId: string | null;
  animalName: string | null;
  penName: string | null;
  message: string;
  lat: number | null;
  lng: number | null;
  createdAt: string;
  isRead: boolean;
  /** Alert of a demo (simulated) animal. */
  isDemo: boolean;
  /** Additive. Base alerts only: the base's name and when it was last heard (null for any other alert, an unknown or foreign base). */
  gatewayName: string | null;
  gatewayLastSeenAt: string | null;
}

/** Prisma include that `toAlertDto` needs. */
export const ALERT_INCLUDE: Prisma.AlertInclude = {
  animal: { select: { id: true, name: true, activeGeofence: { select: { name: true } } } },
  gateway: { select: { id: true, farmId: true, name: true, lastHeartbeatAt: true } },
};

export function toAlertDto(a: any): AlertDto {
  // A base of another farm is never named (the link is written by this server with the alert's own farm; this is the second lock).
  const gw = a.gateway && a.gateway.farmId === a.farmId ? a.gateway : null;
  return {
    id: a.id,
    type: a.type,
    severity: a.severity,
    status: a.status,
    animalId: a.animalId ?? null,
    animalName: a.animal?.name ?? null,
    penName: a.animal?.activeGeofence?.name ?? null,
    message: a.message,
    lat: a.latitude ?? null,
    lng: a.longitude ?? null,
    createdAt: a.createdAt.toISOString(),
    isRead: a.isRead ?? false,
    isDemo: a.isDemo ?? false,
    gatewayName: gw?.name ?? null,
    gatewayLastSeenAt: gw?.lastHeartbeatAt ? new Date(gw.lastHeartbeatAt).toISOString() : null,
  };
}
