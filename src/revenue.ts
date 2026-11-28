import { requireRule } from './errors.ts';
import { BOSSES, bossById, DEFAULT_CRYSTAL_PRICES, priceKey, partyLimit } from './catalog.ts';
import type { Repository } from './repository.ts';
import type { PartyService } from './service.ts';
import type { Boss, Clock, Ctx, Party, Prices, Row } from './types.ts';
import type { DatabaseSync } from 'node:sqlite';

export const MAX_MESO=1_000_000_000_000;
export const MAX_MEMBERS=6;
function parseMembers(value: unknown): number {
  const n=typeof value==='number'?value:Number(String(value??'').trim().replace(/명$/,''));
  requireRule(Number.isInteger(n)&&n>=1&&n<=MAX_MEMBERS,`파티원 수는 1~${MAX_MEMBERS} 사이 정수로 입력해 주세요.`);
  return n;
}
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

export interface PriceTable { prices: Prices; overrides: Set<string> }
export class PriceBook {
  db: DatabaseSync;
  now: Clock;
  constructor(repository: Repository,now: Clock=()=>Date.now()) {
    this.db=repository.db;this.now=now;
    this.db.exec(`CREATE TABLE IF NOT EXISTS crystal_prices (
      guild_id TEXT NOT NULL, boss_key TEXT NOT NULL, price INTEGER NOT NULL,
      updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(guild_id,boss_key));`);
  }
  all(guildId: string): PriceTable {
    const prices={...DEFAULT_CRYSTAL_PRICES},overrides=new Set<string>();
    for(const row of this.db.prepare('SELECT boss_key,price FROM crystal_prices WHERE guild_id=?').all(guildId) as Row[]) {prices[row.boss_key]=row.price;overrides.add(row.boss_key);}
    return {prices,overrides};
  }
  set(ctx: Ctx,bossId: string,difficulty: string,price: number|string) {
    const boss=bossById(bossId);
    requireRule(boss?.difficulties.includes(difficulty),'해당 보스의 지원 난이도를 선택해 주세요.');
    const key=priceKey(bossId,difficulty);
    requireRule(key in DEFAULT_CRYSTAL_PRICES,'노말 진 힐라 이하 보스는 솔플로 가정해 결정석 가격을 관리하지 않아요.','NOT_PRICED');
    const value=typeof price==='number'?price:parseMeso(price);
    requireRule(Number.isSafeInteger(value)&&value>0&&value<=MAX_MESO,'금액은 1메소 이상 1조 메소 이하로 입력해 주세요.');
    const before=this.all(ctx.guildId).prices[key];
    this.db.prepare(`INSERT INTO crystal_prices VALUES(?,?,?,?,?)
      ON CONFLICT(guild_id,boss_key) DO UPDATE SET price=excluded.price,updated_by=excluded.updated_by,updated_at=excluded.updated_at`).run(ctx.guildId,key,value,ctx.userId,this.now());
    return {boss,difficulty,before,price:value};
  }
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

const text=(value: unknown,label: string,max: number): string=>{
  requireRule(typeof value==='string'&&value.trim().length>0,`${label}을(를) 입력해 주세요.`);
  const v=value.trim().normalize('NFC');
  requireRule(v.length<=max,`${label}은(는) ${max}자 이내로 입력해 주세요.`);
  requireRule(!/[\x00-\x1f\x7f]/u.test(v),`${label}에 줄바꿈이나 제어문자를 넣을 수 없어요.`);
  return v;
};
export interface DistributionMember { characterId: string; name: string; ownerId: string }
export interface Distribution {
  id: string; partyId: string; partyName: string; sellerId: string; item: string; price: number; mvp: boolean;
  memberCount: number; memberIds: string[]; ratios: number[]; members: DistributionMember[]|null; messageId: string|null;
  createdBy: string; createdAt: number; updatedAt: number; edits: number;
}
export interface DistributionChanges { item?: string|null; price?: number|string|null; memberCount?: number|string|null; mvp?: boolean|null; ratios?: number[]|null }
export class DistributionBook {
  db: DatabaseSync;
  service: PartyService;
  now: Clock;
  constructor({repository,service,now=()=>Date.now()}: {repository: Repository; service: PartyService; now?: Clock}) {
    this.db=repository.db;this.service=service;this.now=now;
    this.db.exec(`CREATE TABLE IF NOT EXISTS distributions (
      id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, thread_id TEXT NOT NULL, party_id TEXT NOT NULL,
      seller_id TEXT NOT NULL, item TEXT NOT NULL, price INTEGER NOT NULL, mvp INTEGER NOT NULL DEFAULT 0,
      member_count INTEGER NOT NULL, member_ids TEXT NOT NULL, created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS distributions_party ON distributions(guild_id,thread_id,party_id,created_at);
      CREATE TABLE IF NOT EXISTS distribution_edits (
      id INTEGER PRIMARY KEY AUTOINCREMENT, distribution_id TEXT NOT NULL, editor_id TEXT NOT NULL,
      edited_at INTEGER NOT NULL, before_json TEXT NOT NULL, after_json TEXT NOT NULL);`);
    const columns=new Set((this.db.prepare('PRAGMA table_info(distributions)').all() as Row[]).map(c=>c.name));
    for(const [name,type] of [['ratios_json','TEXT'],['members_json','TEXT'],['message_id','TEXT']]) if(!columns.has(name)) this.db.exec(`ALTER TABLE distributions ADD COLUMN ${name} ${type}`);
  }
  // Seller must own an active character in the party; Discord membership is checked by the caller.
  partyMembers(ctx: Ctx,partyId: string): {party: Party; owners: Set<string>} {
    const s=this.service.snapshot(ctx),p=s.parties.find(p=>p.id===partyId&&!p.archived);
    requireRule(p,'이 채널에서 활성 파티를 찾을 수 없어요.','NOT_FOUND');
    const owners=new Set(p.characterIds.map(id=>s.characters.find(c=>c.id===id)?.ownerId).filter((o): o is string=>Boolean(o)));
    return {party:p,owners};
  }
  requireSeller(ctx: Ctx,partyId: string,sellerId: string) {
    const {party,owners}=this.partyMembers(ctx,partyId);
    requireRule(owners.has(sellerId),'해당 파티의 인원이 아닙니다.','NOT_PARTY_MEMBER');
    return {party,owners};
  }
  create(ctx: Ctx,{partyId,sellerId,item,price}: {partyId: string; sellerId: string; item: string; price: number|string},rid: string): Distribution {
    const {party,owners}=this.requireSeller(ctx,partyId,sellerId);
    const record={id:rid,item:text(item,'거래 품목',60),price:typeof price==='number'?price:parseMeso(price)};
    requireRule(Number.isSafeInteger(record.price)&&record.price>0&&record.price<=MAX_MESO,'금액은 1메소 이상 1조 메소 이하로 입력해 주세요.');
    const now=this.now(),state=this.service.snapshot(ctx);
    // Snapshot the party's characters, distributor first, so ratios can be set per character later.
    const members: DistributionMember[]=party.characterIds.map(id=>state.characters.find(c=>c.id===id)).filter(c=>c!==undefined).map(c=>({characterId:c.id,name:c.name,ownerId:c.ownerId}));
    members.sort((a,b)=>Number(b.ownerId===sellerId)-Number(a.ownerId===sellerId));
    const n=Math.max(1,Math.min(MAX_SPLIT,members.length||party.characterIds.length));
    // The request id doubles as the record id, so Discord retries do not create duplicates.
    this.db.prepare(`INSERT OR IGNORE INTO distributions(id,guild_id,thread_id,party_id,seller_id,item,price,mvp,member_count,member_ids,created_by,created_at,updated_at,ratios_json,members_json)
      VALUES(?,?,?,?,?,?,?,0,?,?,?,?,?,?,?)`).run(rid,ctx.guildId,ctx.threadId,party.id,sellerId,record.item,record.price,n,JSON.stringify([...owners]),ctx.userId,now,now,JSON.stringify(equalRatios(n)),JSON.stringify(members.slice(0,n)));
    return this.get(ctx,rid);
  }
  get(ctx: Ctx,id: string): Distribution {
    const row=this.db.prepare('SELECT * FROM distributions WHERE id=? AND guild_id=? AND thread_id=?').get(id,ctx.guildId,ctx.threadId) as Row|undefined;
    requireRule(row,'분배 기록을 찾을 수 없어요.','NOT_FOUND');
    const party=this.service.snapshot(ctx).parties.find(p=>p.id===row.party_id);
    return {id:row.id,partyId:row.party_id,partyName:party?.name??'삭제된 파티',sellerId:row.seller_id,item:row.item,price:row.price,mvp:Boolean(row.mvp),memberCount:row.member_count,memberIds:JSON.parse(row.member_ids),ratios:validRatios(JSON.parse(row.ratios_json??'null'),row.member_count)?JSON.parse(row.ratios_json):equalRatios(row.member_count),members:(m=>Array.isArray(m)&&m.length===row.member_count?m:null)(JSON.parse(row.members_json??'null')),messageId:row.message_id??null,createdBy:row.created_by,createdAt:row.created_at,updatedAt:row.updated_at,edits:(this.db.prepare('SELECT COUNT(*) AS n FROM distribution_edits WHERE distribution_id=?').get(row.id) as Row).n};
  }
  list(ctx: Ctx,partyId: string): Distribution[] {
    return (this.db.prepare('SELECT id FROM distributions WHERE guild_id=? AND thread_id=? AND party_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100').all(ctx.guildId,ctx.threadId,partyId) as Row[]).map(r=>this.get(ctx,r.id));
  }
  edits(id: string): Row[] {return this.db.prepare('SELECT * FROM distribution_edits WHERE distribution_id=? ORDER BY id DESC LIMIT 20').all(id) as Row[];}
  // Only the seller can change item, price, member count or the MVP discount; each change is logged.
  update(ctx: Ctx,id: string,changes: DistributionChanges): Distribution {
    const before=this.get(ctx,id);
    requireRule(before.sellerId===ctx.userId,'판매자로 지정된 사람만 수정할 수 있어요.','FORBIDDEN');
    const memberCount=changes.memberCount!=null?parseMembers(changes.memberCount):before.memberCount;
    // A new head count resets everyone to ratio 1 unless new ratios are given.
    const ratios=changes.ratios??(memberCount===before.memberCount?before.ratios:equalRatios(memberCount));
    requireRule(validRatios(ratios,memberCount),'분배 비율은 사람마다 1~9로 정해 주세요.');
    const after={item:changes.item!=null?text(changes.item,'거래 품목',60):before.item,price:changes.price!=null?(typeof changes.price==='number'?changes.price:parseMeso(changes.price)):before.price,memberCount,mvp:changes.mvp!=null?Boolean(changes.mvp):before.mvp,ratios};
    requireRule(Number.isSafeInteger(after.price)&&after.price>0&&after.price<=MAX_MESO,'금액은 1메소 이상 1조 메소 이하로 입력해 주세요.');
    const pick=(r: {item: string; price: number; memberCount: number; mvp: boolean; ratios: number[]})=>({item:r.item,price:r.price,memberCount:r.memberCount,mvp:r.mvp,ratios:r.ratios});
    if(JSON.stringify(pick(after))===JSON.stringify(pick(before))) return before;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE distributions SET item=?,price=?,member_count=?,mvp=?,ratios_json=?,updated_at=? WHERE id=?').run(after.item,after.price,after.memberCount,after.mvp?1:0,JSON.stringify(after.ratios),this.now(),id);
      this.db.prepare('INSERT INTO distribution_edits(distribution_id,editor_id,edited_at,before_json,after_json) VALUES(?,?,?,?,?)').run(id,ctx.userId,this.now(),JSON.stringify(pick(before)),JSON.stringify(after));
      this.db.exec('COMMIT');
    } catch(error) {this.db.exec('ROLLBACK');throw error;}
    return this.get(ctx,id);
  }
  setMessage(ctx: Ctx,id: string,messageId: string): void {this.db.prepare('UPDATE distributions SET message_id=? WHERE id=? AND guild_id=? AND thread_id=?').run(messageId,id,ctx.guildId,ctx.threadId);}

}
