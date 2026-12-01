import { formatMeso } from '../../core/money.ts';
import * as view from '../views/index.ts';
import type { Ctx } from '../../core/types.ts';
import type { Kit, Outcome } from '../kit.ts';

// /결정석
export async function priceCommand(k: Kit,i: any,ctx: Ctx,rid: string): Promise<Outcome> {
  const {prices,need}=k;
  const sub=i.options.getSubcommand(),get=n=>i.options.getString(n);
  let payload: any;
  const book=need(prices,'결정석 가격');
  if(sub==='가격표') payload=view.priceTable(book.all(ctx.guildId));
  if(sub==='가격수정') {const r=book.set(ctx,get('보스'),get('난이도'),get('가격'));payload={...view.priceTable(book.all(ctx.guildId)),content:`${r.difficulty} ${r.boss!.name} 결정석 가격을 ${formatMeso(r.before)} → ${formatMeso(r.price)}(으)로 수정했어요.`};}
  return {payload};
}
