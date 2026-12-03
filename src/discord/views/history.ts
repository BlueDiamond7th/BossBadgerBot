import { ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, ModalBuilder, StringSelectMenuBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { formatMeso } from '../../core/money.ts';
import { clearedValue, entryLimit, entryPrice, entryShare, partySizeLines } from '../../core/boss-record.ts';
import type { BossRecord, ClearedBoss, SavedWeek, WeekOption } from '../../core/boss-record.ts';
import type { Character, Prices } from '../../core/types.ts';
import { ansiBlock, base, bossBadge, button, home, pager, paginate, row, safe, strong, truncate } from './common.ts';
import type { View } from './common.ts';
import { stamp } from './spec.ts';

// Same entry pattern as 스펙 변화: pick a character, then open its boss history.
export function bossHistoryPicker(characters: Character[],page=0): View {
  const list=paginate(characters,page,25),components: ActionRowBuilder<any>[]=[];
  if(list.items.length) components.push(row(new StringSelectMenuBuilder().setCustomId('mp:selectbh').setPlaceholder('보스 히스토리를 볼 캐릭터').addOptions(list.items.map(c=>({label:truncate(c.name),value:c.id,description:truncate(`${c.world??'월드 미확인'} · ${c.job??'직업 미확인'}`)})))));
  components.push(pager('mp:bhpicker',list.page,list.pages),home());
  return {content:list.items.length?'보스 히스토리를 볼 캐릭터를 선택하세요. 내 캐릭터와 같은 파티원의 캐릭터만 볼 수 있어요.':'볼 수 있는 캐릭터가 없어요. 캐릭터를 등록하거나 파티에 편성해 주세요.',embeds:[],components,allowedMentions:{parse:[]}};
}

// ---- 보스 기록 ----
// split=true shows how a saved clear is divided: "가격 ÷ N명 = 1인 몫".
// Weekly bosses first and numbered; monthly bosses go last without a number.
// `index` stays the position in the saved list so edits keep pointing at the same entry.
const ordered=cleared=>{
  const rows=cleared.map((b,index)=>({b,index}));let no=0;
  return [...rows.filter(r=>!r.b.monthly),...rows.filter(r=>r.b.monthly)].map(r=>({...r,no:r.b.monthly?null:++no}));
};
// Lines for an ansi block: "1. [badge] 보스명 · 가격 ÷ N명 = 1인 몫"; monthly bosses get "•" and "(월간)".
const clearedLines=(cleared: ClearedBoss[],prices: Prices)=>ordered(cleared).map(({b,no})=>{
  const price=entryPrice(b,prices),size=b.partySize??1;
  return `${no?`${String(no).padStart(2)}.`:' •'} ${bossBadge(b.difficulty,b.name)} (${b.monthly?'월간 · ':''}${size}인) : ${price?strong(formatMeso(entryShare(b,prices))):'가격 없음'}`;
});
const clearedBlock=(cleared: ClearedBoss[],prices: Prices,split: boolean,max: number,empty: string)=>cleared.length?ansiBlock(clearedLines(cleared,prices),max):empty;
const count=(n: number|null,limit: number|null)=>`${n??'?'}/${limit??'?'}`;
// Loaded (not yet saved) week opened from the history: save / skip / refresh / back.
export function bossRecord(record: BossRecord,prices: Prices,{fetched=false,refreshed=null as string|null}={}): View {
  const source=fetched?'방금 API에서 불러왔어요.':`${stamp(record.collectedAt)}에 수집한 캐시예요.${record.final?' (지난 날짜 확정 기록)':''}`;
  const emb=base().setTitle(`${safe(record.characterName)} · ${weekLabel(record.week)} 보스 기록 (저장 전)`).setDescription(`${record.day} 기준 · 주간 보스 ${count(record.clearCount,record.clearLimit)} 클리어\n결정석 가격 합계(1인 기준) **${formatMeso(clearedValue(record.cleared,prices))}**\n${source}\n\n**클리어한 보스 ${record.cleared.length}개**\n${clearedBlock(record.cleared,prices,false,3500,'클리어한 보스가 없어요.')}`)
    .setFooter({text:'Data based on NEXON Open API · 갱신은 등록자의 API 키로 다시 조회해요.'});
  const content=`${refreshed==='cached'?'최근에 수집한 기록이라 다시 조회하지 않았어요. ':''}이 주차 기록을 히스토리에 저장할까요? 저장하면 함께 클리어한 인원을 편집할 수 있어요.`;
  return {content,embeds:[emb],components:[row(button(`mp:bhsave:${record.characterId}:${record.day}:${record.collectedAt}`,'저장',ButtonStyle.Primary),button(`mp:bhskip:${record.characterId}`,'저장 안 함'),button(`mp:bhrefresh:${record.characterId}:${record.period??'current'}`,'갱신'),button(`mp:bhist:${record.characterId}:0`,'히스토리로')),home()],allowedMentions:{parse:[]}};
}
// "11월 2주차 (11/12~11/18)": weeks start on the Thursday reset; n counts that month's Thursdays.
export function weekLabel(week: string): string {
  const d=new Date(`${week}T00:00:00Z`),end=new Date(d.getTime()+6*86400_000),md=x=>`${x.getUTCMonth()+1}/${x.getUTCDate()}`;
  return `${d.getUTCMonth()+1}월 ${Math.ceil(d.getUTCDate()/7)}주차 (${md(d)}~${md(end)})`;
}
// History shows only the week picked in the dropdown. Saved weeks come from the database;
// this week and last week appear as "저장 전" until saved, and picking them loads a preview.
export function bossHistory({character,options}: {character: Character; options: WeekOption[]},prices: Prices,{selected=null as string|null,canEdit=false,notice=null as string|null,page=0}={}): View {
  const current=options.find(o=>o.week===selected&&o.saved),savedCount=options.filter(o=>o.saved).length;
  const emb=base();
  if(current) {
    const w=current.data!;
    emb.setTitle(`${safe(character.name)} · ${weekLabel(w.week)}`).setDescription(`주간 보스 ${count(w.clearCount,w.clearLimit)} 클리어 · 1인 몫 합계 **${formatMeso(clearedValue(w.cleared,prices))}**\n\n**클리어한 보스 ${w.cleared.length}개**\n${clearedBlock(w.cleared,prices,true,3800,'클리어 없음')}`);
  } else emb.setTitle(`${safe(character.name)} · 보스 히스토리`).setDescription(savedCount?`저장한 주차 ${savedCount}개 · 아래에서 주차를 선택하세요.`:'저장한 기록이 없어요. 아래 저장 버튼으로 이번 주·지난주 기록을 바로 저장하거나, 주차를 골라 먼저 확인하세요.');
  emb.setFooter({text:'결정석 금액은 현재 가격표 기준 · 저장한 주차는 다시 불러오지 않아요 · 인원은 등록자가 편집해요'});
  const list=paginate(options,page,25);
  const components=[row(new StringSelectMenuBuilder().setCustomId(`mp:bhpick:${character.id}`).setPlaceholder('주차 선택').addOptions(list.items.map(o=>({
    label:truncate(weekLabel(o.week)),value:o.week,default:o.week===selected,
    description:truncate(o.saved?`${o.period==='current'?'이번 주 · ':o.period==='last'?'지난주 · ':''}저장됨 · 클리어 ${o.data!.cleared.length}개 · 1인 몫 ${formatMeso(clearedValue(o.data!.cleared,prices))}`:`${o.period==='current'?'이번 주':'지난주'} · 저장 전 (선택하면 불러와요)`)}))))];
  // Save buttons for this week / last week while they are not saved yet.
  const unsaved=options.filter(o=>!o.saved&&o.period).sort((a,b)=>a.period==='current'?-1:1);
  if(unsaved.length) components.push(row(...unsaved.map(o=>button(`mp:bhquick:${character.id}:${o.period}`,`${o.period==='current'?'이번 주':'지난주'} 저장`,ButtonStyle.Success))));
  const actions: ButtonBuilder[]=[];
  if(current&&canEdit&&current.data!.cleared.length) actions.push(button(`mp:bhedit:${character.id}:${current.week}`,'인원 편집',ButtonStyle.Primary));
  if(current?.period==='current') actions.push(button(`mp:bhreload:${character.id}:current`,'이번 주 다시 불러오기'));
  actions.push(button('mp:bhpicker:0','다른 캐릭터'));
  components.push(row(...actions));
  if(list.pages>1) components.push(pager(`mp:bhist:${character.id}`,list.page,list.pages));
  components.push(home());
  return {content:notice,embeds:[emb],components,allowedMentions:{parse:[]}};
}
// Week editor: pick one cleared boss, then pick how many people shared it.
export function bossWeekEditor({character,week:w}: {character: Character; week: SavedWeek},prices: Prices,notice: string|null=null): View {
  const emb=base().setTitle(`${safe(character.name)} · ${weekLabel(w.week)} 편집`).setDescription(`${clearedBlock(w.cleared,prices,true,3800,'클리어 없음')}\n**1인 몫 합계 ${formatMeso(clearedValue(w.cleared,prices))}**`)
    .setFooter({text:'보스를 고르고 함께 클리어한 인원을 선택하면 결정석 가격을 그 인원만큼 나눠요.'});
  const options=ordered(w.cleared).slice(0,25).map(({b,index:i,no})=>({label:truncate(no?`${no}. ${b.difficulty} ${b.name}`:`${b.difficulty} ${b.name} (월간)`),value:String(i),description:truncate(`${b.partySize??1}인 · 최대 ${entryLimit(b)}인${entryPrice(b,prices)?` · 1인 ${formatMeso(entryShare(b,prices))}`:' · 가격 없음'}`)}));
  return {content:notice,embeds:[emb],components:[row(new StringSelectMenuBuilder().setCustomId(`mp:bhboss:${character.id}:${w.week}:${w.rev??0}`).setPlaceholder('인원을 바꿀 보스 선택').addOptions(options)),row(button(`mp:bhshow:${character.id}:${w.week}`,'히스토리로 돌아가기')),home()],allowedMentions:{parse:[]}};
}
export function partySizePicker({character,week:w}: {character: Character; week: SavedWeek},index: number,prices: Prices): View {
  const b=w.cleared[index],price=entryPrice(b,prices),limit=entryLimit(b);
  const options=Array.from({length:limit},(_,n)=>n+1).map(n=>({label:`${n}인${n===1?' (솔플)':''}`,value:String(n),default:(b.partySize??1)===n,description:price?truncate(`1인 ${formatMeso(Math.floor(price/n))}`):'가격 없음'}));
  return {content:`**${safe(b.difficulty)} ${safe(b.name)}** · 함께 클리어한 인원을 선택하세요. (최대 ${limit}인)`,embeds:[],components:[row(new StringSelectMenuBuilder().setCustomId(`mp:bhsize:${character.id}:${w.week}:${w.rev??0}:${index}`).setPlaceholder('인원 선택').addOptions(options)),row(button(`mp:bhedit:${character.id}:${w.week}`,'주차 편집으로 돌아가기'),button(`mp:bhshow:${character.id}:${w.week}`,'히스토리로 돌아가기')),home()],allowedMentions:{parse:[]}};
}

// Opening 보스 히스토리 without picking: the viewer has no active character in this room.
export function noOwnCharacter(): View {
  return {content:'등록된 캐릭터가 없습니다.',embeds:[],components:[row(button('mp:register','내 API 키 연결',ButtonStyle.Primary),button('mp:bhpicker:0','파티원 캐릭터 보기')),home()]};
}
// One modal edits every boss of the week: each line ends with the party size to change.
// The record revision rides in the id so a stale form cannot overwrite a newer edit.
export function partySizeModal({character,week:w}: {character: Character; week: SavedWeek}) {
  return new ModalBuilder().setCustomId(`mp:modal:bhsizes:${character.id}:${w.week}:${w.rev??0}`).setTitle(truncate(`${weekLabel(w.week).split(' (')[0]} 인원 편집`,45))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${safe(character.name)}** · 줄 끝의 숫자만 함께 클리어한 인원으로 고쳐 주세요. 결정석 가격을 그 인원만큼 나눠요.`))
    .addLabelComponents(new LabelBuilder().setLabel('보스별 파티원 수').setDescription('예: 1. 하드 선택받은 세렌 (최대 6) : 2').setTextInputComponent(
      new TextInputBuilder().setCustomId('sizes').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000).setValue(partySizeLines(w.cleared).slice(0,4000))));
}
// Nothing was saved because some lines were wrong; reopen the form to fix them.
export function partySizeRetry(characterId: string,week: string,errors: string[]): View {
  return {content:`저장하지 않았어요. 아래 줄을 고쳐 주세요.\n${errors.slice(0,8).map(e=>`• ${safe(e)}`).join('\n')}${errors.length>8?`\n• 외 ${errors.length-8}개`:''}`,embeds:[],
    components:[row(button(`mp:bhedit:${characterId}:${week}`,'다시 입력',ButtonStyle.Primary),button(`mp:bhshow:${characterId}:${week}`,'히스토리로 돌아가기')),home()]};
}
