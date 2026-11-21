import { describe, expect, it } from 'vitest';
import {
  compatiblePilotCodesForRequest,
  isPilotCategoryCompatible,
} from '../../src/modules/matching/vehicleCategoryCompatibility';

describe('vehicleCategoryCompatibility', () => {
  it('lets a generic CAB pilot fulfill Mini / Sedan / SUV requests', () => {
    expect(compatiblePilotCodesForRequest('MINI')).toEqual(['MINI', 'CAB']);
    expect(compatiblePilotCodesForRequest('SEDAN')).toEqual(['SEDAN', 'CAB']);
    expect(compatiblePilotCodesForRequest('SUV')).toEqual(['SUV', 'CAB']);
    expect(isPilotCategoryCompatible('MINI', 'CAB')).toBe(true);
    expect(isPilotCategoryCompatible('SEDAN', 'CAB')).toBe(true);
  });

  it('keeps bike and auto exact-only', () => {
    expect(compatiblePilotCodesForRequest('BIKE')).toEqual(['BIKE']);
    expect(compatiblePilotCodesForRequest('AUTO')).toEqual(['AUTO']);
    expect(isPilotCategoryCompatible('BIKE', 'CAB')).toBe(false);
    expect(isPilotCategoryCompatible('MINI', 'BIKE')).toBe(false);
  });

  it('lets specific car types fulfill generic CAB requests', () => {
    expect(compatiblePilotCodesForRequest('CAB')).toEqual(['CAB', 'MINI', 'SEDAN', 'SUV']);
    expect(isPilotCategoryCompatible('CAB', 'MINI')).toBe(true);
  });
});
