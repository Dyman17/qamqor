import { randomUUID } from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';

/**
 * Minimal in-memory stand-in for PrismaService, enough for the telemetry pipeline, alerts, the
 * offline watcher and the demo modes. No database is touched. `calls` counts every model operation.
 */
type Row = Record<string, any>;

const REL: Record<string, Record<string, { table: string; local?: string; foreign?: string; many?: boolean }>> = {
  device: { farm: { table: 'farm', local: 'farmId' }, animal: { table: 'animal', local: 'animalId' } },
  animal: {
    device: { table: 'device', foreign: 'animalId' },
    activeGeofence: { table: 'geofence', local: 'activeGeofenceId' },
    farm: { table: 'farm', local: 'farmId' },
    alerts: { table: 'alert', foreign: 'animalId', many: true },
  },
  telemetry: { animal: { table: 'animal', local: 'animalId' } },
  signalEvent: { animal: { table: 'animal', local: 'animalId' } },
  alert: { animal: { table: 'animal', local: 'animalId' }, gateway: { table: 'gateway', local: 'gatewayId' } },
  farmMember: { farm: { table: 'farm', local: 'farmId' } },
  geofence: { animals: { table: 'animal', foreign: 'activeGeofenceId', many: true } },
};

const DEFAULTS: Record<string, () => Row> = {
  farm: () => ({ workerCanEditBoundaries: false, timezone: 'Asia/Aqtau', dataMode: 'REAL', simSpeed: 1, simHerd: 8, simUntil: null, simLeaseUntil: null, description: null }),
  animal: () => ({ isDemo: false, isOutsideGeofence: false, gender: 'UNKNOWN', activeGeofenceId: null, lastLatitude: null, lastLongitude: null, lastAccuracy: null, lastSeenAt: null }),
  device: () => ({ cmdSeqCounter: 0n, isSimulated: false, status: 'INACTIVE', signal: null, lastHeartbeatAt: null, animalId: null, farmId: null }),
  geofence: () => ({ isDemo: false, isActive: true, color: '#10B981', revision: 1 }),
  gateway: () => ({ minIntervalSec: 60, revokedAt: null, keyRotatedAt: null, lat: null, lng: null, lastHeartbeatAt: null, offlineSince: null, restoredAt: null, heard: null, unknownHeard: null }),
  alert: () => ({ isDemo: false, isRead: false, status: 'ACTIVE', severity: 'WARNING', resolvedAt: null, dedupeKey: null, animalId: null, deviceId: null, latitude: null, longitude: null }),
  telemetry: () => ({ isOutsideGeofence: false }),
  signalEvent: () => ({}),
  deviceCommand: () => ({ status: 'PENDING', seq: null, expiresAt: null, sentAt: null, ackedAt: null, deliveryCount: 0 }),
  signalLimit: () => ({}),
  pushInstallation: () => ({ consent: false, registeredAt: new Date(), updatedAt: new Date() }),
  pushOutbox: () => ({ status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), claimedAt: null, finishedAt: null, lastError: null }),
  farmMember: () => ({ role: 'WORKER' }),
};

/** Prisma's `{ increment: n }` update operator. */
function applyData(row: Row, data: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(data)) {
    const inc = v && typeof v === 'object' && !(v instanceof Date) ? (v as any).increment : undefined;
    out[k] = typeof inc === 'number' ? (typeof row[k] === 'bigint' ? row[k] + BigInt(inc) : (row[k] ?? 0) + inc) : v;
  }
  return out;
}

const ms = (v: any) => (v instanceof Date ? v.getTime() : v);

function opsMatch(v: any, cond: any): boolean {
  const val = ms(v);
  for (const [op, raw] of Object.entries(cond)) {
    const c: any = ms(raw);
    switch (op) {
      case 'equals': if (val !== c) return false; break;
      case 'not': if (c === null ? val == null : val === c) return false; break;
      case 'in': if (!(raw as any[]).map(ms).includes(val)) return false; break;
      case 'notIn': if ((raw as any[]).map(ms).includes(val)) return false; break;
      case 'lt': if (!(val != null && val < c)) return false; break;
      case 'lte': if (!(val != null && val <= c)) return false; break;
      case 'gt': if (!(val != null && val > c)) return false; break;
      case 'gte': if (!(val != null && val >= c)) return false; break;
      case 'startsWith': if (!(typeof val === 'string' && val.startsWith(c))) return false; break;
      case 'contains': if (!(typeof val === 'string' && val.toLowerCase().includes(String(c).toLowerCase()))) return false; break;
      case 'mode': break;
      default: throw new Error(`fake-prisma: unsupported operator ${op}`);
    }
  }
  return true;
}

const OP_KEYS = new Set(['equals', 'not', 'in', 'notIn', 'lt', 'lte', 'gt', 'gte', 'startsWith', 'contains', 'mode']);

export class FakePrisma {
  tables: Record<string, Row[]> = {};
  calls = 0;
  /**
   * Ids are random UUIDs by default. A test that needs a repeatable run (ids also break ties of `orderBy: id` and feed the
   * simulator's seed) sets `deterministicIds = true` BEFORE creating rows: ids then come from a counter.
   */
  deterministicIds = false;
  private idCounter = 0;
  newId(): string {
    return this.deterministicIds ? `00000000-0000-4000-8000-${String(++this.idCounter).padStart(12, '0')}` : randomUUID();
  }
  [k: string]: any;

  constructor() {
    for (const t of ['user', 'farm', 'farmMember', 'animal', 'device', 'geofence', 'telemetry', 'alert', 'signalEvent', 'signalLimit', 'deviceCommand', 'gateway', 'pushInstallation', 'pushOutbox']) {
      this.tables[t] = [];
      this[t] = this.model(t);
    }
  }

  /** Rows created inside the current interactive transaction (per async context), to undo them on failure. */
  private txCreated = new AsyncLocalStorage<Array<{ table: string; row: Row }>>();

  async $transaction(arg: any, _opts?: any) {
    if (typeof arg !== 'function') return Promise.all(arg);
    const log: Array<{ table: string; row: Row }> = [];
    try {
      return await this.txCreated.run(log, () => arg(this));
    } catch (e) {
      // Like PostgreSQL: a failed transaction leaves none of its inserts (e.g. animal created, then device P2002).
      for (const { table, row } of log.reverse()) {
        const i = this.tables[table].indexOf(row);
        if (i >= 0) this.tables[table].splice(i, 1);
      }
      throw e;
    }
  }
  async $queryRaw() {
    return [{ locked: true }];
  }

  private related(table: string, row: Row, rel: string): Row | Row[] | null {
    const r = REL[table]?.[rel];
    if (!r) throw new Error(`fake-prisma: no relation ${table}.${rel}`);
    if (r.local) return this.tables[r.table].find((x) => x.id === row[r.local!]) ?? null;
    const rows = this.tables[r.table].filter((x) => x[r.foreign!] === row.id);
    return r.many ? rows : rows[0] ?? null;
  }

  private matches(table: string, row: Row, where: Row = {}): boolean {
    for (const [k, cond] of Object.entries(where)) {
      if (k === 'OR') { if (!(cond as Row[]).some((w) => this.matches(table, row, w))) return false; continue; }
      if (k === 'AND') { if (!(Array.isArray(cond) ? cond : [cond]).every((w: Row) => this.matches(table, row, w))) return false; continue; }
      if (k === 'NOT') { if (this.matches(table, row, cond as Row)) return false; continue; }
      if (cond === undefined) continue;
      if (REL[table]?.[k]) {
        const rel = this.related(table, row, k);
        if (Array.isArray(rel) || rel === null) { if (rel === null) return false; if (!rel.some((x) => this.matches(REL[table][k].table, x, cond as Row))) return false; continue; }
        if (!this.matches(REL[table][k].table, rel, cond as Row)) return false;
        continue;
      }
      const isOps = cond && typeof cond === 'object' && !(cond instanceof Date) && Object.keys(cond).every((x) => OP_KEYS.has(x));
      if (isOps) { if (!opsMatch(row[k], cond)) return false; continue; }
      if (cond === null) { if (row[k] != null) return false; continue; }
      if (ms(row[k]) !== ms(cond)) return false;
    }
    return true;
  }

  private flat(where: Row = {}): Row {
    const out: Row = {};
    for (const [k, v] of Object.entries(where)) {
      if (/^\w+_\w+$/.test(k) && v && typeof v === 'object' && !(v instanceof Date) && !OP_KEYS.has(Object.keys(v)[0]) && !REL_KEYS.has(k)) Object.assign(out, v);
      else out[k] = v;
    }
    return out;
  }

  /** `select: { rel: {select|include} }` also loads the relation (the scalar fields are not narrowed here). */
  private relOf(table: string, include?: Row, select?: Row): Row | undefined {
    if (include || !select) return include;
    const rel = Object.fromEntries(Object.entries(select).filter(([k, v]) => REL[table]?.[k] && v));
    return Object.keys(rel).length ? rel : undefined;
  }

  private withInclude(table: string, row: Row, include?: Row): Row {
    if (!include) return { ...row };
    const out = { ...row };
    for (const [rel, spec] of Object.entries(include)) {
      if (!spec) continue;
      let val: any = this.related(table, row, rel);
      const r = REL[table][rel];
      const opts: Row = spec === true ? {} : (spec as Row);
      // A nested `select` also loads the relations it names (scalar fields are not narrowed, as at the top level).
      const nested: Row | undefined = opts.include ?? (opts.select ? this.relOf(r.table, undefined, opts.select as Row) : undefined);
      if (Array.isArray(val)) {
        if (opts.where) val = val.filter((x) => this.matches(r.table, x, opts.where));
        if (opts.take) val = val.slice(0, opts.take);
        if (nested) val = val.map((x: Row) => this.withInclude(r.table, x, nested));
      } else if (val && nested) {
        val = this.withInclude(r.table, val, nested);
      } else if (val) val = { ...val };
      out[rel] = val;
    }
    return out;
  }

  private sorted(rows: Row[], orderBy: any): Row[] {
    const list = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).filter((o: Row) => {
      const [k, d] = Object.entries(o)[0];
      return typeof d === 'string';
    });
    if (!list.length) return rows;
    return [...rows].sort((a, b) => {
      for (const o of list) {
        const [k, d] = Object.entries(o)[0] as [string, string];
        const x = ms(a[k]);
        const y = ms(b[k]);
        if (x === y) continue;
        return (x > y ? 1 : -1) * (d === 'desc' ? -1 : 1);
      }
      return 0;
    });
  }

  private cascadeDelete(table: string, gone: Row[]) {
    const ids = new Set(gone.map((r) => r.id));
    if (table === 'animal') {
      this.tables.signalEvent = this.tables.signalEvent.filter((x) => !ids.has(x.animalId));
      for (const t of ['telemetry', 'alert']) for (const x of this.tables[t]) if (ids.has(x.animalId)) x.animalId = null;
      for (const x of this.tables.device) if (ids.has(x.animalId)) x.animalId = null;
    }
    if (table === 'device') {
      const dev = new Set(gone.map((r) => r.deviceId));
      this.tables.telemetry = this.tables.telemetry.filter((x) => !dev.has(x.deviceId));
      this.tables.deviceCommand = this.tables.deviceCommand.filter((x) => !dev.has(x.deviceId));
      for (const x of this.tables.alert) if (dev.has(x.deviceId)) x.deviceId = null;
    }
    // push (0025): the foreign keys cascade
    if (table === 'pushInstallation') this.tables.pushOutbox = this.tables.pushOutbox.filter((x) => !ids.has(x.installationId));
    if (table === 'alert') this.tables.pushOutbox = this.tables.pushOutbox.filter((x) => !ids.has(x.alertId));
    if (table === 'geofence') {
      for (const x of this.tables.animal) if (ids.has(x.activeGeofenceId)) x.activeGeofenceId = null;
    }
  }

  private model(table: string) {
    const self = this;
    const rows = () => self.tables[table];
    const find = (where?: Row) => rows().filter((r) => self.matches(table, r, self.flat(where)));
    const op = <T>(fn: () => T): Promise<T> => { self.calls++; return Promise.resolve().then(fn); };
    const unique = (data: Row, existing?: Row) => {
      if (table === 'device' && rows().some((r) => r !== existing && r.deviceId === data.deviceId)) throw Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['deviceId'] } });
      if (table === 'gateway' && rows().some((r) => r !== existing && r.keyHash === data.keyHash)) throw Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['keyHash'] } });
      // hardware-v1: UNIQUE (deviceId, bootId, seq); NULLs never collide (as in PostgreSQL)
      if (table === 'telemetry' && data.seq != null && data.bootId != null && rows().some((r) => r !== existing && r.deviceId === data.deviceId && r.bootId === data.bootId && r.seq === data.seq)) throw Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['deviceId', 'bootId', 'seq'] } });
      // push (0025)
      if (table === 'pushInstallation' && rows().some((r) => r !== existing && r.token === data.token)) throw Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['token'] } });
      if (table === 'pushOutbox' && rows().some((r) => r !== existing && r.alertId === data.alertId && r.installationId === data.installationId)) throw Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['alertId', 'installationId'] } });
      // hardware-v1 (0017): UNIQUE (deviceId, seq); NULLs never collide
      if (table === 'deviceCommand' && data.seq != null && rows().some((r) => r !== existing && r.deviceId === data.deviceId && r.seq === data.seq)) throw Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['deviceId', 'seq'] } });
      // 0007: at most one ACTIVE alert per dedupeKey (partial unique index)
      if (table === 'alert' && data.dedupeKey != null && data.status === 'ACTIVE' && rows().some((r) => r !== existing && r.dedupeKey === data.dedupeKey && r.status === 'ACTIVE')) throw Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['dedupeKey'] } });
      if (table === 'animal' && rows().some((r) => r !== existing && r.farmId === data.farmId && r.tagNumber === data.tagNumber)) throw Object.assign(new Error('P2002'), { code: 'P2002', meta: { target: ['farmId', 'tagNumber'] } });
    };
    return {
      findMany: ({ where, include: inc0, select, orderBy, take, cursor, skip }: Row = {}) => op(() => {
        const include = self.relOf(table, inc0, select);
        let r = self.sorted(find(where), orderBy);
        // Prisma `cursor` (+ `skip`): starts at the cursor row of the whole table; a missing cursor row gives an empty list.
        if (cursor) {
          const i = r.findIndex((x) => x.id === cursor.id);
          r = i < 0 ? [] : r.slice(i + (skip ?? 0));
        }
        if (take) r = r.slice(0, take);
        return r.map((x) => self.withInclude(table, x, include));
      }),
      findFirst: ({ where, include: inc0, select, orderBy }: Row = {}) => op(() => {
        const include = self.relOf(table, inc0, select);
        const r = self.sorted(find(where), orderBy)[0];
        return r ? self.withInclude(table, r, include) : null;
      }),
      findUnique: ({ where, include: inc0, select }: Row) => op(() => {
        const include = self.relOf(table, inc0, select);
        const r = find(where)[0];
        return r ? self.withInclude(table, r, include) : null;
      }),
      findUniqueOrThrow: ({ where, include }: Row) => op(() => {
        const r = find(where)[0];
        if (!r) throw new Error(`${table} not found`);
        return self.withInclude(table, r, include);
      }),
      count: ({ where }: Row = {}) => op(() => find(where).length),
      create: ({ data }: Row) => op(() => {
        const row: Row = { id: self.newId(), createdAt: new Date(), updatedAt: new Date(), ...(DEFAULTS[table]?.() ?? {}), ...data };
        for (const k of Object.keys(row)) if (row[k] === undefined) delete row[k];
        unique(row);
        rows().push(row);
        self.txCreated.getStore()?.push({ table, row });
        return { ...row };
      }),
      createMany: ({ data, skipDuplicates }: Row) => op(() => {
        let n = 0;
        for (const d of data) {
          const row = { id: self.newId(), createdAt: new Date(), ...(DEFAULTS[table]?.() ?? {}), ...d };
          try { unique(row); } catch (e) { if (skipDuplicates) continue; throw e; }
          rows().push(row);
          n++;
        }
        return { count: n };
      }),
      update: ({ where, data, include }: Row) => op(() => {
        const r = find(where)[0];
        if (!r) throw Object.assign(new Error(`${table} not found`), { code: 'P2025' });
        const next = { ...r, ...applyData(r, data), updatedAt: new Date() };
        unique(next, r);
        Object.assign(r, applyData(r, data), { updatedAt: new Date() });
        return self.withInclude(table, r, include);
      }),
      updateMany: ({ where, data }: Row) => op(() => {
        const hit = find(where);
        for (const r of hit) Object.assign(r, applyData(r, data), { updatedAt: new Date() });
        return { count: hit.length };
      }),
      deleteMany: ({ where }: Row = {}) => op(() => {
        const hit = find(where);
        const set = new Set(hit);
        self.tables[table] = rows().filter((r) => !set.has(r));
        self.cascadeDelete(table, hit);
        return { count: hit.length };
      }),
      delete: ({ where }: Row) => op(() => {
        const hit = find(where);
        const set = new Set(hit);
        self.tables[table] = rows().filter((r) => !set.has(r));
        self.cascadeDelete(table, hit);
        return hit[0];
      }),
    };
  }
}

const REL_KEYS = new Set<string>();
