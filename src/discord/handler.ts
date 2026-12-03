import { MessageFlags } from 'discord.js';
import { report, ACK_WARN_MS, SLOW_MS } from '../ops/error-log.ts';
import { supportedChannel, visibleError } from './access.ts';
import { requireRule, DomainError } from '../core/errors.ts';
import * as view from './views/index.ts';
import { canEdit, EDIT_RULE } from '../store/distributions.ts';
import { requireEditable } from '../store/party-service.ts';
import { bossTierOptions, MAX_PARTY_BOSSES } from '../core/party-input.ts';
import type { View } from './views/common.ts';
import type { Ctx } from '../core/types.ts';
import { createKit } from './kit.ts';
import type { HandlerDeps, Notice, Mentions, Outcome, Kit } from './kit.ts';
import { autocomplete } from './handlers/autocomplete.ts';
import { errorLogs } from './handlers/error-log.ts';
import { boardCommand, boardButtons, boardActions } from './handlers/board.ts';
import { characterCommand, characterModals, characterButtons, characterActions } from './handlers/character.ts';
import { specButtons, specActions } from './handlers/spec.ts';
import { partyCommand, partyModals, partyButtons, partyActions } from './handlers/party.ts';
import { historyCommand, historyButtons, historyModals, historyActions } from './handlers/history.ts';
import { priceCommand } from './handlers/price.ts';
import { distributionCommand, distributionModals, distributionButtons, distributionActions } from './handlers/distribution.ts';

export type { HandlerDeps } from './kit.ts';
type Route=(k: Kit,i: any,ctx: Ctx,rid: string)=>Promise<Outcome>;
// Slash commands by name, modal forms by the kind in "mp:modal:<kind>:…", buttons/menus by the action in "mp:<action>:…".
const COMMANDS: Record<string,Route>={'보스방':boardCommand,'캐릭터':characterCommand,'파티':partyCommand,'보스기록':historyCommand,'결정석':priceCommand,'분배':distributionCommand};
const MODALS: Record<string,Route>={register:characterModals,apikey:characterModals,create:partyModals,calc:distributionModals,distadd:distributionModals,dist:distributionModals,distedit:distributionModals,bhsizes:historyModals,bossadd:partyModals};
export const BUTTONS=new Map<string,Route>();
for(const [actions,route] of [[boardActions,boardButtons],[characterActions,characterButtons],[specActions,specButtons],[partyActions,partyButtons],[historyActions,historyButtons],[distributionActions,distributionButtons]] as const) {
  // Two handlers claiming one action would make a button silently go to the wrong feature.
  for(const action of actions) {if(BUTTONS.has(action)) throw new Error(`duplicate button action: ${action}`);BUTTONS.set(action,route);}
}

export function createHandler(deps: HandlerDeps): (interaction: any)=>Promise<unknown> {
  const kit=createKit(deps);
  const {guildId,need,quickContext,distributions,scheduleUI,scheduleWorker,schedules,verifyContext,refreshBoard}=kit;
  const privatePanels=new Map<string,{id: string; expiresAt: number; remove: ()=>Promise<unknown>}>();

  async function pushedUp(i) {
    if(!i.message?.id) return false;
    try {
      const latest=await i.channel.messages.fetch({limit:1,cache:false});
      return [...latest.values()].some(message=>BigInt(message.id)>BigInt(i.message.id));
    } catch {console.warn('[panel] position-unavailable');return false;}
  }
  async function rememberPanel(i,message,deletedSource=null) {
    if(!message?.id) return;
    const now=Date.now();
    // Interaction tokens cannot delete ephemeral messages after 15 minutes.
    for(const [key,panel] of privatePanels) if(panel.expiresAt<=now) privatePanels.delete(key);
    const key=`${i.guildId}:${i.channel.id}:${i.user.id}`,previous=privatePanels.get(key);
    privatePanels.set(key,{id:message.id,expiresAt:(i.createdTimestamp??now)+15*60_000,remove:()=>i.deleteReply(message.id)});
    if(previous&&previous.id!==message.id&&previous.id!==deletedSource) await previous.remove().catch(()=>console.warn('[panel] previous-delete-failed'));
  }
  async function respond(i,payload,privateSource=false) {
    const response={content:null,embeds:[],components:[view.home()],allowedMentions:{parse:[]},...payload};
    if(!privateSource||!await pushedUp(i)) {
      const message=await i.editReply(response);
      await rememberPanel(i,message);
      return message;
    }
    // Keep the old panel until the new private message has been delivered.
    const message=await i.followUp({...response,flags:MessageFlags.Ephemeral});
    await i.deleteReply().catch(()=>console.warn('[panel] delete-failed'));
    await rememberPanel(i,message,i.message.id);
    return message;
  }
  // A short, non-identifying label for the log: "/파티 생성" or the first two parts of a button id.
  const actionOf=(i): string|null=>i.isChatInputCommand?.()?`/${i.commandName}${(()=>{try {return ' '+i.options.getSubcommand();} catch {return '';}})()}`:i.customId?i.customId.split(':').slice(0,2).join(':'):null;
  const handleOne=async function handle(i) {
    if(i.isAutocomplete()) return autocomplete(kit,i);
    if(!i.isChatInputCommand()&&!i.isButton()&&!i.isStringSelectMenu()&&!i.isModalSubmit()&&!i.isUserSelectMenu?.()) return;
    let changed=false,notice: Notice|null=null,publicPost: View|null=null,publicRecordId: string|null=null,mentions: Mentions|null=null;
    try {
      if((i.isChatInputCommand()&&i.commandName==='오류로그')||i.customId?.startsWith('mp:errlog')) return await errorLogs(kit,i);
      if(i.customId?.startsWith('sc:')&&scheduleUI&&await scheduleUI.modal(i,quickContext(i))) return;
      // Opening a blank modal reveals no saved data. Recheck live membership on submit.
      if(i.isButton()&&i.customId==='mp:apikey') {
        requireRule(i.inGuild()&&i.guildId===guildId&&supportedChannel(i.channel),'설정한 서버의 일반 채널 또는 스레드에서 사용해 주세요.');
        return await i.showModal(view.registrationModal());
      }
      // The party form lists only people who registered characters here; the caller must be one of them.
      if(i.isButton()&&i.customId==='mp:create') {
        const ctx=quickContext(i);kit.requireCharacterOwner(ctx);
        return await i.showModal(view.creationModal(kit.registrants(ctx,i)));
      }
      // 보스 추가: one form with a dropdown per boss tier.
      if(i.isButton()&&i.customId.startsWith('mp:addboss:')) {
        const [,,pid,,version]=i.customId.split(':'),ctx=quickContext(i),p=requireEditable(ctx,kit.service.getParty(ctx,pid),Number(version));
        requireRule(p.bosses.length<MAX_PARTY_BOSSES,`보스는 파티당 최대 ${MAX_PARTY_BOSSES}개예요. 먼저 보스를 제외해 주세요.`);
        const tiers=bossTierOptions(p.bosses.map(b=>b.bossId));requireRule(tiers.length,'더 추가할 보스가 없어요.');
        return await i.showModal(view.bossAddModal(p,tiers));
      }
      // The calculator and the party "분배수익 추가" form open straight away (a modal must be the first reply).
      if(i.isButton()&&i.customId==='mp:calc') {quickContext(i);return await i.showModal(view.calcModal());}
      const distParty=i.isButton()&&i.customId.startsWith('mp:dist:')?i.customId.split(':')[2]:i.isChatInputCommand()&&i.commandName==='분배'&&i.options.getSubcommand()==='시작'?i.options.getString('파티'):null;
      if(distParty) {const ctx=quickContext(i);need(distributions,'분배').partyMembers(ctx,distParty);return await i.showModal(view.distAddModal(distParty,kit.distributorOptions(ctx,distParty)));}
      if(i.isUserSelectMenu?.()&&i.customId.startsWith('mp:distseller:')) {
        const pid=i.customId.split(':')[2],seller=i.values[0];
        need(distributions,'분배').requireSeller(quickContext(i),pid,seller);
        return await i.showModal(view.distModal(`mp:modal:dist:${pid}:${seller}`));
      }
      // 인원 편집 opens a form prefilled from the saved week (stored data only; submit rechecks).
      if(i.isButton()&&i.customId.startsWith('mp:bhedit:')) {
        const [,,id,week]=i.customId.split(':'),w=need(kit.records,'보스 기록').week(quickContext(i),id,week);
        requireRule(w.character.ownerId===i.user.id,'캐릭터를 등록한 본인만 보스 기록을 편집할 수 있어요.','FORBIDDEN');
        return await i.showModal(view.partySizeModal(w));
      }
      if(i.isButton()&&i.customId.startsWith('mp:distedit:')) {
        const record=need(distributions,'분배').get(quickContext(i),i.customId.split(':')[2]);
        requireRule(canEdit(record,i.user.id),EDIT_RULE,'FORBIDDEN');
        return await i.showModal(view.distModal(`mp:modal:distedit:${record.id}`,record));
      }
      const privateSource=(i.isButton()||i.isStringSelectMenu()||i.isUserSelectMenu?.()||i.isModalSubmit())&&i.message?.flags?.has(MessageFlags.Ephemeral);
      if(privateSource) await i.deferUpdate();
      else await i.deferReply({flags:MessageFlags.Ephemeral});
      // Discord marks an interaction failed when the first reply takes over 3 seconds.
      const ack=Date.now()-(i.createdTimestamp??Date.now());
      if(ack>=ACK_WARN_MS) report('interaction-ack',new Error(`첫 응답까지 ${ack}ms`),{kind:'slow',action:actionOf(i),guildId:i.guildId,threadId:i.channel?.id,durationMs:ack});
      const ctx=await verifyContext(i,guildId),rid=i.id;
      let payload;
      if((i.isChatInputCommand()&&i.commandName==='일정')||i.customId?.startsWith('sc:')) {
        requireRule(scheduleUI,'일정 기능을 사용할 수 없어요. 봇을 업데이트해 주세요.');
        const result=await scheduleUI.handle(i,ctx);payload=result.payload;changed=result.changed;
        if(changed&&scheduleWorker)await scheduleWorker.refresh(ctx);
        if(changed&&result.scheduleId&&schedules!.deliveryIssues(ctx,result.scheduleId).length)payload.content=`${payload.content??'일정 변경은 저장됐어요.'}\n공개 카드 또는 알림 전송을 확인하지 못했어요. 관리 메뉴에서 발송 상태를 확인해 주세요.`;
      } else {
        let out: Outcome|undefined;
        if(i.isChatInputCommand()) out=await COMMANDS[i.commandName]?.(kit,i,ctx,rid);
        else if(i.isModalSubmit()) out=await MODALS[i.customId.split(':')[2]]?.(kit,i,ctx,rid);
        else {
          const [prefix,action]=i.customId.split(':');requireRule(prefix==='mp','지원하지 않는 동작이에요.');
          out=await BUTTONS.get(action)?.(kit,i,ctx,rid);
        }
        payload=out?.payload;changed=out?.changed??false;notice=out?.notice??null;mentions=out?.mentions??null;publicPost=out?.publicPost??null;publicRecordId=out?.publicRecordId??null;
      }
      requireRule(payload,'지원하지 않는 동작이에요. 명령어를 다시 열어 주세요.');
      const shared=i.isChatInputCommand()&&((i.commandName==='파티'&&['목록','정보'].includes(i.options.getSubcommand()))||(i.commandName==='캐릭터'&&i.options.getSubcommand()==='목록'));
      if(shared) {
        await i.editReply({content:'조회한 내용을 채널에 게시합니다.',embeds:[],components:[],allowedMentions:{parse:[]}});
        if(i.commandName==='파티'&&i.options.getSubcommand()==='정보') payload=view.publicParty(payload,i.options.getString('파티'));
        await i.followUp({...payload,allowedMentions:{parse:[]}});
        await i.deleteReply();
      } else await respond(i,payload,privateSource);
      // Tell people whose characters were just put in a party.
      if(mentions) await i.followUp({content:mentions.content,allowedMentions:{users:mentions.users,parse:[]}}).catch(error=>report('member-notice',error,{kind:'background',action:actionOf(i),guildId:i.guildId,threadId:i.channel?.id}));
      if(publicPost) {
        const sent=await i.followUp({...publicPost,allowedMentions:{parse:[]}});
        if(publicRecordId&&sent?.id) distributions!.setMessage(ctx,publicRecordId,sent.id);
      }
      if(notice&&notice.owner!==ctx.userId) await i.followUp({content:`<@${notice.owner}> <@${ctx.userId}>님이 **${view.safe(notice.name)}**의 ${notice.what}을 조회했어요.`,allowedMentions:{users:[notice.owner]}}).catch(error=>report('notice',error,{kind:'background',action:actionOf(i),guildId:i.guildId,threadId:i.channel?.id}));
      if(changed) {
        if(scheduleWorker)await scheduleWorker.refresh(ctx);
        try {await refreshBoard(i,ctx);} catch(error) {
          report('board-refresh',error,{kind:'background',action:actionOf(i),guildId:i.guildId,threadId:i.channel?.id});
          await i.followUp({content:'저장은 완료했지만 공용 관리판을 갱신하지 못했어요. 봇의 채널 권한을 확인하고 /보스방 시작을 다시 실행해 주세요.',flags:MessageFlags.Ephemeral,components:[view.home()],allowedMentions:{parse:[]}}).catch(()=>{});
        }
      }
    } catch(error) {
      const logged=report('interaction',error,{action:actionOf(i),guildId:i.guildId,threadId:i.channel?.id});
      const payload={content:`${visibleError(error)}${logged&&!(error instanceof DomainError&&!/^(NEXON_|OPENAPI|KEY_)/.test(error.code))?`\n오류 번호 #${logged} · 서버 관리자는 /오류로그에서 확인할 수 있어요.`:''}`,embeds:[],components:[view.home()],allowedMentions:{parse:[]}};
      try {if(i.deferred||i.replied) await respond(i,payload);else await i.reply({...payload,flags:MessageFlags.Ephemeral});} catch(replyError) { report('reply',replyError,{kind:'timeout',action:actionOf(i),guildId:i.guildId,threadId:i.channel?.id}); }
      // Persisted mutations remain valid even if rendering or Discord delivery failed.
      if(changed) {
        try {const ctx=await verifyContext(i,guildId);await refreshBoard(i,ctx);} catch(retryError) {report('board-refresh',retryError,{kind:'background',action:actionOf(i),guildId:i.guildId,threadId:i.channel?.id});}
      }
    }
  };
  return async function handle(i) {
    const start=Date.now();
    try {return await handleOne(i);}
    finally {
      const total=Date.now()-start;
      if(total>=SLOW_MS) report('interaction-slow',new Error(`처리에 ${total}ms`),{kind:'slow',action:actionOf(i),guildId:i.guildId,threadId:i.channel?.id,durationMs:total});
    }
  };
}
