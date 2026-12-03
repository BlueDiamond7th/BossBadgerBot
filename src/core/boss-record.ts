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

// ---- Editing party sizes for a whole week in one text box ----
// Lines follow the history screen: weekly bosses in saved order, monthly bosses last.
// "1. 하드 선택받은 세렌 (최대 6) : 2" — the user only changes the trailing numbers;
// the leading number says which boss the line is for.
export const displayOrder=(cleared: ClearedBoss[]): number[]=>[...cleared.keys()].sort((a,b)=>Number(cleared[a].monthly)-Number(cleared[b].monthly)||a-b);
export function partySizeLines(cleared: ClearedBoss[]): string {
  return displayOrder(cleared).map((index,n)=>{const b=cleared[index];return `${n+1}. ${b.difficulty} ${b.name}${b.monthly?' (월간)':''} (최대 ${entryLimit(b)}) : ${b.partySize??1}`;}).join('\n');
}
/** Reads the edited text into saved-entry index → size. Removed lines keep their size; any bad line rejects the whole edit. */
export function parsePartySizes(text: string,cleared: ClearedBoss[]): {sizes: Map<number,number>; errors: string[]; changed: number} {
  const order=displayOrder(cleared),sizes=new Map<number,number>(),errors: string[]=[];
  for(const raw of String(text??'').split(/\r?\n/)) {
    const line=raw.trim();if(!line) continue;
    const m=line.match(/^(\d+)\s*[.)]?.*?[:：]\s*(\d+)\s*(?:명|인)?\s*$/);
    if(!m) {errors.push(`"${line.slice(0,40)}": 끝에 ": 인원" 숫자를 남겨 주세요.`);continue;}
    const index=order[Number(m[1])-1],size=Number(m[2]),entry=index===undefined?undefined:cleared[index];
    if(index===undefined||!entry) {errors.push(`${m[1]}번 보스가 없어요.`);continue;}
    if(sizes.has(index)) {errors.push(`${m[1]}번 보스가 두 번 적혀 있어요.`);continue;}
    const limit=entryLimit(entry);
    if(!Number.isInteger(size)||size<1||size>limit) {errors.push(`${m[1]}. ${entry.difficulty} ${entry.name}: 인원은 1~${limit}명이에요.`);continue;}
    sizes.set(index,size);
  }
  const changed=[...sizes].filter(([i,size])=>(cleared[i].partySize??1)!==size).length;
  return {sizes,errors,changed};
}
