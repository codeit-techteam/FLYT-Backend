import {
  cellToBoundary,
  cellToLatLng,
  getResolution,
  gridDisk,
  isValidCell,
  latLngToCell,
} from 'h3-js';
import { AppError } from '../../../common/errors/AppError';
import {
  HEATMAP_DEFAULT_RESOLUTION,
  HEATMAP_SUPPORTED_RESOLUTIONS,
} from '../heatmap.constants';
import type { HeatmapLatLng } from '../heatmap.types';

export class H3Service {
  readonly defaultResolution = HEATMAP_DEFAULT_RESOLUTION;

  isSupportedResolution(resolution: number): boolean {
    return (HEATMAP_SUPPORTED_RESOLUTIONS as readonly number[]).includes(resolution);
  }

  assertResolution(resolution: number): number {
    if (!Number.isInteger(resolution) || !this.isSupportedResolution(resolution)) {
      throw AppError.badRequest(
        `Unsupported H3 resolution ${resolution}. Supported: ${HEATMAP_SUPPORTED_RESOLUTIONS.join(', ')}`,
      );
    }
    return resolution;
  }

  validateCoordinates(latitude: number, longitude: number): void {
    if (
      Number.isNaN(latitude) ||
      Number.isNaN(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      throw AppError.badRequest('Invalid coordinates for H3 indexing');
    }
  }

  latLngToCell(
    latitude: number,
    longitude: number,
    resolution: number = this.defaultResolution,
  ): string {
    this.validateCoordinates(latitude, longitude);
    this.assertResolution(resolution);
    return latLngToCell(latitude, longitude, resolution);
  }

  isValidCell(h3CellId: string): boolean {
    if (!h3CellId || typeof h3CellId !== 'string') return false;
    try {
      return isValidCell(h3CellId);
    } catch {
      return false;
    }
  }

  assertValidCell(h3CellId: string): string {
    if (!this.isValidCell(h3CellId)) {
      throw AppError.badRequest(`Invalid H3 cell id: ${h3CellId}`);
    }
    return h3CellId;
  }

  getResolution(h3CellId: string): number {
    this.assertValidCell(h3CellId);
    return getResolution(h3CellId);
  }

  cellToCenter(h3CellId: string): HeatmapLatLng {
    this.assertValidCell(h3CellId);
    const [latitude, longitude] = cellToLatLng(h3CellId);
    return { latitude, longitude };
  }

  /**
   * Returns a closed WGS84 polygon ring (first point repeated at end)
   * suitable for Google Maps Polygon overlays.
   */
  cellToPolygon(h3CellId: string): HeatmapLatLng[] {
    this.assertValidCell(h3CellId);
    const boundary = cellToBoundary(h3CellId);
    const ring: HeatmapLatLng[] = boundary.map(([latitude, longitude]) => ({
      latitude,
      longitude,
    }));
    if (ring.length > 0) {
      const first = ring[0]!;
      const last = ring[ring.length - 1]!;
      if (first.latitude !== last.latitude || first.longitude !== last.longitude) {
        ring.push({ ...first });
      }
    }
    return ring;
  }

  neighbours(h3CellId: string, k = 1): string[] {
    this.assertValidCell(h3CellId);
    return gridDisk(h3CellId, Math.max(0, k));
  }

  /**
   * Enumerate H3 cells whose centers fall inside an axis-aligned bounding box.
   * Uses grid fill from SW→NE corners (adequate for Pilot viewport queries).
   */
  cellsInBounds(
    bounds: { northEast: HeatmapLatLng; southWest: HeatmapLatLng },
    resolution: number = this.defaultResolution,
  ): string[] {
    this.assertResolution(resolution);
    this.validateCoordinates(bounds.northEast.latitude, bounds.northEast.longitude);
    this.validateCoordinates(bounds.southWest.latitude, bounds.southWest.longitude);

    const sw = this.latLngToCell(
      bounds.southWest.latitude,
      bounds.southWest.longitude,
      resolution,
    );
    const ne = this.latLngToCell(
      bounds.northEast.latitude,
      bounds.northEast.longitude,
      resolution,
    );
    const swCenter = this.cellToCenter(sw);
    const neCenter = this.cellToCenter(ne);

    // Approximate disk radius from corner distance in cells (~edge length scales with res).
    const latSpan = Math.abs(neCenter.latitude - swCenter.latitude);
    const lngSpan = Math.abs(neCenter.longitude - swCenter.longitude);
    const approxDegPerCell = resolution === 9 ? 0.0045 : 0.009;
    const k = Math.min(
      80,
      Math.max(1, Math.ceil(Math.max(latSpan, lngSpan) / approxDegPerCell) + 1),
    );

    const centerLat = (bounds.northEast.latitude + bounds.southWest.latitude) / 2;
    const centerLng = (bounds.northEast.longitude + bounds.southWest.longitude) / 2;
    const origin = this.latLngToCell(centerLat, centerLng, resolution);
    const disk = this.neighbours(origin, k);

    const minLat = Math.min(bounds.southWest.latitude, bounds.northEast.latitude);
    const maxLat = Math.max(bounds.southWest.latitude, bounds.northEast.latitude);
    const minLng = Math.min(bounds.southWest.longitude, bounds.northEast.longitude);
    const maxLng = Math.max(bounds.southWest.longitude, bounds.northEast.longitude);

    return disk.filter((cellId) => {
      const c = this.cellToCenter(cellId);
      return (
        c.latitude >= minLat &&
        c.latitude <= maxLat &&
        c.longitude >= minLng &&
        c.longitude <= maxLng
      );
    });
  }

  convertResolution(h3CellId: string, targetResolution: number): string {
    this.assertValidCell(h3CellId);
    this.assertResolution(targetResolution);
    const center = this.cellToCenter(h3CellId);
    return this.latLngToCell(center.latitude, center.longitude, targetResolution);
  }
}

export const h3Service = new H3Service();
