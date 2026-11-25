import { describe, expect, it } from 'vitest';
import { evaluateLocationUpdate, normalizeHeading } from '../../src/modules/locations/location-validation';

const NOW = Date.parse('2026-11-21T11:00:00.000Z');
const KEOTA = { latitude: 22.8985, longitude: 88.3897 };

describe('Pilot GPS validation', () => {
  it('rejects null island, out-of-range coordinates, and non-numeric values', () => {
    expect(evaluateLocationUpdate({ latitude: 0, longitude: 0 }, null, NOW).accept).toBe(false);
    expect(evaluateLocationUpdate({ latitude: 95, longitude: 10 }, null, NOW).accept).toBe(false);
    expect(evaluateLocationUpdate({ latitude: Number.NaN, longitude: 88 }, null, NOW).accept).toBe(false);
  });

  it('rejects a stale or future GPS timestamp', () => {
    const stale = evaluateLocationUpdate(
      { ...KEOTA, recordedAt: new Date(NOW - 3 * 60_000).toISOString() },
      null,
      NOW,
    );
    const future = evaluateLocationUpdate(
      { ...KEOTA, recordedAt: new Date(NOW + 2 * 60_000).toISOString() },
      null,
      NOW,
    );
    expect(stale).toMatchObject({ accept: false });
    expect(future).toMatchObject({ accept: false });
  });

  it('rejects an impossible jump and keeps a poor-accuracy drift', () => {
    const previous = {
      lat: KEOTA.latitude,
      lng: KEOTA.longitude,
      recordedAt: new Date(NOW - 2_000).toISOString(),
    };
    const teleport = evaluateLocationUpdate(
      { latitude: 22.95, longitude: 88.5, accuracyM: 8, recordedAt: new Date(NOW).toISOString() },
      previous,
      NOW,
    );
    expect(teleport).toMatchObject({ accept: false });

    const drift = evaluateLocationUpdate(
      {
        latitude: KEOTA.latitude + 0.001,
        longitude: KEOTA.longitude + 0.001,
        accuracyM: 140,
        recordedAt: new Date(NOW).toISOString(),
      },
      previous,
      NOW,
    );
    expect(drift.accept).toBe(true);
    if (drift.accept) expect(drift.status).toBe('WEAK');
  });

  it('accepts ordinary movement and collapses duplicate fixes', () => {
    const previous = {
      lat: KEOTA.latitude,
      lng: KEOTA.longitude,
      heading: 180,
      recordedAt: new Date(NOW - 5_000).toISOString(),
    };
    const moved = evaluateLocationUpdate(
      {
        latitude: KEOTA.latitude + 0.0004,
        longitude: KEOTA.longitude,
        heading: 182,
        speedMps: 6,
        accuracyM: 8,
        recordedAt: new Date(NOW).toISOString(),
      },
      previous,
      NOW,
    );
    expect(moved.accept).toBe(true);
    if (moved.accept) {
      expect(moved.duplicate).toBe(false);
      expect(moved.status).toBe('MOVING');
    }

    const duplicate = evaluateLocationUpdate(
      { ...KEOTA, heading: -1, recordedAt: new Date(NOW + 400).toISOString() },
      { ...previous, recordedAt: new Date(NOW).toISOString() },
      NOW + 400,
    );
    expect(duplicate.accept).toBe(true);
    if (duplicate.accept) {
      expect(duplicate.duplicate).toBe(true);
      expect(duplicate.heading).toBe(180);
    }
  });

  it('ignores an unknown heading and keeps the last valid bearing', () => {
    expect(normalizeHeading(-1, 90)).toBe(90);
    expect(normalizeHeading(360, null)).toBe(0);
    expect(normalizeHeading(undefined, null)).toBeNull();
  });

  it('rejects out-of-order GPS timestamps that would overwrite a newer fix', () => {
    const previous = {
      lat: KEOTA.latitude,
      lng: KEOTA.longitude,
      recordedAt: new Date(NOW).toISOString(),
    };
    const older = evaluateLocationUpdate(
      {
        ...KEOTA,
        latitude: KEOTA.latitude + 0.0001,
        recordedAt: new Date(NOW - 5_000).toISOString(),
      },
      previous,
      NOW,
    );
    expect(older).toMatchObject({ accept: false });
  });

  it('honours configurable accuracy / speed limits', () => {
    const tight = evaluateLocationUpdate(
      { ...KEOTA, accuracyM: 50, recordedAt: new Date(NOW).toISOString() },
      null,
      NOW,
      { maxAccuracyM: 40 },
    );
    expect(tight).toMatchObject({ accept: false });
  });
});
