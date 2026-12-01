import { BOSSES, priceKey, partyLimit } from '../../core/catalog.ts';
import { formatMeso, pricedBosses } from '../../core/money.ts';
import type { PriceTable } from '../../store/prices.ts';
import { ansiChunks, base, bossBadge, home } from './common.ts';
import type { View } from './common.ts';

// ---- 결정석 가격표 ----
// One line per boss difficulty, cheapest first: "[badge] 보스명 · 가격 · 최대 N인".
export function priceTable({prices,overrides}: PriceTable): View {
  const rows=pricedBosses().flatMap(b=>b.priced.map(d=>({b,d,key:priceKey(b.id,d)}))).sort((x,y)=>prices[x.key]-prices[y.key]||BOSSES.indexOf(x.b)-BOSSES.indexOf(y.b));
  const lines=rows.map(({b,d,key})=>`${bossBadge(d,b.name)} · ${formatMeso(prices[key])} · ${partyLimit(b,d)}인${b.monthly?' · 월간':''}${overrides.has(key)?' ✏️':''}`);
  const chunks=ansiChunks(lines);
  const emb=base().setTitle('결정석 가격표').setDescription(`가격이 낮은 순 · ${rows.length}개 · 인원은 결정석을 나누는 최대 인원`)
    .addFields(chunks.map((value,i)=>({name:chunks.length>1?`가격표 ${i+1}/${chunks.length}`:'가격표',value})))
    .setFooter({text:'✏️ 서버에서 수정한 가격 · /결정석 가격수정 보스 난이도 가격 · 노말 진 힐라 이하는 솔플 가정'});
  return {embeds:[emb],components:[home()],allowedMentions:{parse:[]}};
}
