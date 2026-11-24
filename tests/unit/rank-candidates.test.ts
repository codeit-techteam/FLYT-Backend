import { describe, expect, it } from 'vitest';
import { rankByPickupEta } from '../../src/modules/matching/rankCandidates';

describe('rankByPickupEta', () => {
  it('ranks a closer pickup ETA ahead of a nearer straight-line pilot', () => {
    const ranked = rankByPickupEta([
      { id: 'far-fast', etaSeconds: 180, distanceM: 2000, ratingAvg: 4.2 },
      { id: 'near-slow', etaSeconds: 420, distanceM: 400, ratingAvg: 4.9 },
      { id: 'mid', etaSeconds: 240, distanceM: 900, ratingAvg: 5 },
    ]);
    expect(ranked.map((row) => row.id)).toEqual(['far-fast', 'mid', 'near-slow']);
  });

  it('uses distance, then rating, when pickup ETAs match', () => {
    const ranked = rankByPickupEta([
      { id: 'same-eta-far', etaSeconds: 300, distanceM: 1500, ratingAvg: 4.9 },
      { id: 'same-eta-near-low', etaSeconds: 300, distanceM: 500, ratingAvg: 4.1 },
      { id: 'same-eta-near-high', etaSeconds: 300, distanceM: 500, ratingAvg: 4.8 },
    ]);
    expect(ranked.map((row) => row.id)).toEqual(['same-eta-near-high', 'same-eta-near-low', 'same-eta-far']);
  });
});
