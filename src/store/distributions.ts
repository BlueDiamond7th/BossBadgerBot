import { requireRule } from '../core/errors.ts';
import type { Repository } from './repository.ts';
import type { PartyService } from './party-service.ts';
import type { Clock, Ctx, Party, Row } from '../core/types.ts';
import type { DatabaseSync } from 'node:sqlite';
import { parseMeso, MAX_MESO, MAX_MEMBERS, MAX_SPLIT, equalRatios, validRatios, LEGACY_FORMULA, CURRENT_FORMULA } from '../core/money.ts';
import type { Formula } from '../core/money.ts';

function parseMembers(value: unknown): number {
  const n=typeof value==='number'?value:Number(String(value??'').trim().replace(/명$/,''));
  requireRule(Number.isInteger(n)&&n>=1&&n<=MAX_MEMBERS,`파티원 수는 1~${MAX_MEMBERS} 사이 정수로 입력해 주세요.`);
  return n;
}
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
  /** Which split formula this record is shown with; records made before the change keep the old one. */
  formula: Formula;
  memberCount: number; memberIds: string[]; ratios: number[]; members: DistributionMember[]|null; messageId: string|null;
  createdBy: string; createdAt: number; updatedAt: number; edits: number;
}
export interface DistributionChanges { item?: string|null; price?: number|string|null; memberCount?: number|string|null; mvp?: boolean|null; ratios?: number[]|null }
// The named distributor and the person who registered the record may change it.
export const canEdit=(record: Pick<Distribution,'sellerId'|'createdBy'>,userId: string)=>record.sellerId===userId||record.createdBy===userId;
export const EDIT_RULE='분배자 또는 기록을 등록한 사람만 수정할 수 있어요.';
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
    // Records saved before the formula column existed were calculated with the old formula; pin them to it.
    if(!columns.has('formula')) {this.db.exec('ALTER TABLE distributions ADD COLUMN formula INTEGER');this.db.prepare('UPDATE distributions SET formula=? WHERE formula IS NULL').run(LEGACY_FORMULA);}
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
    this.db.prepare(`INSERT OR IGNORE INTO distributions(id,guild_id,thread_id,party_id,seller_id,item,price,mvp,member_count,member_ids,created_by,created_at,updated_at,ratios_json,members_json,formula)
      VALUES(?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?)`).run(rid,ctx.guildId,ctx.threadId,party.id,sellerId,record.item,record.price,n,JSON.stringify([...owners]),ctx.userId,now,now,JSON.stringify(equalRatios(n)),JSON.stringify(members.slice(0,n)),CURRENT_FORMULA);
    return this.get(ctx,rid);
  }
  get(ctx: Ctx,id: string): Distribution {
    const row=this.db.prepare('SELECT * FROM distributions WHERE id=? AND guild_id=? AND thread_id=?').get(id,ctx.guildId,ctx.threadId) as Row|undefined;
    requireRule(row,'분배 기록을 찾을 수 없어요.','NOT_FOUND');
    const party=this.service.snapshot(ctx).parties.find(p=>p.id===row.party_id);
    return {id:row.id,partyId:row.party_id,partyName:party?.name??'삭제된 파티',sellerId:row.seller_id,item:row.item,price:row.price,mvp:Boolean(row.mvp),formula:row.formula===CURRENT_FORMULA?CURRENT_FORMULA:LEGACY_FORMULA,memberCount:row.member_count,memberIds:JSON.parse(row.member_ids),ratios:validRatios(JSON.parse(row.ratios_json??'null'),row.member_count)?JSON.parse(row.ratios_json):equalRatios(row.member_count),members:(m=>Array.isArray(m)&&m.length===row.member_count?m:null)(JSON.parse(row.members_json??'null')),messageId:row.message_id??null,createdBy:row.created_by,createdAt:row.created_at,updatedAt:row.updated_at,edits:(this.db.prepare('SELECT COUNT(*) AS n FROM distribution_edits WHERE distribution_id=?').get(row.id) as Row).n};
  }
  list(ctx: Ctx,partyId: string): Distribution[] {
    return (this.db.prepare('SELECT id FROM distributions WHERE guild_id=? AND thread_id=? AND party_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100').all(ctx.guildId,ctx.threadId,partyId) as Row[]).map(r=>this.get(ctx,r.id));
  }
  edits(id: string): Row[] {return this.db.prepare('SELECT * FROM distribution_edits WHERE distribution_id=? ORDER BY id DESC LIMIT 20').all(id) as Row[];}
  // Only the seller can change item, price, member count or the MVP discount; each change is logged.
  update(ctx: Ctx,id: string,changes: DistributionChanges): Distribution {
    const before=this.get(ctx,id);
    requireRule(canEdit(before,ctx.userId),EDIT_RULE,'FORBIDDEN');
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
