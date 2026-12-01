import { priceKey, bossById, partyLimit } from './catalog.ts';
import type { Prices } from './types.ts';

// Boss clear records as stored per week, and the crystal share each clear is worth.
export type Period='current'|'last';
export interface ClearedBoss { name: string; bossId: string|null; difficulty: string; monthly: boolean; partySize?: number }
export interface BossRecord {
  characterId: string; characterName: string; ownerId: string; period: Period|null; week: string; day: string;
  collectedAt: number; final: boolean; clearCount: number|null; clearLimit: number|null; cleared: ClearedBoss[];
}
/** A saved week in boss_history. `rev` counts party-size edits for optimistic locking. */
export interface SavedWeek { week: string; savedBy: string; savedAt: number; rev?: number; day: string; collectedAt: number; final: boolean; clearCount: number|null; clearLimit: number|null; cleared: ClearedBoss[]; characterId: string }
export interface WeekOption { week: string; saved: boolean; period: Period|null; data?: SavedWeek }

// Unknown bosses (not in the catalog) can still be split up to 6.
export const entryLimit=(b: Pick<ClearedBoss,'bossId'|'difficulty'>): number=>{const boss=b.bossId&&bossById(b.bossId);return boss?partyLimit(boss,b.difficulty):6;};
export const entryPrice=(b: Pick<ClearedBoss,'bossId'|'difficulty'>,prices: Prices): number=>b.bossId?prices[priceKey(b.bossId,b.difficulty)]??0:0;
// One clear's crystal share: price divided by the chosen party size (1 when not chosen).
export const entryShare=(b: Pick<ClearedBoss,'bossId'|'difficulty'|'partySize'>,prices: Prices): number=>Math.floor(entryPrice(b,prices)/(b.partySize??1));
export function clearedValue(cleared: ClearedBoss[],prices: Prices): number {
  return cleared.reduce((sum,b)=>sum+entryShare(b,prices),0);
}
