import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** The only radio command of lora-protocol v1 (01 SET_POLL_SECONDS). Sound / vibration tests have no radio id. */
export const LORA_COMMAND_SET_POLL = 'SET_POLL_SECONDS';
export const MAX_CMD_SEQ = 0xffffffff;
/** TTL of a radio command: max(300 s, 3 x the interval last issued to the collar). */
export const LORA_COMMAND_MIN_TTL_SEC = 300;

export type CommandState = 'QUEUED' | 'SENT' | 'EXECUTED' | 'EXPIRED' | 'CANCELLED' | 'REJECTED';
/** CMD_ACK status 1..3 (esp/core/qc_lora.h CmdAckStatus) as the public reason of a REJECTED command. */
export type CommandRejectReason = 'INVALID_ARGUMENT' | 'UNKNOWN_COMMAND' | 'EXPIRED';
export const COMMAND_REJECT_REASONS: Record<number, CommandRejectReason> = { 1: 'INVALID_ARGUMENT', 2: 'UNKNOWN_COMMAND', 3: 'EXPIRED' };

/** Public state of a stored command (DB status PENDING = QUEUED). */
export function commandState(row: { status?: string | null }): CommandState {
  switch (row.status) {
    case 'SENT': return 'SENT';
    case 'EXECUTED': return 'EXECUTED';
    case 'EXPIRED': return 'EXPIRED';
    case 'REJECTED': return 'REJECTED';
    case 'CANCELLED': return 'CANCELLED';
    default: return 'QUEUED';
  }
}

const iso = (d: any) => (d ? new Date(d).toISOString() : null);

export interface CommandView {
  commandId: string;
  type: string;
  state: CommandState;
  /** LORA = a radio command with a cmdSeq; WIFI = the direct-reply command (EXECUTED means "delivered", no ack channel). */
  transport: 'LORA' | 'WIFI';
  seq: number | null;
  argument: number | null;
  createdAt: string;
  sentAt: string | null;
  ackedAt: string | null;
  expiresAt: string | null;
  /** Additive, only for state REJECTED: why the collar refused it (the command is terminal and was not applied). */
  rejectReason?: CommandRejectReason;
}

export function toCommandView(row: any): CommandView {
  const lora = row.seq !== null && row.seq !== undefined;
  const seconds = (row.payload as any)?.seconds;
  const rejectReason = row.status === 'REJECTED' ? COMMAND_REJECT_REASONS[Number((row.payload as any)?.rejectCode)] : undefined;
  return {
    commandId: row.id,
    type: row.command,
    state: commandState(row),
    transport: lora ? 'LORA' : 'WIFI',
    seq: lora ? Number(row.seq) : null,
    argument: typeof seconds === 'number' ? seconds : null,
    createdAt: iso(row.createdAt) as string,
    sentAt: iso(lora ? row.sentAt : row.deliveredAt),
    ackedAt: iso(row.ackedAt),
    expiresAt: iso(row.expiresAt),
    ...(rejectReason && { rejectReason }),
  };
}

/**
 * Radio (LoRa) commands: per-device monotonic cmdSeq, QUEUED -> SENT -> EXECUTED / REJECTED / EXPIRED. EXECUTED / REJECTED are reached only
 * through a matching `ackCmd` (+ `ackCmdStatus`) of a gateway-authenticated packet of that device (applyAck). Wi-Fi commands are NOT
 * handled here: their delivery loop in TelemetryService is unchanged.
 */
@Injectable()
export class DeviceCommandsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * A radio command: the cmdSeq is allocated (one atomic increment of the device's counter) and the row is created in ONE transaction.
   * The increment takes the device row lock, so two creators of the same device are serialised and the rows appear in cmdSeq order;
   * a failure of the insert (or an exhausted counter) rolls the increment back, so no number is burnt and no half-created command exists.
   */
  async createLora(device: any, type: string, argument: number | null, ttlSec: number, requestedBy: string, now: Date = new Date()) {
    return this.prisma.$transaction(async (tx: any) => {
      const row: any = await tx.device.update({ where: { id: device.id }, data: { cmdSeqCounter: { increment: 1 } }, select: { cmdSeqCounter: true } });
      const seq = BigInt(row.cmdSeqCounter);
      if (seq > BigInt(MAX_CMD_SEQ)) throw new ConflictException({ statusCode: 409, code: 'CMD_SEQ_EXHAUSTED', message: 'Счётчик команд ошейника исчерпан' });
      const created = await tx.deviceCommand.create({
        data: {
          deviceId: device.deviceId,
          command: type,
          status: 'PENDING',
          seq,
          expiresAt: new Date(now.getTime() + ttlSec * 1000),
          payload: { requestedBy, ...(argument !== null && { seconds: argument }) },
        },
      });
      device.cmdSeqCounter = seq;
      return created;
    });
  }

  /**
   * QUEUED / SENT radio commands past their TTL become EXPIRED (never handed out again). One device, several (the base's farm) or
   * all of them (the watcher; served by the (status, expiresAt) index). Callers that know their devices must pass them: a request
   * must not scan the commands of every farm.
   */
  async expireDue(now: Date, deviceId?: string | string[]): Promise<number> {
    const filter = Array.isArray(deviceId) ? (deviceId.length ? { deviceId: { in: deviceId } } : null) : deviceId ? { deviceId } : {};
    if (filter === null) return 0;
    const r = await this.prisma.deviceCommand.updateMany({
      where: { ...filter, status: { in: ['PENDING', 'SENT'] }, seq: { not: null }, expiresAt: { lt: now } },
      data: { status: 'EXPIRED' },
    });
    return r.count;
  }

  /** A TEST_* command queued before the collar moved to LoRa cannot be delivered over the radio: say so, do not leave it PENDING. */
  async expireLegacyOnLora(deviceId: string): Promise<void> {
    await this.prisma.deviceCommand.updateMany({
      where: { deviceId, seq: null, status: 'PENDING' },
      data: { status: 'EXPIRED' },
    });
  }

  /**
   * The command to hand to the base for each device: the OLDEST outstanding one only. The collar executes a command
   * only when cmdSeq > its last one, so a younger command handed out first would make it skip the older one forever.
   */
  async nextForDevices(deviceIds: string[], now: Date): Promise<Map<string, any>> {
    const out = new Map<string, any>();
    if (!deviceIds.length) return out;
    const rows: any[] = await this.prisma.deviceCommand.findMany({
      where: { deviceId: { in: deviceIds }, status: { in: ['PENDING', 'SENT'] }, seq: { not: null }, expiresAt: { gt: now } },
      orderBy: [{ seq: 'asc' }],
    });
    for (const r of rows) if (!out.has(r.deviceId)) out.set(r.deviceId, r);
    return out;
  }

  /**
   * Handing a command to the base: QUEUED -> SENT (idempotent; a SENT command stays SENT and keeps its first sentAt).
   * Returns true only when the command may be handed out: SENT is persisted at this point. A command that was cancelled or expired
   * after it had been read is NOT handed out (false): the ack of a collar that ran it could not be matched any more.
   * Callers must await this BEFORE the response that carries the command leaves the server.
   */
  async markSent(row: any, now: Date): Promise<boolean> {
    const live = [{ expiresAt: null }, { expiresAt: { gt: now } }];
    if (row.status === 'PENDING') {
      // The expiry is part of the same atomic statement: a command whose TTL passed since it was read is not handed out.
      const r = await this.prisma.deviceCommand.updateMany({ where: { id: row.id, status: 'PENDING', OR: live }, data: { status: 'SENT', sentAt: now } });
      if (r.count === 1) { row.status = 'SENT'; row.sentAt = now; return true; }
    } else if (row.status !== 'SENT') {
      return false;
    } else {
      // A SENT snapshot may be handed out again only while the command is STILL SENT and not expired: checked atomically (a
      // no-op write that matches only such a row), not trusted from the snapshot.
      const r = await this.prisma.deviceCommand.updateMany({ where: { id: row.id, status: 'SENT', OR: live }, data: { status: 'SENT' } });
      return r.count === 1;
    }
    // Lost the race: a parallel request has handed it out already (SENT), or it was cancelled / expired meanwhile.
    const cur: any = await this.prisma.deviceCommand.findUnique({ where: { id: row.id }, select: { status: true, sentAt: true, expiresAt: true } });
    if (cur?.status === 'SENT' && (!cur.expiresAt || new Date(cur.expiresAt).getTime() > now.getTime())) { row.status = 'SENT'; row.sentAt = cur.sentAt; return true; }
    return false;
  }

  /**
   * ackCmd of a gateway-authenticated packet of this device. Idempotent: an already EXECUTED command is untouched.
   * A command that expired after it was handed out is still taken (the collar demonstrably ran it); one that was never
   * handed out (QUEUED, or EXPIRED / CANCELLED without sentAt) is not: the collar cannot have received it from this server.
   * SET_POLL_SECONDS: the collar's cadence (pollSecOverride) always equals the argument of the HIGHEST-seq EXECUTED SET_POLL_SECONDS,
   * whatever the order the acks arrive in (a late ack of command 1 after command 2 ran changes nothing). Acks of one device are
   * serialised by the device row lock in a transaction; the cadence is recomputed from the executed commands (also self-healing:
   * a first run that died between "EXECUTED" and the override leaves it unchanged, the next ack of that command repairs it).
   */
  async applyAck(device: any, ackCmd: number, now: Date, status = 0): Promise<{ changed: boolean; row: any | null }> {
    const res = await this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT id FROM devices WHERE id = ${device.id} FOR NO KEY UPDATE`;
      const row: any = await tx.deviceCommand.findFirst({ where: { deviceId: device.deviceId, seq: BigInt(ackCmd) } });
      if (!row) return { changed: false, row: null, poll: undefined as number | null | undefined };
      let changed = false;
      if (row.status === 'CANCELLED' || row.status === 'PENDING' || (row.status === 'EXPIRED' && !row.sentAt)) return { changed: false, row, poll: undefined };
      if (row.status === 'REJECTED') return { changed: false, row, poll: undefined }; // terminal: a later ack never turns it into EXECUTED
      if (status !== 0) {
        // The collar refused it (CMD_ACK status 1..3): terminal REJECTED, acknowledged but NOT executed (executedAt stays null), the
        // code is kept in the payload. The cadence is never touched: pollSecOverride follows EXECUTED commands only. An already
        // EXECUTED command stays (a late refusal of a copy must not undo what the collar demonstrably did).
        if (row.status === 'EXECUTED') return { changed: false, row, poll: undefined };
        const payload = { ...((row.payload as any) ?? {}), rejectCode: status };
        const r = await tx.deviceCommand.updateMany({ where: { id: row.id, status: row.status }, data: { status: 'REJECTED', ackedAt: now, payload } });
        if (r.count !== 1) return { changed: false, row, poll: undefined };
        row.status = 'REJECTED';
        row.ackedAt = now;
        row.payload = payload;
        return { changed: true, row, poll: undefined };
      }
      if (row.status !== 'EXECUTED') {
        const r = await tx.deviceCommand.updateMany({ where: { id: row.id, status: row.status }, data: { status: 'EXECUTED', ackedAt: now, executedAt: now } });
        if (r.count !== 1) return { changed: false, row, poll: undefined };
        row.status = 'EXECUTED';
        row.ackedAt = now;
        changed = true;
      }
      let poll: number | null | undefined;
      if (row.command === LORA_COMMAND_SET_POLL) {
        const top: any = await tx.deviceCommand.findFirst({
          where: { deviceId: device.deviceId, command: LORA_COMMAND_SET_POLL, status: 'EXECUTED', seq: { not: null } },
          orderBy: { seq: 'desc' },
        });
        const seconds = (top?.payload as any)?.seconds;
        if (typeof seconds === 'number') {
          const cur: any = await tx.device.findUnique({ where: { id: device.id }, select: { pollSecOverride: true } });
          if (cur && cur.pollSecOverride !== seconds) await tx.device.update({ where: { id: device.id }, data: { pollSecOverride: seconds } });
          poll = seconds;
        }
      }
      return { changed, row, poll };
    });
    if (typeof res.poll === 'number') device.pollSecOverride = res.poll;
    return { changed: res.changed, row: res.row };
  }

  /** What the base needs to put into its ACK: only the outstanding commands, with their wire numbers. */
  static wire(row: any) {
    return {
      id: row.id,
      type: row.command as string,
      seq: Number(row.seq),
      ...(typeof (row.payload as any)?.seconds === 'number' && { argument: (row.payload as any).seconds as number }),
      expiresAt: new Date(row.expiresAt).toISOString(),
    };
  }
}
