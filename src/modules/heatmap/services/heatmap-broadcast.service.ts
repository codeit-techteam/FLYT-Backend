import { getSocketGateway } from '../../../config/socket';
import { logger } from '../../../config/logger';
import { getHeatmapConfig } from '../heatmap.config';
import { HEATMAP_ROOMS } from '../heatmap.constants';
import type { HeatmapCellPayload, HeatmapUpdatePayload } from '../heatmap.types';
import { heatmapCacheService } from './heatmap-cache.service';

interface QueuedUpdate {
  cityId: string;
  categoryId: string;
  resolution: number;
  cell: HeatmapCellPayload;
}

/**
 * Batches cell updates and emits Socket.IO heatmap events.
 * Avoids sending full geometry on every tick — clients already have polygons from initial.
 */
export class HeatmapBroadcastService {
  private queue = new Map<string, QueuedUpdate>();
  private timer: NodeJS.Timeout | null = null;
  private flushMs = 5000;

  queueCellUpdate(update: QueuedUpdate): void {
    const key = `${update.cityId}:${update.categoryId}:${update.cell.h3CellId}`;
    this.queue.set(key, update);
    void this.ensureTimer(update.cityId);
  }

  private async ensureTimer(cityId: string): Promise<void> {
    if (this.timer) return;
    const config = await getHeatmapConfig({ cityId });
    this.flushMs = config.broadcastIntervalMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.flushMs);
  }

  async flush(): Promise<void> {
    if (!this.queue.size) return;
    const batch = Array.from(this.queue.values());
    this.queue.clear();

    const gateway = getSocketGateway();
    if (!gateway) return;

    const byChannel = new Map<string, QueuedUpdate[]>();
    for (const item of batch) {
      const channel = `${item.cityId}:${item.categoryId}`;
      const list = byChannel.get(channel) ?? [];
      list.push(item);
      byChannel.set(channel, list);
    }

    for (const [, items] of byChannel) {
      const first = items[0]!;
      const payload: HeatmapUpdatePayload = {
        type: 'heatmap:update',
        cityId: first.cityId,
        categoryId: first.categoryId,
        resolution: first.resolution,
        updatedAt: new Date().toISOString(),
        cells: items.map((i) => ({
          h3CellId: i.cell.h3CellId,
          activeDemand: i.cell.activeDemand,
          availablePilots: i.cell.availablePilots,
          demandPressure: i.cell.demandPressure,
          smoothedPressure: i.cell.smoothedPressure,
          intensity: i.cell.intensity,
          color: i.cell.color,
        })),
      };

      gateway.emitToRoom(
        HEATMAP_ROOMS.cityCategory(first.cityId, first.categoryId),
        'heatmap:update',
        payload,
      );
      gateway.emitToRoom(HEATMAP_ROOMS.city(first.cityId), 'heatmap:update', payload);
      gateway.emitToRoom(HEATMAP_ROOMS.admin(), 'admin:heatmap:update', payload);
      await heatmapCacheService.incrMetric('broadcasts');
    }

    logger.debug({ cells: batch.length }, 'Heatmap broadcast flushed');
  }

  emitStale(cityId: string, categoryId: string | null): void {
    const gateway = getSocketGateway();
    if (!gateway) return;
    const payload = {
      type: 'heatmap:stale',
      cityId,
      categoryId,
      updatedAt: new Date().toISOString(),
    };
    if (categoryId) {
      gateway.emitToRoom(HEATMAP_ROOMS.cityCategory(cityId, categoryId), 'heatmap:stale', payload);
    } else {
      gateway.emitToRoom(HEATMAP_ROOMS.city(cityId), 'heatmap:stale', payload);
    }
    gateway.emitToRoom(HEATMAP_ROOMS.admin(), 'admin:heatmap:update', payload);
  }

  emitConfigurationUpdate(input: {
    scope: string;
    scopeKey: string;
    cityId: string | null;
    zoneId: string | null;
    categoryId: string | null;
    version: number;
    configId: string | null;
  }): void {
    const gateway = getSocketGateway();
    if (!gateway) return;
    const payload = {
      type: 'heatmap:config.updated',
      scope: input.scope,
      scopeKey: input.scopeKey,
      cityId: input.cityId,
      zoneId: input.zoneId,
      categoryId: input.categoryId,
      version: input.version,
      updatedAt: new Date().toISOString(),
    };
    gateway.emitToRoom(HEATMAP_ROOMS.admin(), 'heatmap:config.updated', payload);
    gateway.emitToRoom(HEATMAP_ROOMS.admin(), 'admin:heatmap:configuration:update', payload);
    if (input.cityId) {
      gateway.emitToRoom(HEATMAP_ROOMS.city(input.cityId), 'heatmap:config.updated', payload);
      gateway.emitToRoom(HEATMAP_ROOMS.city(input.cityId), 'admin:heatmap:configuration:update', payload);
    }
  }
}

export const heatmapBroadcastService = new HeatmapBroadcastService();
