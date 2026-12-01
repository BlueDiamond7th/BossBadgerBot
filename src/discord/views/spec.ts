import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from 'discord.js';
import { specChanges } from '../../core/spec-diff.ts';
import type { Character, Ctx, WorkspaceState } from '../../core/types.ts';
import { base, button, home, pager, paginate, row, safe, truncate } from './common.ts';
import type { View } from './common.ts';
import { power, scouterUrl } from './roster.ts';

export function specPicker(state: WorkspaceState,page=0): View {
  const list=paginate(state.characters.filter(c=>c.active),page,25),components: ActionRowBuilder<any>[]=[];
  if(list.items.length) components.push(row(new StringSelectMenuBuilder().setCustomId('mp:selectspec').setPlaceholder('스펙을 볼 캐릭터').addOptions(list.items.map(c=>({label:truncate(c.name),value:c.id})))));
  components.push(pager('mp:specpicker',list.page,list.pages),home());
  return {content:'장비·스킬·전투력·레벨 변화를 볼 캐릭터를 선택하세요.',embeds:[],components};
}

export const stamp=time=>new Date(time).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false});
export function specDetail(character: Character,history: any[],manual: any[],ctx: Ctx,index=0,page=0): View {
  const pos=paginate(history,index,1),current=pos.items[0],previous=history[pos.page+1];
  const changes=current?specChanges(previous,current):['아직 수집한 스펙이 없어요. 스펙 확인을 누르거나 자동 수집을 기다려 주세요.'];
  const list=paginate(changes,page,8);
  const emb=base().setTitle(`${safe(character.name)} · 스펙 변화`).setDescription(current?`${stamp(current.collectedAt)} 수집 (한국 시간)\n레벨 **${current.level}** · 전투력 **${power(current.combatPower)}**\n${previous?`${stamp(previous.collectedAt)} 기록과 비교`:'첫 수집 기록'}\nAPI 반영이 지연될 수 있어요. 스펙 확인을 누르면 다시 조회해요.`:'넥슨 API 연결 후 자동으로 기록해요.');
  emb.addFields({name:`변화 ${list.page+1}/${list.pages} · ${changes.length}개`,value:list.items.map(line=>safe(line).slice(0,115)).join('\n').slice(0,1024)});
  if(current?.unavailable?.length) emb.addFields({name:'미제공 항목',value:`${safe(current.unavailable.join(', '))} — 이 항목의 변화는 비교하지 않아요.`});
  const manualLines: string[]=[];
  for(const metric of ['주스탯','헥사']) {
    const entries=manual.filter(x=>x.metric===metric);
    if(entries.length) manualLines.push(...entries.slice(0,3).map((x,index)=>`${stamp(x.recorded_at)} · ${metric} ${x.value.toLocaleString('ko-KR')}${entries[index+1]?` (${x.value-entries[index+1].value>=0?'+':''}${(x.value-entries[index+1].value).toLocaleString('ko-KR')})`:''}`));
  }
  emb.addFields({name:'환산 최근 기록 · 사용자 입력 (자동 수집 아님)',value:manualLines.join('\n')||'/캐릭터 환산기록으로 직접 확인한 수치를 기록할 수 있어요.'});
  emb.setFooter({text:'Data based on NEXON Open API · API 기록 최근 29일 · 환산은 수동 기록'});
  const components=[row(button(`mp:spec:${character.id}:${pos.page-1}:0`,'더 최근 기록',ButtonStyle.Secondary,pos.page===0),button(`mp:spec:${character.id}:${pos.page+1}:0`,'이전 기록',ButtonStyle.Secondary,pos.page>=pos.pages-1)),
    row(button(`mp:spec:${character.id}:${pos.page}:${list.page-1}`,'이전 변화',ButtonStyle.Secondary,list.page===0),button(`mp:spec:${character.id}:${pos.page}:${list.page+1}`,'다음 변화',ButtonStyle.Secondary,list.page>=list.pages-1))];
  const links=[new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('환산 사이트 열기').setURL(scouterUrl(character.name))];
  if(character.ownerId===ctx.userId) links.unshift(button(`mp:specsync:${character.id}`,'스펙 확인',ButtonStyle.Primary),button(`mp:scheduler:${character.id}:0:0`,'내 스케줄러'));
  components.push(row(...links),home());
  return {embeds:[emb],components,allowedMentions:{parse:[]}};
}


export function schedulerPicker(state: WorkspaceState,userId: string,page=0): View {
  const list=paginate(state.characters.filter(c=>c.active&&c.ownerId===userId),page,25),components: ActionRowBuilder<any>[]=[];
  if(list.items.length)components.push(row(new StringSelectMenuBuilder().setCustomId('mp:selectscheduler').setPlaceholder('내 캐릭터 선택').addOptions(list.items.map(c=>({label:truncate(c.name),value:c.id})))));
  components.push(pager('mp:schedulerpicker',list.page,list.pages),home());
  return {content:list.items.length?'스케줄러를 볼 내 캐릭터를 선택하세요.':'내 API 키를 연결해 캐릭터를 먼저 불러오세요.',embeds:[],components,allowedMentions:{parse:[]}};
}
export function schedulerDetail(character: Character,history: any[],index=0,page=0): View {
  const records=paginate(history,index,1),current=records.items[0],lines: string[]=[];
  if(current) {
    for(const [key,label] of [['daily','일일'],['weekly','주간']]) {
      if(current[key]===null) {lines.push(`${label}: 정보 미제공`);continue;}
      for(const item of current[key])lines.push(`[${label}] ${item.name}: ${item.type==='quest'?({'0':'기타','1':'진행 중','2':'완료'}[item.questState]??'미확인'):`${item.now??'?'} / ${item.max??'?'}`}`);
    }
    if(current.bosses===null)lines.push('보스: 정보 미제공');
    else for(const boss of current.bosses)lines.push(`[보스] ${boss.difficulty} ${boss.name}: ${boss.complete===true?'완료':boss.complete===false?'미완료':'미확인'} · ${boss.cycle}`);
  }
  if(!lines.length)lines.push(current?'API가 반환한 스케줄러 항목이 없어요.':'아직 수집한 기록이 없어요. 갱신을 누르거나 자동 수집을 기다려 주세요.');
  const list=paginate(lines,page,8),emb=base().setTitle(`${safe(character.name)} · 내 스케줄러`).setDescription(current?`기준일 ${current.date} · ${stamp(current.collectedAt)} 수집\n주간 보스 ${current.weeklyBossCount??'?'} / ${current.weeklyBossLimit??'?'}\n본인에게만 표시합니다. 파티 클리어·정산에는 자동 반영하지 않아요.`:'개인 API 키로 일일·주간 콘텐츠와 보스 완료 정보를 가져옵니다.');
  emb.addFields({name:`현황 ${list.page+1}/${list.pages}`,value:list.items.map(line=>safe(line).slice(0,120)).join('\n')});
  emb.setFooter({text:'Data based on NEXON Open API · 최근 14일 · 날짜별 마지막 수집 상태'});
  return {embeds:[emb],components:[row(button(`mp:scheduler:${character.id}:${records.page-1}:0`,'최근 날짜',ButtonStyle.Secondary,records.page===0),button(`mp:scheduler:${character.id}:${records.page+1}:0`,'이전 날짜',ButtonStyle.Secondary,records.page>=records.pages-1)),row(button(`mp:scheduler:${character.id}:${records.page}:${list.page-1}`,'이전 항목',ButtonStyle.Secondary,list.page===0),button(`mp:scheduler:${character.id}:${records.page}:${list.page+1}`,'다음 항목',ButtonStyle.Secondary,list.page>=list.pages-1),button(`mp:schedulersync:${character.id}`,'스케줄러 갱신',ButtonStyle.Primary)),home()],allowedMentions:{parse:[]}};
}
