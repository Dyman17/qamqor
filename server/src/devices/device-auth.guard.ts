import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { generateDeviceSecret, hashDeviceSecret } from './device-secret';
import { gatewayForbiddenDevice } from '../gateways/gateway-auth';

export const DEVICE_AUTH_ERROR = 'Invalid device credentials';
export const DEVICE_CODE_PATTERN = /^[0-9]{8}$/;
export const DEVICE_CODE_HEADER = 'x-device-code';

/** Max never-claimed devices stored at once (open acceptance, owner decision 2026-11-09). */
export const UNCLAIMED_DEVICES_MAX = 500;

/** The 8-digit code of a telemetry request (body first, then the X-Device-Code header), or null. */
export function requestDeviceCode(req: any): string | null {
  // A GET (GET /device/geofence) has no body: the code travels in the query string.
  const raw = req?.body?.code ?? (req?.method === 'GET' ? req?.query?.code : undefined) ?? req?.headers?.[DEVICE_CODE_HEADER];
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && DEVICE_CODE_PATTERN.test(v) ? v : null;
}

/**
 * Telemetry fields that only a base (valid gateway key) may send: they describe the radio link and the replay /
 * dedupe state, which a bare 8-digit code must not be able to drive (hardware-v1, branch hardware-v1).
 */
export const GATEWAY_ONLY_FIELDS = ['rssi', 'snr', 'seq', 'bootId', 'ageSec', 'backfill', 'events', 'autonomous', 'ackCmd', 'ackCmdStatus', 'ackCfg', 'ackCfgStatus', 'timeValid', 'protectionWeak', 'signalled'] as const;

/** The first gateway-only violation of a raw request body, or null. Used before anything is created. */
export function gatewayOnlyViolation(body: any): string | null {
  if (!body || typeof body !== 'object') return null;
  if (body.transport === 'LORA') return 'transport LORA requires a valid gateway key';
  for (const f of GATEWAY_ONLY_FIELDS) if (body[f] !== undefined) return `${f} requires a valid gateway key`;
  return null;
}

/**
 * Identifies a collar by its 8-digit device code (owner decision 2026-11-09, see
 * docs/architecture/device-code-protocol.md). The code is an identity, not a secret.
 * Open acceptance (prototype): ANY well-formed code is accepted. The first ping from an unknown code
 * creates an unclaimed device (no farm, no animal), capped at UNCLAIMED_DEVICES_MAX; the owner can
 * claim it later with POST /devices {code}. A malformed code or a body/header disagreement is a 400.
 * The device is attached as `request.device`.
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const code = requestDeviceCode(req);
    if (!code) throw new BadRequestException('code: exactly 8 digits are required');

    // A body code that disagrees with the header is a malformed request, not a lookup.
    const header = req.headers?.[DEVICE_CODE_HEADER];
    const given = req.body?.code ?? (req.method === 'GET' ? req.query?.code : undefined);
    if (typeof header === 'string' && given !== undefined && header !== given) {
      throw new BadRequestException('code: body and X-Device-Code header disagree');
    }

    const include = { farm: true, animal: { include: { activeGeofence: true } } };
    const gateway = req.gateway ?? null;
    if (req.method === 'POST' && !gateway) {
      const v = gatewayOnlyViolation(req.body);
      if (v) throw new BadRequestException(v);
    }

    let device = await this.prisma.device.findUnique({ where: { code }, include });
    if (gateway) {
      // A base only talks about collars of its own farm; it never creates devices. An unknown, unclaimed or
      // foreign code gets the same answer, so the code space of other farms cannot be probed.
      if (!device || device.farmId !== gateway.farmId) throw gatewayForbiddenDevice();
    } else if (!device && req.method === 'GET') {
      throw new NotFoundException('Device not found');
    }
    if (!device) {
      const unclaimed = await this.prisma.device.count({ where: { farmId: null, isSimulated: false } });
      if (unclaimed >= UNCLAIMED_DEVICES_MAX) {
        throw new HttpException(
          { statusCode: 429, code: 'RATE_LIMITED', message: 'Too many unclaimed devices', retryAfterSec: 3600 },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      try {
        device = await this.prisma.device.create({
          data: {
            deviceId: `QAM-${code}`,
            code,
            secretHash: hashDeviceSecret(generateDeviceSecret()), // never used; the code is the identity
            isSimulated: false,
          },
          include,
        });
      } catch (e: any) {
        if (e?.code !== 'P2002') throw e;
        // A parallel first ping created it (or a legacy id collides with QAM-<code>).
        device = await this.prisma.device.findUnique({ where: { code }, include });
        if (!device) throw new UnauthorizedException(DEVICE_AUTH_ERROR);
      }
    }

    req.device = device;
    return true;
  }
}
