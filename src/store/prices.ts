import { requireRule } from '../core/errors.ts';
import { bossById, DEFAULT_CRYSTAL_PRICES, priceKey } from '../core/catalog.ts';
import type { Repository } from './repository.ts';
import type { Clock, Ctx, Prices, Row } from '../core/types.ts';
import type { DatabaseSync } from 'node:sqlite';
import { parseMeso, MAX_MESO } from '../core/money.ts';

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
