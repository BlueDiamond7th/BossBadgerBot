import { ActionRowBuilder, ButtonStyle, StringSelectMenuBuilder, UserSelectMenuBuilder, LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { BOSSES, bossById } from '../../core/catalog.ts';
import { formatMeso, partyRevenue, splitFor, LEGACY_FORMULA } from '../../core/money.ts';
import { bossOptionGroups, MAX_PARTY_BOSSES, MAX_PARTY_MEMBERS } from '../../core/party-input.ts';
import type { Distribution } from '../../store/distributions.ts';
import type { Boss, Ctx, Party, Prices, WorkspaceState } from '../../core/types.ts';
import { ansiBlock, base, bossBadge, button, home, pager, paginate, present, row, safe, strong, truncate } from './common.ts';
import type { Stats, View } from './common.ts';
import { power, scouterUrl, statOf } from './roster.ts';
import { PRICE_SITE } from './distribution.ts';

export function partyList(state: WorkspaceState,page=0,archived=false): View {
  const view=paginate(state.parties.filter(p=>p.archived===archived),page);
  const components: ActionRowBuilder<any>[]=[];
  if(view.items.length) components.push(row(new StringSelectMenuBuilder().setCustomId('mp:open').setPlaceholder('파티 선택').addOptions(view.items.map(p=>({label:truncate(p.name),value:p.id,description:`캐릭터 ${p.characterIds.length}명 · 보스 ${p.bosses.length}개`})) )));
  components.push(pager(`mp:parties:${archived?'archived':'active'}`,view.page,view.pages));
  if(!archived) components.push(row(button('mp:create','파티 만들기',ButtonStyle.Primary)));
  components.push(home());
  return {embeds:[base().setTitle(archived?'파티 보관함':'우리 보스방의 파티').setDescription(view.items.map(p=>`**${safe(p.name)}**\n${p.characterIds.length}명 · 보스 ${p.bosses.length}개 · 만든 사람 <@${p.creatorId}>`).join('\n\n')||'아직 파티가 없어요.').setFooter({text:`${view.page+1}/${view.pages} 페이지 · 총 ${view.total}개`})],components,allowedMentions:{parse:[]}};
}
// Party screen: characters (link · level · job · @owner) with average power, bosses merged with
// expected income, and recorded extra distributions.
export function partyDetail(state: WorkspaceState,p: Party,ctx: Ctx,warnings: string[]=[],prices: Prices|null=null,{stats=null as Stats,distributions=null as Distribution[]|null}={}): View {
  const chars=p.characterIds.map(id=>state.characters.find(c=>c.id===id)).filter(present);
  const canEdit=ctx.isManager||p.creatorId===ctx.userId;
  const memberLines=chars.slice(0,12).map(c=>`· [**${safe(c.name)}**](${scouterUrl(c.name)}) · Lv.${statOf(stats,c.id).level??'?'} · ${safe(c.job??'직업 미확인')} · <@${c.ownerId}>${ctx.eligibleOwnerIds&&!ctx.eligibleOwnerIds.has(c.ownerId)?' ⚠️ 현재 참가자 아님':''}`);
  const known=chars.map(c=>statOf(stats,c.id).power).filter((v): v is string=>v!=null&&/^\d+$/.test(String(v))).map(v=>BigInt(v));
  if(chars.length) memberLines.push(`평균 전투력 **${known.length?power(String(known.reduce((a,b)=>a+b,0n)/BigInt(known.length))):'미수집'}**${known.length<chars.length?` (${known.length}/${chars.length}명 수집)`:''}`);
  const description=`만든 사람 <@${p.creatorId}> · ${chars.length}명${p.archived?' · 보관됨':''}\n\n**파티 캐릭터**\n${memberLines.join('\n')||'아직 비어 있어요. 아래에서 캐릭터를 추가하세요.'}`;
  const emb=base().setTitle(`${p.archived?'📦':'⚔️'} ${safe(p.name)}`).setDescription(description.slice(0,4000)).setFooter({text:`구성 버전 ${p.version} · 캐릭터·보스 변경은 이 파티에만 반영돼요.`});
  if(chars.length>12) emb.addFields({name:'전체 구성원',value:`총 ${chars.length}명 중 12명을 표시했어요. 캐릭터 목록이나 제외 메뉴에서 나머지를 확인하세요.`});
  if(p.bosses.length) {
    if(prices) {
      const r=partyRevenue(p,prices),rows=r.lines.map((x,index)=>({x,monthly:Boolean(x.boss?.monthly),index}));
      let no=0;
      const lines=[...rows.filter(r=>!r.monthly),...rows.filter(r=>r.monthly)].map(({x,monthly})=>`${monthly?' •':`${String(++no).padStart(2)}.`} ${bossBadge(x.difficulty,x.boss?.name??'알 수 없는 보스')} (${monthly?'월간 · ':''}${x.price?x.divisor:1}인) : ${x.price?strong(formatMeso(x.share)):'가격 없음'}`);
      emb.addFields({name:'등록 보스 및 예상 수익',value:`${ansiBlock(lines,960)}**주간 합계 ${formatMeso(r.weekly)}**${r.monthly?` · 월간 ${formatMeso(r.monthly)}`:''}`});
    } else emb.addFields({name:'등록 보스',value:ansiBlock(p.bosses.map((b,i)=>`${String(i+1).padStart(2)}. ${bossBadge(b.difficulty,bossById(b.bossId)?.name??b.bossId)}`))});
  } else emb.addFields({name:'등록 보스 및 예상 수익',value:'보스가 아직 등록되지 않았어요.'});
  if(distributions) {
    // "**미트라의 분노** · 분배자 @u2" then 실수령액 and what each person ends up with.
    const recent=distributions.slice(0,3).map(d=>{
      const r=splitFor(d.formula,d.price,d.ratios,d.mvp),even=d.ratios.every(x=>x===d.ratios[0]),member=r.formula===LEGACY_FORMULA||r.ratios.length===1?0:1;
      const each=even?`- 인당 최종 수령액 **${formatMeso(r.shares[member])}**`:`- 최종 수령액 (비율 ${d.ratios.join(':')}) ${r.shares.map(x=>formatMeso(x)).join(' / ')}`;
      return `**${safe(d.item)}**${r.formula===LEGACY_FORMULA&&d.mvp?' (MVP)':''} · 분배자 <@${d.sellerId}>\n- 실수령액 ${formatMeso(r.net)}\n${each}`;
    });
    if(distributions.length>3) recent.push(`외 ${distributions.length-3}건 · 분배 기록에서 모두 볼 수 있어요.`);
    emb.addFields({name:'추가 분배수익',value:recent.join('\n\n').slice(0,1024)||'없음'});
  }
  if(warnings.length) emb.addFields({name:'편성 확인',value:warnings.slice(0,3).map(safe).join('\n').slice(0,1000)});
  emb.addFields({name:'경매장 시세',value:PRICE_SITE});
  const components: ActionRowBuilder<any>[]=[];const token=`${p.id}:0:${p.version}`;
  // 해체 is for the creator first, and server managers (서버 관리) as a fallback.
  const edits=canEdit&&!p.archived?[button(`mp:addmember:${token}`,'캐릭터 추가',ButtonStyle.Primary),button(`mp:delmember:${token}`,'캐릭터 제외'),button(`mp:addboss:${token}`,'보스 추가',ButtonStyle.Primary),button(`mp:delboss:${token}`,'보스 제외')]:[];
  if(p.creatorId===ctx.userId||ctx.isServerManager) edits.push(button(`mp:disband:${p.id}:${p.version}`,'파티 해체',ButtonStyle.Danger));
  if(edits.length) components.push(row(...edits));
  const secondary=[button(`mp:copy:${p.id}`,'구성 복사')];
  if(!p.archived) secondary.push(button(`sc:start:${p.id}`,'일정 잡기'));
  if(!p.archived) secondary.push(button(`mp:dist:${p.id}`,'분배수익 추가'));
  if(canEdit) secondary.push(button(`mp:archive:${p.id}:${p.version}:${p.archived?'restore':'store'}`,p.archived?'복원':'보관'));
  secondary.push(button(`mp:detail:${p.id}`,'새로고침'));
  components.push(row(...secondary));
  // Jump between the viewer's own parties without going back to the list.
  const mine=state.parties.filter(x=>!x.archived&&x.characterIds.some(id=>state.characters.find(c=>c.id===id)?.ownerId===ctx.userId));
  if(mine.some(x=>x.id!==p.id)) components.push(row(new StringSelectMenuBuilder().setCustomId('mp:open').setPlaceholder('내가 속한 다른 파티').addOptions(mine.slice(0,25).map(x=>({label:truncate(x.name),value:x.id,default:x.id===p.id,description:truncate(`캐릭터 ${x.characterIds.length}명 · 보스 ${x.bosses.length}개`)})))));
  components.push(home());
  return {embeds:[emb],components,allowedMentions:{parse:[]}};
}
export function memberPicker(state: WorkspaceState,p: Party,page=0,remove=false,eligibleOwnerIds: Set<string>|null=null): View {
  const ownerIds=new Set(p.characterIds.map(id=>state.characters.find(c=>c.id===id)?.ownerId));
  const chars=state.characters.filter(c=>remove?p.characterIds.includes(c.id):c.active&&!ownerIds.has(c.ownerId)&&(!eligibleOwnerIds||eligibleOwnerIds.has(c.ownerId)));
  const view=paginate(chars,page,20);const action=remove?'delmember':'addmember';const components: ActionRowBuilder<any>[]=[];
  if(view.items.length) components.push(row(new StringSelectMenuBuilder().setCustomId(`mp:${remove?'removemember':'selectmember'}:${p.id}:${p.version}`).setPlaceholder(remove?'제외할 캐릭터':'추가할 캐릭터').addOptions(view.items.map(c=>({label:truncate(`${c.name} · ${c.world??'월드 미확인'}`),value:c.id,description:truncate(`${c.job??'직업 미확인'} · 등록자 ID ${c.ownerId}`)})))));
  components.push(row(button(`mp:${action}:${p.id}:${view.page-1}:${p.version}`,'이전',ButtonStyle.Secondary,view.page===0),button(`mp:${action}:${p.id}:${view.page+1}:${p.version}`,'다음',ButtonStyle.Secondary,view.page>=view.pages-1),button(`mp:detail:${p.id}`,'파티로 돌아가기')),home());
  return {embeds:[base().setTitle(`${safe(p.name)} · 캐릭터 ${remove?'제외':'추가'}`).setDescription(view.items.length?'등록된 목록에서 선택하세요. 한 사람당 한 캐릭터씩 편성해요.':remove?'편성된 캐릭터가 없어요.':'추가할 캐릭터가 없어요. 다른 참가자의 캐릭터 등록을 기다리거나 현재 편성한 캐릭터를 먼저 제외해 주세요.').setFooter({text:`${view.page+1}/${view.pages} 페이지 · 선택 가능 ${view.total}개`})],components,allowedMentions:{parse:[]}};
}
export function bossPicker(p: Party,remove=false): View {
  const items: Boss[]=remove?p.bosses.map(x=>bossById(x.bossId)).filter(present):BOSSES.filter(b=>!p.bosses.some(x=>x.bossId===b.id));
  const components: ActionRowBuilder<any>[]=[];
  if(items.length) components.push(row(new StringSelectMenuBuilder().setCustomId(`mp:${remove?'removeboss':'selectboss'}:${p.id}:${p.version}`).setPlaceholder(remove?'제외할 보스':'추가할 보스').addOptions(items.map(b=>({label:remove?`${p.bosses.find(x=>x.bossId===b.id)?.difficulty??''} ${b.name}`.trim():b.name,value:b.id})))));
  components.push(row(button(`mp:detail:${p.id}`,'파티로 돌아가기')),home());
  return {embeds:[base().setTitle(`${safe(p.name)} · 보스 ${remove?'제외':'추가'}`).setDescription(items.length?'파티에 등록할 보스를 선택하세요.':'선택할 보스가 없어요.').setFooter({text:'초기 보스 목록은 src/catalog.js에서 확장할 수 있어요.'})],components,allowedMentions:{parse:[]}};
}
export function difficultyPicker(p: Party,bossId: string): View {
  const b=bossById(bossId)!;
  return {content:`**${safe(b.name)}**의 난이도를 선택하세요.`,embeds:[],components:[row(new StringSelectMenuBuilder().setCustomId(`mp:difficulty:${p.id}:${p.version}:${b.id}`).setPlaceholder('난이도').addOptions(b.difficulties.map(d=>({label:d,value:d})))),row(button(`mp:detail:${p.id}`,'파티로 돌아가기')),home()],allowedMentions:{parse:[]}};
}

/** Someone who registered characters in this room, as offered in the party form. */
export interface Registrant { userId: string; label: string; description: string }
// One form: name and people. People come from a list of those who registered characters here
// (Discord's @ picker cannot be limited to them); each brings their strongest character.
// Bosses are added afterwards with 보스 추가, which has room for every boss tier.
export function creationModal(registrants: Registrant[]) {
  const shown=registrants.slice(0,25);
  return new ModalBuilder().setCustomId('mp:modal:create').setTitle('새 파티 만들기').addLabelComponents(
    new LabelBuilder().setLabel('파티 이름').setTextInputComponent(new TextInputBuilder().setCustomId('name').setPlaceholder('목요일 본캐팟').setMaxLength(60).setStyle(TextInputStyle.Short).setRequired(true)),
    new LabelBuilder().setLabel(`참여할 사람 (최대 ${MAX_PARTY_MEMBERS}명)`).setDescription(truncate(`봇에 캐릭터를 등록한 사람만 나와요. 각자 전투력이 가장 높은 캐릭터가 들어가요.${registrants.length>25?' 25명까지만 보여요. 나머지는 /파티 생성으로 이름을 적어 주세요.':''}`,100))
      .setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('members').setRequired(false).setMinValues(0).setMaxValues(Math.min(MAX_PARTY_MEMBERS,shown.length))
        .addOptions(shown.map(r=>({label:truncate(r.label),value:r.userId,description:truncate(r.description)})))));
}
// Boss 추가: one dropdown per tier (검밑솔 · 익스 흉성 · 하드보스 · 익스트림), several bosses at once.
export function bossAddModal(p: Party,tiers: {name: string; options: {label: string; value: string}[]}[]) {
  const room=Math.max(1,MAX_PARTY_BOSSES-p.bosses.length);
  return new ModalBuilder().setCustomId(`mp:modal:bossadd:${p.id}:${p.version}`).setTitle(truncate(`${p.name} · 보스 추가`,45)).addLabelComponents(
    ...tiers.slice(0,5).map((t,i)=>{const label=new LabelBuilder().setLabel(truncate(t.name,45));
      if(i===0) label.setDescription(truncate(`여러 칸에서 함께 골라도 돼요. 보스마다 난이도 1개, 파티당 최대 ${MAX_PARTY_BOSSES}개`,100));
      return label.setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId(`tier${i}`).setRequired(false).setMinValues(0).setMaxValues(Math.min(room,t.options.length)).addOptions(t.options));}));
}
// Disbanding cannot be undone, so it asks once more and says what stays.
export function disbandConfirmation(p: Party): View {
  return {content:`**${safe(p.name)}** 파티를 해체할까요? 되돌릴 수 없어요.\n파티 구성과 보스는 지워지고, 예정된 일정은 취소돼요. 분배 기록은 '삭제된 파티'로 남아요.`,embeds:[],components:[row(button(`mp:confirmdisband:${p.id}:${p.version}`,'해체하기',ButtonStyle.Danger),button(`mp:detail:${p.id}`,'취소')),home()],allowedMentions:{parse:[]}};
}
export function archiveConfirmation(p: Party): View {
  return {content:`**${safe(p.name)}** 파티를 ${p.archived?'복원':'보관'}할까요? 보관한 파티는 다시 복원할 수 있어요.`,embeds:[],components:[row(button(`mp:confirmarchive:${p.id}:${p.version}:${p.archived?'restore':'store'}`,p.archived?'복원하기':'보관하기',ButtonStyle.Primary),button(`mp:detail:${p.id}`,'취소')),home()],allowedMentions:{parse:[]}};
}

// A shared card is readable by everyone; editing opens a permission-checked personal panel.
export function publicParty(payload: View,id: string): View {
  return {...payload,components:[row(button(`mp:detail:${id}`,'열기 · 관리')),home()]};
}
