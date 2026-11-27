import { describe, expect, it } from 'vitest';
import { buildLiveOperationsByZone } from '../../src/modules/admin/live-operations-by-zone';

describe('buildLiveOperationsByZone', () => {
  const zones = [
    { id: 'z-hyd', code: 'HYD_CORE', name: 'Hyderabad Core', city: 'Hyderabad' },
    { id: 'z-kol', code: 'KOL_CORE', name: 'Kolkata Core', city: 'Kolkata' },
  ];

  it('counts rides and SOS per zone; inactive zones show zeros', () => {
    const byZone = buildLiveOperationsByZone(
      [
        {
          id: 'r1',
          status: 'SEARCHING',
          zoneId: 'z-hyd',
          zone: zones[0],
        },
        {
          id: 'r2',
          status: 'IN_PROGRESS',
          zoneId: 'z-hyd',
          zone: zones[0],
        },
        {
          id: 'r3',
          status: 'REQUESTED',
          zoneId: 'z-kol',
          zone: zones[1],
        },
      ],
      [{ rideId: 'r2' }, { rideId: 'r9' }],
      zones,
    );

    const hyd = byZone.find((z) => z.zoneId === 'z-hyd');
    const kol = byZone.find((z) => z.zoneId === 'z-kol');

    expect(hyd).toMatchObject({
      activeRides: 2,
      searching: 1,
      inProgress: 1,
      openSos: 1,
    });
    expect(kol).toMatchObject({
      activeRides: 1,
      searching: 1,
      inProgress: 0,
      openSos: 0,
    });
    expect(byZone[0]?.zoneId).toBe('z-hyd');
  });

  it('includes configured city zones with zero activity', () => {
    const byZone = buildLiveOperationsByZone([], [], [zones[0]!]);
    expect(byZone).toHaveLength(1);
    expect(byZone[0]).toMatchObject({
      zoneId: 'z-hyd',
      activeRides: 0,
      searching: 0,
      inProgress: 0,
      openSos: 0,
    });
  });
});