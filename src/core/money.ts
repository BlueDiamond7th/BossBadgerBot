import { requireRule } from './errors.ts';
import { BOSSES, bossById, DEFAULT_CRYSTAL_PRICES, priceKey, partyLimit } from './catalog.ts';
import type { Boss, Party, Prices } from './types.ts';

export const MAX_MESO=1_000_000_000_000;
export const MAX_MEMBERS=6;
// Accepts "4890만", "4억 6500만", "1,230,000,000" and plain digits.
export function parseMeso(input: unknown): number {
  const raw=String(input??'').replace(/[,\s]/g,'').replace(/메소$/,'');
  requireRule(raw.length>0&&raw.length<=30,'금액을 입력해 주세요. 예: 4억 6500만, 1230000000');
  let total=0,rest=raw;
  for(const [unit,size] of [['조',1_000_000_000_000],['억',100_000_000],['만',10_000]] as const) {
    const at=rest.indexOf(unit);
    if(at<0) continue;
    const part=rest.slice(0,at);
    requireRule(/^\d+(\.\d+)?$/.test(part),'금액 형식을 확인해 주세요. 예: 4억 6500만');
    total+=Math.round(Number(part)*size);rest=rest.slice(at+1);
  }
  if(rest) {requireRule(/^\d+$/.test(rest),'금액 형식을 확인해 주세요. 예: 4억 6500만');total+=Number(rest);}
  requireRule(Number.isSafeInteger(total)&&total>0&&total<=MAX_MESO,'금액은 1메소 이상 1조 메소 이하로 입력해 주세요.');
  return total;
}
export function formatMeso(value: unknown): string {
  const n=Math.floor(Number(value));
  if(!Number.isFinite(n)) return '-';
  const eok=Math.floor(n/100_000_000),man=Math.floor(n%100_000_000/10_000),rest=n%10_000;
  const parts: string[]=[];
  if(eok) parts.push(`${eok.toLocaleString('ko-KR')}억`);
  if(man) parts.push(`${man.toLocaleString('ko-KR')}만`);
  if(rest||!parts.length) parts.push(rest.toLocaleString('ko-KR'));
  return `${parts.join(' ')} 메소`;
}

// Distribution: net = price × fee, each person (distributor included) = net × ratio ÷ Σratio × fee.
// fee is 0.95, or 0.97 with the MVP auction-fee discount. Ratios are 1~9, everyone starts at 1.
export const MAX_SPLIT=6;
export const equalRatios=(n: number): number[]=>Array(Math.max(1,n)).fill(1);
export function validRatios(ratios: unknown,n: number|undefined=Array.isArray(ratios)?ratios.length:undefined): ratios is number[] {
  return Array.isArray(ratios)&&ratios.length===n&&n>=1&&n<=MAX_SPLIT&&ratios.every(r=>Number.isInteger(r)&&r>=1&&r<=9);
}
// "2111" ⇄ [2,1,1,1] for button IDs.
export function parseRatios(text: unknown): number[] {
  requireRule(/^[1-9]{1,6}$/.test(String(text??'')),'분배 비율을 다시 선택해 주세요.');
  return [...String(text)].map(Number);
}
export interface Split { price: number; fee: number; net: number; total: number; ratios: number[]; shares: number[] }
export function splitShares(price: number,ratios: number[],mvp=false): Split {
  requireRule(validRatios(ratios),'분배 비율은 1~9, 인원은 1~6명이어야 해요.');
  const fee=mvp?0.97:0.95,net=Math.floor(price*fee),total=ratios.reduce((a,b)=>a+b,0);
  return {price,fee,net,total,ratios,shares:ratios.map(r=>Math.floor(net*r/total*fee))};
}
// Equal-split summary kept for callers that show "1인" amounts.
export function distribution(price: number,memberCount: number) {
  const n=Math.max(1,memberCount),r=equalRatios(n),normal=splitShares(price,r),mvp=splitShares(price,r,true);
  return {price,memberCount:n,net:normal.net,mvpNet:mvp.net,share:normal.shares[0],mvpShare:mvp.shares[0]};
}

// Crystal income for one party: price divided by party size, capped by the boss's max party size.
export interface RevenueLine { boss: Boss|undefined; difficulty: string; price: number|null; divisor?: number; share?: number }
export function partyRevenue(party: Party,prices: Prices): {lines: RevenueLine[]; weekly: number; monthly: number; size: number} {
  const size=Math.max(1,party.characterIds.length);
  const lines: RevenueLine[]=[];let weekly=0,monthly=0;
  for(const b of party.bosses) {
    const boss=bossById(b.bossId),price=prices[priceKey(b.bossId,b.difficulty)];
    if(!boss||!price) {lines.push({boss,difficulty:b.difficulty,price:null});continue;}
    const divisor=Math.min(size,partyLimit(boss,b.difficulty)),share=Math.floor(price/divisor);
    if(boss.monthly) monthly+=share;else weekly+=share;
    lines.push({boss,difficulty:b.difficulty,price,divisor,share});
  }
  return {lines,weekly,monthly,size};
}

export const pricedBosses=()=>BOSSES.map(b=>({...b,priced:b.difficulties.filter(d=>priceKey(b.id,d) in DEFAULT_CRYSTAL_PRICES)})).filter(b=>b.priced.length);
