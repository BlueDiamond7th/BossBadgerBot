import { ActionRowBuilder, ButtonStyle, StringSelectMenuBuilder, UserSelectMenuBuilder, LabelBuilder, ModalBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { formatMeso, splitShares, equalRatios, MAX_SPLIT } from '../../core/money.ts';
import type { Split } from '../../core/money.ts';
import type { Distribution } from '../../store/distributions.ts';
import type { Party } from '../../core/types.ts';
import { base, button, home, pager, paginate, row, safe, truncate } from './common.ts';
import type { View } from './common.ts';

// ---- 분배금 ----
const LETTERS='ABCDEF';
export const PRICE_SITE='[메이플 증권](https://mitemprice.kr) (스카니아 기준)';
// "B · 비율 1 : 2억 2,848만 1,012 메소 (보낼 금액 2억 4,050만 6,329)"; the distributor keeps the rest.
const splitLines=(labels: string[],split: Split)=>labels.map((label,i)=>`**${label}**${i===split.distributor?' (분배자)':''} · 비율 ${split.ratios[i]} : **${formatMeso(split.shares[i])}**${i===split.distributor?'':` (보낼 금액 ${formatMeso(split.sends[i])})`}`);
const even=(split: Split)=>split.ratios.every(r=>r===split.ratios[0]);
const formulaField=(split: Split)=>({name:'계산식',value:even(split)
  ?`모두 같은 금액 = 거래금 × 0.9025 ÷ (${split.ratios.length} − 0.05)\n보낼 금액 = 받을 금액 ÷ 0.95 (받는 사람이 경매장 수수료 5%를 내요)`
  :`각자 받을 금액 = 거래금 × 0.9025 × 비율 ÷ (${split.total} − 0.05 × 분배자 비율 ${split.ratios[split.distributor]})\n보낼 금액 = 받을 금액 ÷ 0.95 (받는 사람이 경매장 수수료 5%를 내요)`});
// ---- 분배금 계산 (party-free calculator; state lives in button IDs, nothing is stored) ----
// The trailing ":0" is the old MVP flag; it is kept so buttons on older messages still parse.
export function calcModal() {
  return new ModalBuilder().setCustomId('mp:modal:calc').setTitle('분배금 계산').addLabelComponents(
    new LabelBuilder().setLabel('거래금 (경매장 판매 금액)').setDescription('예: 25억, 4억 6500만, 2500000000').setTextInputComponent(new TextInputBuilder().setCustomId('price').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30)),
    new LabelBuilder().setLabel('분배 인원수').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('members').setMinValues(1).setMaxValues(1).addOptions(Array.from({length:MAX_SPLIT},(_,i)=>({label:`${i+1}명`,value:String(i+1),default:i===1})))));
}
const calcState=({price,ratios}: CalcState)=>`${price}:${ratios.join('')}:0`;
export interface CalcState { price: number; ratios: number[] }
export function calcCard(state: CalcState,notice: string|null=null): View {
  const split=splitShares(state.price,state.ratios),labels=[...LETTERS.slice(0,state.ratios.length)];
  const emb=base().setTitle('분배금 계산 결과').setDescription(`거래금 **${formatMeso(state.price)}** → 분배자 실수령 **${formatMeso(split.net)}** (수수료 5%)\n\n${splitLines(labels,split).join('\n')}`)
    .addFields(formulaField(split)).setFooter({text:'A가 분배자예요 · 비율은 1~9 · 기록은 저장하지 않아요. 파티 기록은 파티 화면의 분배수익 추가를 이용하세요.'});
  return {content:notice,embeds:[emb],components:[row(button(`mp:calcadj:${calcState(state)}`,'분배 비율 조정',ButtonStyle.Primary)),home()],allowedMentions:{parse:[]}};
}
// Shared ratio editor: pick a person, pick 1~9, then reset or apply. Draft ratios ride in the button IDs.
export function ratioEditor({title,labels,ratios,target=null,ids,price}: {title: string; labels: string[]; ratios: number[]; target?: number|null; ids: {pick: string; set: (target: number)=>string; reset: string; apply: string}; price: number},notice: string|null=null): View {
  const split=splitShares(price,ratios);
  const emb=base().setTitle(title).setDescription(`${labels.map((label,i)=>`${i===target?'▶ ':''}**${label}**${i===0?' (분배자)':''} · 비율 ${ratios[i]} : ${formatMeso(split.shares[i])}`).join('\n')}`)
    .setFooter({text:'대상을 고르고 비율(1~9)을 정한 뒤 비율 반영을 눌러 주세요.'});
  const components=[row(new StringSelectMenuBuilder().setCustomId(ids.pick).setPlaceholder('비율을 바꿀 사람').addOptions(labels.map((label,i)=>({label:truncate(label),value:String(i),default:i===target}))))];
  if(target!==null) components.push(row(new StringSelectMenuBuilder().setCustomId(ids.set(target)).setPlaceholder(`${truncate(labels[target],60)} 비율`).addOptions(Array.from({length:9},(_,k)=>({label:`비율 ${k+1}`,value:String(k+1),default:ratios[target]===k+1})))));
  components.push(row(button(ids.reset,'비율 초기화'),button(ids.apply,'비율 반영',ButtonStyle.Primary)),home());
  return {content:notice,embeds:[emb],components,allowedMentions:{parse:[]}};
}
export function calcRatioEditor(state: CalcState,target: number|null=null): View {
  const st=calcState(state),ones=equalRatios(state.ratios.length).join('');
  return ratioEditor({title:'분배 비율 조정',labels:[...LETTERS.slice(0,state.ratios.length)],ratios:state.ratios,target,price:state.price,
    ids:{pick:`mp:calcpick:${st}`,set:i=>`mp:calcratio:${st}:${i}`,reset:`mp:calcadj:${state.price}:${ones}:0`,apply:`mp:calcshow:${st}`}});
}
// ---- 분배수익 추가 (party only, stored) ----
export function distAddModal(partyId: string) {
  return new ModalBuilder().setCustomId(`mp:modal:distadd:${partyId}`).setTitle('분배수익 추가')
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`시세 참고: ${PRICE_SITE}`))
    .addLabelComponents(
    new LabelBuilder().setLabel('분배자').setDescription('파티에 캐릭터가 편성된 사람만 선택할 수 있어요.').setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('seller').setMinValues(1).setMaxValues(1)),
    new LabelBuilder().setLabel('거래 품목').setTextInputComponent(new TextInputBuilder().setCustomId('item').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60).setPlaceholder('예: 미트라의 분노')),
    new LabelBuilder().setLabel('거래금 (경매장 판매 금액)').setTextInputComponent(new TextInputBuilder().setCustomId('price').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30).setPlaceholder('예: 25억 또는 2500000000')));
}
const recordLabels=record=>record.members?record.members.map(m=>m.name):[...LETTERS.slice(0,record.memberCount)];
export function distRatioEditor(record: Distribution,ratios: number[]=record.ratios,target: number|null=null): View {
  const draft=ratios.join(''),ones=equalRatios(record.memberCount).join('');
  return ratioEditor({title:`분배수익 조정 · ${record.item}`,labels:recordLabels(record),ratios,target,price:record.price,
    ids:{pick:`mp:drpick:${record.id}:${draft}`,set:i=>`mp:drratio:${record.id}:${draft}:${i}`,reset:`mp:dradj:${record.id}:${ones}`,apply:`mp:drapply:${record.id}:${draft}`}});
}
export function distModal(customId: string,record: Distribution|null=null) {
  const modal=new ModalBuilder().setCustomId(customId).setTitle(record?'분배 기록 수정':'분배 품목 입력').addComponents(
    row(new TextInputBuilder().setCustomId('item').setLabel('거래 품목').setPlaceholder('예: 미트라의 분노').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60)),
    row(new TextInputBuilder().setCustomId('price').setLabel('거래금 (경매장 판매 금액)').setPlaceholder('예: 25억 또는 2500000000').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30)));
  // Prefill only when editing; Discord rejects empty prefilled values.
  if(record) {
    const [item,price]=modal.components.map((r: any)=>r.components[0]);item.setValue(record.item);price.setValue(String(record.price));
    modal.addComponents(row(new TextInputBuilder().setCustomId('members').setLabel('파티원 수 n (판매자 포함)').setPlaceholder('1~6').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(2).setValue(String(record.memberCount))));
  }
  return modal;
}
export function distCard(record: Distribution): View {
  const split=splitShares(record.price,record.ratios);
  const emb=base().setTitle(`분배수익 · ${safe(record.partyName)}`).setDescription(`분배자 <@${record.sellerId}>\n거래 품목 : **${safe(record.item)}**\n거래금 **${formatMeso(record.price)}** → 분배자 실수령 **${formatMeso(split.net)}** (수수료 5%)\n\n${splitLines(recordLabels(record).map(safe),split).join('\n')}`)
    .addFields(formulaField(split))
    .setFooter({text:`${record.memberCount}명 분배${record.edits?` · 수정 ${record.edits}회`:''} · 수정·비율 조정은 분배자만`});
  return {embeds:[emb],components:[row(button(`mp:distedit:${record.id}`,'수정'),button(`mp:dradj:${record.id}:${record.ratios.join('')}`,'분배수익 조정',ButtonStyle.Primary))],allowedMentions:{parse:[]}};
}
export function distList(p: Party,records: Distribution[],page=0): View {
  const view=paginate(records,page,10),components: ActionRowBuilder<any>[]=[];
  if(view.items.length) components.push(row(new StringSelectMenuBuilder().setCustomId('mp:distopen').setPlaceholder('분배 기록 열기').addOptions(view.items.map(r=>({label:truncate(`${r.item} · ${formatMeso(r.price)}`),value:r.id,description:truncate(new Date(r.createdAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}))})))));
  components.push(pager(`mp:distlist:${p.id}`,view.page,view.pages),row(button(`mp:dist:${p.id}`,'새 분배',ButtonStyle.Primary),button(`mp:detail:${p.id}`,'파티로 돌아가기')),home());
  return {embeds:[base().setTitle(`${safe(p.name)} · 분배 기록`).setDescription(view.items.map(r=>`**${safe(r.item)}** · ${formatMeso(r.price)} · 판매자 <@${r.sellerId}>`).join('\n')||'분배 기록이 없어요.').setFooter({text:`${view.page+1}/${view.pages} 페이지 · 총 ${view.total}건`})],components,allowedMentions:{parse:[]}};
}
export const backToParty=(id: string)=>row(button(`mp:detail:${id}`,'파티로 돌아가기'));
