import * as fs from 'fs';
import * as path from 'path';
import { GeofenceService } from '../src/geofences/geofence.service';

// The shared vector file is the contract between the server and the collar firmware core (esp/core).
// This spec makes sure the server still reproduces it; regenerate with
// esp/core/tests/vectors/gen-geofence-vectors.ts when the server rules change on purpose.
const file = path.resolve(__dirname, '../../esp/core/tests/vectors/geofence-vectors.json');

describe('shared geofence vectors (server vs esp/core)', () => {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const svc = new GeofenceService(null as any);

  it('has a meaningful number of vectors over several polygons', () => {
    expect(data.points.length).toBeGreaterThanOrEqual(300);
    expect(data.polygons.length).toBeGreaterThanOrEqual(6);
  });

  it('server reproduces every expected zone, status, distance and reason', () => {
    let checked = 0;
    for (const p of data.points) {
      const poly = { type: 'Polygon', coordinates: [data.polygons[p.poly].ring] };
      const e = svc.evaluateLocation(
        { latitude: p.lat, longitude: p.lon, accuracy: p.accuracy, speed: p.speed === null ? undefined : p.speed },
        poly,
      );
      expect({ zone: e.zone, status: e.status, distanceMeters: e.distanceMeters, reason: e.reason }).toEqual(p.expected);
      checked++;
    }
    expect(checked).toBe(data.points.length);
  });
});
