import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags } from 'discord.js';
import { Repository } from '../src/store/repository.ts';
import { PartyService } from '../src/store/party-service.ts';
import { PersonalConnections } from '../src/store/connections.ts';
import { SpecTracker } from '../src/store/spec-tracker.ts';
import { BossRecords } from '../src/store/boss-records.ts';
import { weekStart } from '../src/core/time.ts';
import { clearedValue, entryLimit, entryShare } from '../src/core/boss-record.ts';
import { PriceBook } from '../src/store/prices.ts';
import { DistributionBook } from '../src/store/distributions.ts';
import { DEFAULT_CRYSTAL_PRICES } from '../src/core/catalog.ts';
import { createHandler } from '../src/discord/handler.ts';

const block=text=>{const m=String(text).match(/```ansi\n([\s\S]*?)\n```/);return m?m[1].replace(/\u001b\[[\d;]*m/g,'').split('\n').map(l=>l.replace(/\s+/g,' ').trim()):[];};
const ctx=(userId='u1')=>({guildId:'g',threadId:'t',userId,isManager:false,eligibleOwnerIds:new Set(['u1','u2','u3'])});
const encryptionKey=Buffer.alloc(32,7).toString('base64');
const keyOf=user=>`personal-api-key-of-${user}-for-tests`;
const ACCOUNTS={u1:{name:'도토리',ocid:'o1'},u2:{name:'모찌',ocid:'o2'},u3:{name:'감자',ocid:'o3'}};
// 2026-11-12 (Thursday) 10:00 KST: this week started today, last week ended 2026-11-11.
const START=Date.parse('2026-11-12T01:00:00Z');

function setup(t,{connect=['u1','u2','u3']}={}) {
  const repository=new Repository(':memory:');t.after(()=>repository.close());
  const service=new PartyService(repository);service.start(ctx(),'start');
  let now=START;const calls=[];
  const factory=({apiKey})=>{
    const user=Object.keys(ACCOUNTS).find(u=>keyOf(u)===apiKey),a=ACCOUNTS[user];
    return {close(){},
      async listCharacters() {calls.push({user,path:'list'});return [{ocid:a.ocid,name:a.name,world:'루나',job:'히어로',level:280}];},
      async scheduler(ocid,date=null) {
        calls.push({user,path:'scheduler',ocid,date});
        assert.equal(ocid,a.ocid,'a key only reads its own account');
        return {date:date??'2026-11-12',daily:[],weekly:[],weeklyBossCount:date?12:2,weeklyBossLimit:12,bosses:[
          {name:'스우',difficulty:'extreme',cycle:'bossWeekly',complete:true,registered:true},
          {name:'감시자 칼로스',difficulty:'chaos',cycle:'bossWeekly',complete:Boolean(date),registered:true},
          {name:'검은 마법사',difficulty:'extreme',cycle:'bossMonthly',complete:false,registered:true},
          {name:'자쿰',difficulty:'chaos',cycle:'bossWeekly',complete:true,registered:false},
        ]};
      }};
  };
  const connections=new PersonalConnections({repository,service,encryptionKey,clientFactory:factory as any,now:()=>now});
  const tracker=new SpecTracker({repository,service,connections,now:()=>now});
  const records=new BossRecords({repository,service,tracker,connections,now:()=>now});
  return {repository,service,connections,tracker,records,calls,advance:ms=>now+=ms,
    async ready() {
      for(const u of connect) {
        await connections.connect(ctx(u),keyOf(u));
        const draft=connections.beginSelection(ctx(u));connections.selection(ctx(u),draft.id,0,draft.items.map(c=>c.value));connections.completeSelection(ctx(u),draft.id);
      }
      const s=service.snapshot(ctx()),chars=Object.fromEntries(Object.keys(ACCOUNTS).map(u=>[u,s.characters.find(c=>c.ownerId===u)]));
      const p=service.createParty(ctx(),'목요일팟','party');
      for(const u of ['u1','u2']) if(chars[u]) service.addCharacter(ctx(),p.id,chars[u].id,`add-${u}`);
      calls.length=0;return {chars,party:service.getParty(ctx(),p.id)};
    }};
}
const schedulerCalls=calls=>calls.filter(c=>c.path==='scheduler');

test('weekly boss weeks start on Thursday 00:00 KST',()=>{
  assert.equal(weekStart(START),'2026-11-12');
  assert.equal(weekStart(Date.parse('2026-11-11T14:59:00Z')),'2026-11-05');
  assert.equal(weekStart(Date.parse('2026-11-11T15:00:00Z')),'2026-11-12');
  assert.equal(weekStart(Date.parse('2026-11-18T12:00:00Z')),'2026-11-12');
});
test('boss records read the scheduler cache and never relist the account',async t=>{
  const f=setup(t),{chars}=await f.ready();
  // The hourly sweep already stored today's scheduler state.
  await f.tracker.syncScheduler(ctx('u1'),chars.u1.id,{automatic:true});
  assert.equal(schedulerCalls(f.calls).length,1);
  const viewed=await f.records.view(ctx(),chars.u1.id);
  assert.equal(viewed.fetched,false);assert.equal(viewed.record.week,'2026-11-12');assert.equal(viewed.record.clearCount,2);
  await f.records.view(ctx('u2'),chars.u1.id);
  assert.equal(schedulerCalls(f.calls).length,1);
  assert.equal(f.calls.filter(c=>c.path==='list').length,0,'ocid comes from the stored connection');
});
test('an empty cache is filled once, and refresh within five minutes is answered from cache',async t=>{
  const f=setup(t),{chars}=await f.ready();
  const first=await f.records.view(ctx(),chars.u1.id);
  assert.equal(first.fetched,true);assert.equal(schedulerCalls(f.calls).length,1);
  assert.equal((await f.records.view(ctx(),chars.u1.id)).fetched,false);
  assert.deepEqual(await f.records.refresh(ctx(),chars.u1.id,'current'),{cached:true});
  assert.equal(schedulerCalls(f.calls).length,1);
  f.advance(6*60_000);
  assert.deepEqual(await f.records.refresh(ctx(),chars.u1.id,'current'),{cached:false});
  assert.equal(schedulerCalls(f.calls).length,2);
});
test('last week is read once by date and then kept as a final record',async t=>{
  const f=setup(t),{chars}=await f.ready();
  const last=await f.records.view(ctx(),chars.u1.id,'last');
  assert.deepEqual(schedulerCalls(f.calls).map(c=>c.date),['2026-11-11']);
  assert.equal(last.record.week,'2026-11-05');assert.equal(last.record.final,true);assert.equal(last.record.clearCount,12);
  assert.deepEqual(last.record.cleared.map(b=>`${b.difficulty} ${b.name}`),['익스트림 스우','카오스 감시자 칼로스','카오스 자쿰']);
  assert.equal(clearedValue(last.record.cleared,DEFAULT_CRYSTAL_PRICES),545_000_000+1_230_000_000);
  assert.deepEqual(await f.records.refresh(ctx(),chars.u1.id,'last'),{cached:true});
  assert.equal(schedulerCalls(f.calls).length,1);
});
test('a mid-day sweep snapshot of last Wednesday is not final, so refresh reads that day again',async t=>{
  const f=setup(t),{chars}=await f.ready();
  f.repository.db.prepare('INSERT INTO scheduler_snapshots VALUES(?,?,?,?,?,?)').run('g','t',chars.u1.id,'2026-11-11',START-12*3600_000,JSON.stringify({date:'2026-11-11',bosses:[],weeklyBossCount:3,weeklyBossLimit:12}));
  const cached=await f.records.view(ctx(),chars.u1.id,'last');
  assert.equal(cached.fetched,false);assert.equal(cached.record.final,false);assert.equal(cached.record.clearCount,3);
  await f.records.refresh(ctx(),chars.u1.id,'last');
  assert.equal(f.records.cached(ctx(),chars.u1.id,'last').clearCount,12);
});
test('party members read with the owner key; others and unconnected owners are refused',async t=>{
  const f=setup(t,{connect:['u1','u3']}),{chars,party}=await f.ready();
  // u2 never connected a key; a manual registration still lets them join the party.
  const manual=f.service.register(ctx('u2'),{name:'모찌',world:'루나'},'manual');
  f.service.addCharacter(ctx(),party.id,manual.id,'add-manual');
  await f.records.view(ctx('u2'),chars.u1.id);
  assert.equal(schedulerCalls(f.calls)[0].user,'u1');
  await assert.rejects(f.records.view(ctx('u3'),chars.u1.id),{code:'FORBIDDEN'});
  assert.throws(()=>f.records.history(ctx('u3'),chars.u1.id),{code:'FORBIDDEN'});
  await assert.rejects(f.records.view(ctx(),manual.id),/등록자가 아직 API 키를 연결하지 않았어요/);
});
test('saving requires the record that was shown and overwrites the same week',async t=>{
  const f=setup(t),{chars}=await f.ready();
  const {record}=await f.records.view(ctx(),chars.u1.id);
  assert.throws(()=>f.records.save(ctx(),chars.u1.id,record.day,record.collectedAt-1),{code:'STALE'});
  f.records.save(ctx('u2'),chars.u1.id,record.day,record.collectedAt);
  f.advance(6*60_000);await f.records.refresh(ctx(),chars.u1.id,'current');
  const newer=f.records.cached(ctx(),chars.u1.id,'current');
  f.records.save(ctx(),chars.u1.id,newer.day,newer.collectedAt);
  const weeks=f.records.history(ctx(),chars.u1.id).weeks;
  assert.equal(weeks.length,1);assert.equal(weeks[0].savedBy,'u1');assert.equal(weeks[0].collectedAt,newer.collectedAt);
});

let n=0;
function fake(type,properties={}) {
  return {id:`i${++n}`,user:{id:'u1'},guildId:'g',channel:{id:'t',isThread:()=>true},deferred:false,replied:false,outputs:[],followUps:[],
    inGuild:()=>true,isAutocomplete:()=>false,isChatInputCommand:()=>type==='command',isButton:()=>type==='button',isStringSelectMenu:()=>type==='select',isUserSelectMenu:()=>type==='user',isModalSubmit:()=>type==='modal',
    message:{flags:{has:()=>true}},
    async deferReply(){this.deferred=true;},async deferUpdate(){this.deferred=true;},async deleteReply(){},
    async editReply(p){this.outputs.push(p);},async reply(p){this.replied=true;this.outputs.push(p);},async followUp(p){if(p.flags===MessageFlags.Ephemeral)this.outputs.push(p);else this.followUps.push(p);},async showModal(p){this.replied=true;this.outputs.push(p);},...properties};
}
const command=(root,sub,values={},user='u1')=>fake('command',{user:{id:user},commandName:root,options:{getSubcommand:()=>sub,getString:k=>values[k]??null,getBoolean:()=>null,getUser:()=>null,getNumber:()=>null}});
const fields=values=>({getTextInputValue:k=>values[k]});
async function handlerFor(t) {
  const f=setup(t),ids=await f.ready(),prices=new PriceBook(f.repository),distributions=new DistributionBook({repository:f.repository,service:f.service});
  const handler=createHandler({service:f.service,guildId:'g',tracker:f.tracker,connections:f.connections,records:f.records,prices,distributions,verifyContext:async i=>({...ctx(i.user.id)}),resolveOwners:async(_,list)=>new Set(list)});
  return {...f,...ids,handler,distributions,prices};
}

const users=ids=>({first:()=>ids[0]?{id:ids[0]}:undefined});
// Opens 인원 편집 (a modal) and submits it with `edit` applied to the prefilled lines.
async function editSizes(handler,characterId,week,edit,user='u1') {
  const open=fake('button',{user:{id:user},customId:`mp:bhedit:${characterId}:${week}`});await handler(open);
  const form=open.outputs[0].toJSON?.();
  if(!form) return {open};
  const lines=form.components[1].component.value.split('\n');
  const submit=fake('modal',{user:{id:user},customId:form.custom_id,message:undefined,fields:{getTextInputValue:()=>edit(lines).join('\n')}});await handler(submit);
  return {open,form,lines,submit};
}
test('분배수익 추가: one form (분배자 @, 품목, 거래금), party-member check, public card with per-character ratios',async t=>{
  const {handler,party,distributions,chars}=await handlerFor(t);
  // The party button opens the form directly; no "분배할 아이템이 있나요?" question.
  const open=fake('button',{customId:`mp:dist:${party.id}`});await handler(open);
  const form=open.outputs[0].toJSON();
  assert.equal(form.custom_id,`mp:modal:distadd:${party.id}`);
  // A price-reference line (메이플 증권) sits above the three inputs.
  assert.equal(form.components[0].type,10);assert.match(form.components[0].content,/mitemprice\.kr/);
  assert.deepEqual(form.components.slice(1).map(c=>[c.label,c.component.type]),[['분배자',3],['거래 품목',4],['거래금 (경매장 판매 금액)',4]]);
  // Only this party's members are offered as distributor.
  assert.deepEqual(form.components[1].component.options.map(o=>[o.value,o.label]),[['u1','도토리'],['u2','모찌']]);
  const fields=(seller,price='10억')=>({getStringSelectValues:()=>[seller],getTextInputValue:k=>({item:'미트라의 분노',price})[k]});
  const outsider=fake('modal',{customId:form.custom_id,fields:fields('u3'),message:undefined});await handler(outsider);
  assert.equal(outsider.outputs[0].content,'해당 파티의 인원이 아닙니다.');
  const posted=[];const submit=fake('modal',{customId:form.custom_id,fields:fields('u2'),message:undefined,async followUp(p){posted.push(p);return {id:'card-msg'};}});await handler(submit);
  const card=posted[0].embeds[0].toJSON();
  assert.match(card.description,/^분배자 <@u2>\n거래 품목 : \*\*미트라의 분노\*\*\n거래금 \*\*10억 메소\*\* → 분배자 실수령 \*\*9억 5,000만 메소\*\* \(수수료 5%\)/);
  // Everyone the same: 10억 × 0.9025 ÷ (2 − 0.05). The member is sent ÷0.95 so the fee leaves the same amount;
  // the distributor keeps the rest (1 meso of rounding).
  assert.deepEqual(card.description.split('\n\n')[1].split('\n'),['**모찌** (분배자) · 비율 1 : **4억 6,282만 513 메소**','**도토리** · 비율 1 : **4억 6,282만 512 메소** (보낼 금액 4억 8,717만 9,487 메소)']);
  const record=distributions.list(ctx(),party.id)[0];assert.equal(record.messageId,'card-msg');
  assert.deepEqual(record.members.map(m=>m.characterId),[chars.u2.id,chars.u1.id]);
  // Ratio adjustment is for the distributor and the person who registered the record.
  const adjust=posted[0].components[0].toJSON().components[1];assert.equal(adjust.label,'분배수익 조정');
  assert.deepEqual(posted[0].components[0].toJSON().components.map(b=>b.label),['수정','분배수익 조정'],'no MVP button');
  const outsider2=fake('button',{user:{id:'u3'},customId:adjust.custom_id});await handler(outsider2);assert.match(outsider2.outputs[0].content,/분배자 또는 기록을 등록한 사람만/);
  const registrant=fake('button',{customId:adjust.custom_id});await handler(registrant);assert.match(registrant.outputs[0].embeds[0].toJSON().title,/^분배수익 조정/);
  const editor=fake('button',{user:{id:'u2'},customId:adjust.custom_id});await handler(editor);
  const target=fake('select',{user:{id:'u2'},customId:editor.outputs[0].components[0].toJSON().components[0].custom_id,values:['0']});await handler(target);
  const ratioMenu=target.outputs[0].components[1].toJSON().components[0];
  assert.equal(ratioMenu.options.length,9);
  const set=fake('select',{user:{id:'u2'},customId:ratioMenu.custom_id,values:['3']});await handler(set);
  assert.match(set.outputs[0].embeds[0].toJSON().description,/^▶ \*\*모찌\*\* \(분배자\) · 비율 3 : 7억 324만 6,753 메소\n\*\*도토리\*\* · 비율 1 : 2억 3,441만 5,584 메소$/);
  assert.equal(distributions.get(ctx(),record.id).ratios.join(''),'11','nothing is saved before 비율 반영');
  const edited=[];const channel={id:'t',isThread:()=>true,messages:{fetch:async id=>({id,async edit(p){edited.push(p);}})}};
  const apply=fake('button',{user:{id:'u2'},channel,customId:set.outputs[0].components[2].toJSON().components[1].custom_id});await handler(apply);
  assert.match(apply.outputs[0].content,/비율을 반영/);
  assert.deepEqual(distributions.get(ctx(),record.id).ratios,[3,1]);
  assert.match(edited[0].embeds[0].toJSON().description,/\*\*모찌\*\* \(분배자\) · 비율 3 : \*\*7억 324만 6,753 메소\*\*/);
  const log=distributions.edits(record.id);assert.deepEqual(JSON.parse(log[0].before_json).ratios,[1,1]);
  // 비율 초기화 sets everyone back to 1 in the draft.
  const reset=fake('button',{user:{id:'u2'},customId:set.outputs[0].components[2].toJSON().components[0].custom_id});await handler(reset);
  assert.match(reset.outputs[0].embeds[0].toJSON().description,/비율 1 : 4억 6,282만 513 메소\n.*비율 1 : 4억 6,282만 512 메소$/);
  // MVP buttons on older cards only explain that the discount is gone; nothing changes.
  const mvp=fake('button',{user:{id:'u2'},channel,customId:`mp:distmvp:${record.id}`});await handler(mvp);
  assert.match(mvp.outputs[0].content,/MVP 할인은 없어졌어요/);assert.equal(distributions.edits(record.id).length,1);
  // Old question buttons explain the new flow.
  const legacy=fake('button',{customId:`mp:distyes:${party.id}`});await handler(legacy);assert.match(legacy.outputs[0].content,/분배수익 추가/);
  // Editing the head count resets ratios and falls back to A~F labels.
  const editSubmit=fake('modal',{user:{id:'u2'},customId:`mp:modal:distedit:${record.id}`,fields:{getTextInputValue:k=>({item:'미트라의 분노',price:'12억',members:'3'})[k]}});await handler(editSubmit);
  const after=distributions.get(ctx(),record.id);assert.deepEqual(after.ratios,[1,1,1]);assert.equal(after.members,null);
  assert.match(editSubmit.outputs[0].embeds[0].toJSON().description,/\*\*A\*\* \(분배자\) · 비율 1 : [\s\S]*\*\*C\*\* · 비율 1 :/);
});
test('분배금 계산: calculator in the bottom row, A~F ratios 1~9, equal amounts after the fee, nothing stored',async t=>{
  const {handler,repository}=await handlerFor(t);
  const roster=fake('button',{customId:'mp:roster:all:0'});await handler(roster);
  assert.deepEqual(roster.outputs[0].components.at(-1).toJSON().components.map(b=>b.label),['보스방','캐릭터','파티','분배금 계산']);
  const open=fake('button',{customId:'mp:calc'});await handler(open);
  const form=open.outputs[0].toJSON();
  assert.equal(form.custom_id,'mp:modal:calc');assert.deepEqual(form.components.map(c=>c.label),['거래금 (경매장 판매 금액)','분배 인원수']);
  assert.deepEqual(form.components[1].component.options.map(o=>o.label),['1명','2명','3명','4명','5명','6명']);
  const submit=fake('modal',{customId:'mp:modal:calc',fields:{getTextInputValue:()=>'25억',getStringSelectValues:()=>['3']},message:undefined});await handler(submit);
  const lines=submit.outputs[0].embeds[0].toJSON().description.split('\n');
  assert.equal(lines[0],'거래금 **25억 메소** → 분배자 실수령 **23억 7,500만 메소** (수수료 5%)');
  // 25억 × 0.9025 ÷ (3 − 0.05) = 7억 6,483만 508 for everyone, A (distributor) included.
  assert.deepEqual(lines.slice(2),['**A** (분배자) · 비율 1 : **7억 6,483만 508 메소**','**B** · 비율 1 : **7억 6,483만 508 메소** (보낼 금액 8억 508만 4,746 메소)','**C** · 비율 1 : **7억 6,483만 508 메소** (보낼 금액 8억 508만 4,746 메소)']);
  const [adjust]=submit.outputs[0].components[0].toJSON().components;
  const editor=fake('button',{customId:adjust.custom_id});await handler(editor);
  const pick=fake('select',{customId:editor.outputs[0].components[0].toJSON().components[0].custom_id,values:['1']});await handler(pick);
  const set=fake('select',{customId:pick.outputs[0].components[1].toJSON().components[0].custom_id,values:['2']});await handler(set);
  const apply=fake('button',{customId:set.outputs[0].components[2].toJSON().components[1].custom_id});await handler(apply);
  // Ratios 1:2:1 → B gets 25억 × 0.9025 × 2 ÷ (4 − 0.05).
  assert.match(apply.outputs[0].embeds[0].toJSON().description,/\*\*B\*\* · 비율 2 : \*\*11억 4,240만 5,063 메소\*\*/);
  assert.equal(apply.outputs[0].components[0].toJSON().components.length,1,'no MVP button');
  const mvp=fake('button',{customId:'mp:calcmvp:2500000000:121:0'});await handler(mvp);
  assert.match(mvp.outputs[0].content,/MVP 할인은 없어졌어요/);
  assert.equal(repository.db.prepare('SELECT count(*) AS n FROM distributions').get().n,0);
  const tampered=fake('button',{customId:'mp:calcshow:25:0000:0'});await handler(tampered);assert.match(tampered.outputs[0].content,/비율을 다시 선택/);
});
test('crystal price command updates the table shown in party revenue',async t=>{
  const {handler,service,party}=await handlerFor(t);
  service.addBoss(ctx(),party.id,'kalos','카오스','boss');
  const set=command('결정석','가격수정',{'보스':'kalos','난이도':'카오스','가격':'13억'});await handler(set);
  assert.match(set.outputs[0].content,/12억 3,000만 메소 → 13억 메소/);
  const detail=fake('button',{customId:`mp:detail:${party.id}`});await handler(detail);
  const field=detail.outputs[0].embeds[0].toJSON().fields.find(f=>f.name==='등록 보스 및 예상 수익');
  assert.deepEqual(block(field.value),['1. CHAOS 감시자 칼로스 (2인) : 6억 5,000만 메소']);assert.match(field.value,/\*\*주간 합계 6억 5,000만 메소\*\*$/);
});

test('saved clears can be split by party size up to each boss limit, owner only, and survive re-saving',async t=>{
  const f=setup(t),{chars}=await f.ready();
  const {record}=await f.records.view(ctx(),chars.u1.id,'last');f.records.save(ctx(),chars.u1.id,record.day,record.collectedAt);
  const prices=DEFAULT_CRYSTAL_PRICES;
  assert.deepEqual(f.records.week(ctx(),chars.u1.id,'2026-11-05').week.cleared.map(b=>[b.name,entryLimit(b)]),[['스우',2],['감시자 칼로스',6],['자쿰',6]]);
  assert.equal(entryLimit({bossId:'adversary',difficulty:'하드'}),3);
  const edited=f.records.setPartySize(ctx(),chars.u1.id,'2026-11-05',0,1,3);
  assert.equal(edited.week.rev,1);assert.equal(entryShare(edited.week.cleared[1],prices),410_000_000);
  assert.equal(clearedValue(edited.week.cleared,prices),545_000_000+410_000_000);
  assert.throws(()=>f.records.setPartySize(ctx(),chars.u1.id,'2026-11-05',0,0,2),{code:'STALE'});
  assert.throws(()=>f.records.setPartySize(ctx(),chars.u1.id,'2026-11-05',1,0,3),/1~2명/);
  assert.throws(()=>f.records.setPartySize(ctx('u2'),chars.u1.id,'2026-11-05',1,0,2),{code:'FORBIDDEN'});
  f.records.setPartySize(ctx(),chars.u1.id,'2026-11-05',1,0,2);
  f.records.save(ctx(),chars.u1.id,record.day,record.collectedAt);
  assert.deepEqual(f.records.week(ctx(),chars.u1.id,'2026-11-05').week.cleared.map(b=>b.partySize??1),[2,3,1]);
});

const weekMenu=out=>out.components[0].toJSON().components[0];
test('history dropdown lists saved weeks plus unsaved this/last week as "n월 n주차"',async t=>{
  const {handler,chars,calls}=await handlerFor(t);
  const open=command('보스기록','히스토리',{'캐릭터':chars.u1.id},'u2');await handler(open);
  assert.match(open.followUps[0].content,/^<@u1> <@u2>님이 \*\*도토리\*\*의 보스 히스토리/);
  const menu=weekMenu(open.outputs[0]);
  assert.equal(menu.custom_id,`mp:bhpick:${chars.u1.id}`);
  assert.deepEqual(menu.options.map(o=>[o.label,o.description]),[
    ['11월 2주차 (11/12~11/18)','이번 주 · 저장 전 (선택하면 불러와요)'],
    ['11월 1주차 (11/5~11/11)','지난주 · 저장 전 (선택하면 불러와요)']]);
  assert.equal(open.outputs[0].embeds[0].toJSON().fields,undefined,'nothing is printed until a week is picked');
  assert.equal(schedulerCalls(calls).length,0,'opening the history never calls the API');
});
test('picking an unsaved week loads a preview once; saving makes it a saved week that is never requested again',async t=>{
  const {handler,chars,calls}=await handlerFor(t);
  const pick=fake('select',{customId:`mp:bhpick:${chars.u1.id}`,values:['2026-11-05']});await handler(pick);
  assert.equal(pick.outputs[0].embeds[0].toJSON().title,'도토리 · 11월 1주차 (11/5~11/11) 보스 기록 (저장 전)');
  const buttons=pick.outputs[0].components[0].toJSON().components;
  assert.deepEqual(buttons.map(b=>b.label),['저장','저장 안 함','갱신','히스토리로']);
  assert.equal(schedulerCalls(calls).length,1);
  // Owner saves → back to the saved week with a pointer to 인원 편집; set 칼로스 to 2 people in the form.
  const save=fake('button',{customId:buttons[0].custom_id});await handler(save);
  assert.equal(save.outputs[0].embeds[0].toJSON().title,'도토리 · 11월 1주차 (11/5~11/11)');
  assert.match(save.outputs[0].content,/\*\*인원 편집\*\*에서 보스별로/);
  const {submit}=await editSizes(handler,chars.u1.id,'2026-11-05',lines=>lines.map(l=>l.startsWith('2.')?l.replace(/: 1$/,': 2'):l));
  assert.equal(submit.outputs[0].content,'보스 1개의 인원을 바꿨어요.');
  // The reported bug: picking the saved week again must show the saved result, not ask to load or save.
  for(let n=0;n<3;n++) {
    const again=fake('select',{customId:`mp:bhpick:${chars.u1.id}`,values:['2026-11-05']});await handler(again);
    const emb=again.outputs[0].embeds[0].toJSON();
    assert.equal(again.outputs[0].content,null);assert.equal(emb.title,'도토리 · 11월 1주차 (11/5~11/11)');
    assert.ok(block(emb.description).includes('2. CHAOS 감시자 칼로스 (2인) : 6억 1,500만 메소'));
    assert.ok(!JSON.stringify(again.outputs[0].components.map(r=>r.toJSON())).includes('bhsave'));
  }
  // Old "지난주 불러오기" buttons from earlier messages also show the saved week.
  const legacy=fake('button',{customId:`mp:bhload:${chars.u1.id}:last`});await handler(legacy);
  assert.equal(legacy.outputs[0].embeds[0].toJSON().title,'도토리 · 11월 1주차 (11/5~11/11)');
  assert.equal(schedulerCalls(calls).length,1,'no further API requests after saving');
  // Opening the history now defaults to the saved week, marked as saved in the dropdown.
  const open=command('보스기록','히스토리',{'캐릭터':chars.u1.id});await handler(open);
  const menu=weekMenu(open.outputs[0]);
  assert.match(menu.options[1].description,/^지난주 · 저장됨 · 클리어 3개 · 1인 몫/);assert.equal(menu.options[1].default,true);
  assert.equal(open.outputs[0].embeds[0].toJSON().title,'도토리 · 11월 1주차 (11/5~11/11)');
  assert.deepEqual(open.outputs[0].components.slice(1,3).map(r=>r.toJSON().components.map(b=>b.label)),[['이번 주 저장'],['인원 편집','다른 캐릭터']]);
});
test('a saved current week offers an explicit reload; party members see results without edit controls',async t=>{
  const {handler,chars,calls,advance}=await handlerFor(t);
  const pick=fake('select',{user:{id:'u2'},customId:`mp:bhpick:${chars.u1.id}`,values:['2026-11-12']});await handler(pick);
  assert.match(pick.followUps[0].content,/^<@u1> <@u2>님이/);assert.deepEqual(pick.followUps[0].allowedMentions,{users:['u1']});
  const save=fake('button',{user:{id:'u2'},customId:pick.outputs[0].components[0].toJSON().components[0].custom_id});await handler(save);
  assert.match(save.outputs[0].content,/저장했어요/);assert.equal(save.outputs[0].embeds[0].toJSON().title,'도토리 · 11월 2주차 (11/12~11/18)');
  assert.deepEqual(save.outputs[0].components.slice(1,3).map(r=>r.toJSON().components.map(b=>b.label)),[['지난주 저장'],['이번 주 다시 불러오기','다른 캐릭터']],'a party member cannot edit sizes');
  const sneak=fake('button',{user:{id:'u2'},customId:`mp:bhedit:${chars.u1.id}:2026-11-12`});await handler(sneak);assert.match(sneak.outputs[0].content,/본인만 보스 기록을 편집/);
  const calm=fake('select',{user:{id:'u2'},customId:`mp:bhpick:${chars.u1.id}`,values:['2026-11-12']});await handler(calm);
  assert.equal(calm.followUps.length,0);assert.equal(schedulerCalls(calls).length,1);
  advance(6*60_000);
  const reload=fake('button',{user:{id:'u2'},customId:save.outputs[0].components[2].toJSON().components[0].custom_id});await handler(reload);
  assert.match(reload.outputs[0].embeds[0].toJSON().title,/\(저장 전\)$/);assert.equal(reload.followUps.length,1);assert.equal(schedulerCalls(calls).length,2);
  const skip=fake('button',{user:{id:'u2'},customId:reload.outputs[0].components[0].toJSON().components[1].custom_id});await handler(skip);
  assert.equal(skip.outputs[0].content,'저장하지 않았어요.');
});
test('인원 편집 opens one form with every boss; a wrong line saves nothing and offers a retry',async t=>{
  const {handler,records,chars}=await handlerFor(t);
  const {record}=await records.view(ctx(),chars.u1.id,'last');records.save(ctx(),chars.u1.id,record.day,record.collectedAt);
  const ok=await editSizes(handler,chars.u1.id,'2026-11-05',lines=>lines);
  assert.match(ok.form.custom_id,new RegExp(`^mp:modal:bhsizes:${chars.u1.id}:2026-11-05:0$`));
  assert.equal(ok.form.components[0].type,10,'an explanation line above the input');
  assert.deepEqual(ok.lines,['1. 익스트림 스우 (최대 2) : 1','2. 카오스 감시자 칼로스 (최대 6) : 1','3. 카오스 자쿰 (최대 6) : 1']);
  assert.equal(ok.submit.outputs[0].content,'바뀐 인원이 없어요.');
  // 스우 allows 2 at most: nothing is saved, the reply lists the line and reopens the form.
  const bad=await editSizes(handler,chars.u1.id,'2026-11-05',lines=>[lines[0].replace(/: 1$/,': 3'),lines[1].replace(/: 1$/,': 4'),'9. 없는 보스 : 1']);
  assert.match(bad.submit.outputs[0].content,/^저장하지 않았어요/);assert.match(bad.submit.outputs[0].content,/스우: 인원은 1~2명/);assert.match(bad.submit.outputs[0].content,/9번 보스가 없어요/);
  assert.deepEqual(records.week(ctx(),chars.u1.id,'2026-11-05').week.cleared.map(b=>b.partySize??1),[1,1,1]);
  const [retry,back]=bad.submit.outputs[0].components[0].toJSON().components;
  assert.equal(retry.custom_id,`mp:bhedit:${chars.u1.id}:2026-11-05`);
  const backed=fake('button',{customId:back.custom_id});await handler(backed);
  assert.equal(backed.outputs[0].embeds[0].toJSON().title,'도토리 · 11월 1주차 (11/5~11/11)');
  // Several bosses at once, with "명" accepted and untouched lines left out.
  const many=await editSizes(handler,chars.u1.id,'2026-11-05',lines=>[lines[0].replace(/: 1$/,': 2명'),lines[2].replace(/: 1$/,': 5')]);
  assert.equal(many.submit.outputs[0].content,'보스 2개의 인원을 바꿨어요.');
  assert.deepEqual(records.week(ctx(),chars.u1.id,'2026-11-05').week.cleared.map(b=>b.partySize??1),[2,1,5]);
  // A form opened before that edit is stale.
  const stale=fake('modal',{customId:ok.form.custom_id,message:undefined,fields:{getTextInputValue:()=>ok.lines.join('\n')}});await handler(stale);
  assert.match(stale.outputs[0].content,/그 사이 기록이 바뀌었어요/);
});

test('boss history is reached like 스펙 변화: roster button → character picker → history, with a way back',async t=>{
  const {handler,service,chars}=await handlerFor(t);
  const roster=fake('button',{customId:'mp:roster:all:0'});await handler(roster);
  const tools=roster.outputs[0].components.map(r=>r.toJSON().components).find(r=>r.some(b=>b.label==='스펙 변화'));
  assert.deepEqual(tools.map(b=>b.label),['캐릭터 추가 / 삭제','스펙 변화','보스 히스토리','내 스케줄러']);
  // The roster button opens the viewer's own (strongest) character straight away, with no notice to anyone.
  assert.equal(tools[2].custom_id,'mp:bhmine');
  const mine=fake('button',{customId:tools[2].custom_id});await handler(mine);
  assert.equal(mine.outputs[0].embeds[0].toJSON().title,'도토리 · 보스 히스토리');assert.equal(mine.followUps.length,0);
  // u1 sees their own character first, then the party member's; u3 (no shared party) is not listed.
  const picker=fake('button',{customId:'mp:bhpicker:0'});await handler(picker);
  const menu=picker.outputs[0].components[0].toJSON().components[0];
  assert.equal(menu.custom_id,'mp:selectbh');assert.deepEqual(menu.options.map(o=>o.label),['도토리','모찌']);
  assert.deepEqual(picker.outputs[0].components.at(-1).toJSON().components.map(b=>b.label),['보스방','캐릭터','파티','분배금 계산']);
  const lonely=fake('button',{user:{id:'u3'},customId:'mp:bhpicker:0'});await handler(lonely);
  assert.deepEqual(lonely.outputs[0].components[0].toJSON().components[0].options.map(o=>o.label),['감자']);
  // Opening a party member's history from the picker notifies them, like the slash command.
  const open=fake('select',{customId:'mp:selectbh',values:[chars.u2.id]});await handler(open);
  assert.equal(open.outputs[0].embeds[0].toJSON().title,'모찌 · 보스 히스토리');
  assert.match(open.followUps[0].content,/^<@u2> <@u1>님이 \*\*모찌\*\*의 보스 히스토리/);
  const rows=open.outputs[0].components.map(r=>r.toJSON().components.map(c=>c.label??c.custom_id));
  assert.deepEqual(rows.slice(1),[['이번 주 저장','지난주 저장'],['다른 캐릭터'],['보스방','캐릭터','파티','분배금 계산']]);
  const back=fake('button',{customId:open.outputs[0].components[2].toJSON().components[0].custom_id});await handler(back);
  assert.equal(back.outputs[0].components[0].toJSON().components[0].custom_id,'mp:selectbh');
  // Picking a character outside the viewer's parties is refused.
  const outsider=fake('select',{customId:'mp:selectbh',values:[chars.u3.id]});await handler(outsider);
  assert.match(outsider.outputs[0].content,/같은 파티의 파티원/);
});
test('preview and editor screens also carry the home navigation row',async t=>{
  const {handler,records,chars}=await handlerFor(t);
  const pick=fake('select',{customId:`mp:bhpick:${chars.u1.id}`,values:['2026-11-05']});await handler(pick);
  assert.deepEqual(pick.outputs[0].components.at(-1).toJSON().components.map(b=>b.label),['보스방','캐릭터','파티','분배금 계산']);
  const save=fake('button',{customId:pick.outputs[0].components[0].toJSON().components[0].custom_id});await handler(save);
  assert.deepEqual(save.outputs[0].components.at(-1).toJSON().components.map(b=>b.label),['보스방','캐릭터','파티','분배금 계산']);
  const bad=await editSizes(handler,chars.u1.id,'2026-11-05',()=>['1. 스우 : 9']);
  assert.deepEqual(bad.submit.outputs[0].components.at(-1).toJSON().components.map(b=>b.label),['보스방','캐릭터','파티','분배금 계산']);
});

test('history save buttons save this week or last week directly and disappear once saved',async t=>{
  const {handler,chars,calls,repository,advance}=await handlerFor(t);
  const open=command('보스기록','히스토리',{'캐릭터':chars.u1.id});await handler(open);
  const saves=open.outputs[0].components[1].toJSON().components;
  assert.deepEqual(saves.map(b=>[b.label,b.custom_id]),[['이번 주 저장',`mp:bhquick:${chars.u1.id}:current`],['지난주 저장',`mp:bhquick:${chars.u1.id}:last`]]);
  // A mid-day Wednesday snapshot is not final, so saving last week reads the final day once.
  repository.db.prepare('INSERT INTO scheduler_snapshots VALUES(?,?,?,?,?,?)').run('g','t',chars.u1.id,'2026-11-11',Date.parse('2026-11-11T03:00:00Z'),JSON.stringify({date:'2026-11-11',bosses:[],weeklyBossCount:3,weeklyBossLimit:12}));
  const last=fake('button',{customId:saves[1].custom_id});await handler(last);
  assert.deepEqual(schedulerCalls(calls).map(c=>c.date),['2026-11-11']);
  assert.match(last.outputs[0].content,/^11월 1주차 \(11\/5~11\/11\) 보스 기록을 저장했어요\.\n\*\*인원 편집\*\*에서/);
  assert.equal(last.outputs[0].embeds[0].toJSON().title,'도토리 · 11월 1주차 (11/5~11/11)');
  // This week: saved straight away; a second save within five minutes reuses the cache.
  const current=fake('button',{customId:saves[0].custom_id});await handler(current);
  assert.equal(schedulerCalls(calls).length,2);
  const after=command('보스기록','히스토리',{'캐릭터':chars.u1.id});await handler(after);
  const labels=after.outputs[0].components.map(r=>r.toJSON().components.map(c=>c.label??c.custom_id));
  assert.ok(!labels.flat().some(l=>/저장$/.test(l)),'no save buttons once both weeks are saved');
  assert.deepEqual(labels[1],['인원 편집','이번 주 다시 불러오기','다른 캐릭터']);
  assert.ok(after.outputs[0].components[0].toJSON().components[0].options.every(o=>/저장됨/.test(o.description)));
  advance(60_000);
  assert.equal(schedulerCalls(calls).length,2,'opening the saved history never requests again');
});
test('a party member saving with the save button returns to the saved week and notifies the owner',async t=>{
  const {handler,chars}=await handlerFor(t);
  const save=fake('button',{user:{id:'u2'},customId:`mp:bhquick:${chars.u1.id}:last`});await handler(save);
  assert.equal(save.outputs[0].embeds[0].toJSON().title,'도토리 · 11월 1주차 (11/5~11/11)');
  assert.match(save.outputs[0].content,/저장했어요/);
  assert.match(save.followUps[0].content,/^<@u1> <@u2>님이/);
  const outsider=fake('button',{user:{id:'u3'},customId:`mp:bhquick:${chars.u1.id}:current`});await handler(outsider);
  assert.match(outsider.outputs[0].content,/같은 파티의 파티원/);
});

test('monthly bosses are listed last without a number, and editing still targets the right entry',async t=>{
  const {handler,chars,repository,records}=await handlerFor(t);
  const cleared=[
    {name:'스우',bossId:'lotus',difficulty:'익스트림',monthly:false},
    {name:'검은 마법사',bossId:'blackmage',difficulty:'익스트림',monthly:true},
    {name:'감시자 칼로스',bossId:'kalos',difficulty:'카오스',monthly:false},
  ];
  repository.db.prepare('INSERT INTO boss_history VALUES(?,?,?,?,?,?,?)').run('g','t',chars.u1.id,'2026-11-05',JSON.stringify({week:'2026-11-05',day:'2026-11-11',clearCount:2,clearLimit:12,cleared}),'u1',1);
  const open=command('보스기록','히스토리',{'캐릭터':chars.u1.id});await handler(open);
  assert.deepEqual(block(open.outputs[0].embeds[0].toJSON().description),['1. EXTREME 스우 (1인) : 5억 4,500만 메소','2. CHAOS 감시자 칼로스 (1인) : 12억 3,000만 메소','• EXTREME 검은 마법사 (월간 · 1인) : 56억 8,000만 메소']);
  // The form lists bosses in the same order as the history: weekly first, the monthly boss last.
  const {lines}=await editSizes(handler,chars.u1.id,'2026-11-05',lines=>lines.map(l=>l.startsWith('2.')?l.replace(/: 1$/,': 3'):l));
  assert.deepEqual(lines,['1. 익스트림 스우 (최대 2) : 1','2. 카오스 감시자 칼로스 (최대 6) : 1','3. 익스트림 검은 마법사 (월간) (최대 6) : 1']);
  // Line "2." edits the 칼로스 entry, not the monthly one stored between them.
  assert.deepEqual(records.week(ctx(),chars.u1.id,'2026-11-05').week.cleared.map(b=>b.partySize??1),[1,1,3]);
});

test('party screen: linked members with level and average power, merged bosses and income, extra distributions',async t=>{
  const {handler,service,party,chars,repository,distributions}=await handlerFor(t);
  // u1 has a spec snapshot (level 290, power 1억); u2 only has the account list level (280) and no power.
  repository.db.prepare('INSERT INTO spec_snapshots VALUES(?,?,?,?,?,?,?)').run('s1','g','t',chars.u1.id,1,'2026-11-12',JSON.stringify({level:290,combatPower:'100000000',equipment:{},skills:{}}));
  for(const [boss,diff] of [['adversary','하드'],['blackmage','익스트림'],['baldrix','노말'],['lotus','노말']]) service.addBoss(ctx(),party.id,boss,diff,`b-${boss}`);
  const open=fake('button',{customId:`mp:detail:${party.id}`});await handler(open);
  const emb=open.outputs[0].embeds[0].toJSON();
  const members=emb.description.split('**파티 캐릭터**\n')[1].split('\n');
  assert.equal(members[0],`· [**도토리**](https://maplescouter.com/ko/info?name=${encodeURIComponent('도토리')}) · Lv.290 · 히어로 · <@u1>`);
  assert.match(members[1],/^· \[\*\*모찌\*\*\]\([^)]+\) · Lv\.280 · 히어로 · <@u2>$/);
  assert.equal(members[2],'평균 전투력 **1억** (1/2명 수집)');
  const bosses=emb.fields.find(f=>f.name==='등록 보스 및 예상 수익');
  assert.deepEqual(block(bosses.value),[
    '1. HARD 최초의 대적자 (2인) : 6억 9,500만 메소',
    '2. NORMAL 발드릭스 (2인) : 6억 6,000만 메소',
    '3. NORMAL 스우 (1인) : 가격 없음',
    '• EXTREME 검은 마법사 (월간 · 2인) : 28억 4,000만 메소']);
  assert.match(bosses.value,/\*\*주간 합계 13억 5,500만 메소\*\* · 월간 28억 4,000만 메소$/);
  assert.equal(emb.fields.find(f=>f.name==='추가 분배수익').value,'없음');
  assert.ok(!emb.fields.some(f=>f.name.startsWith('결정석 수익')),'income is no longer a separate field');
  distributions.create(ctx(),{partyId:party.id,sellerId:'u2',item:'미트라의 분노',price:'10억'},'d1');
  const again=fake('button',{customId:`mp:detail:${party.id}`});await handler(again);
  assert.equal(again.outputs[0].embeds[0].toJSON().fields.find(f=>f.name==='추가 분배수익').value,'**미트라의 분노** · 분배자 <@u2>\n- 실수령액 9억 5,000만 메소\n- 인당 최종 수령액 **4억 6,282만 512 메소**');
});
test('보스 히스토리 without a character opens the viewer\'s strongest character, or says there is none',async t=>{
  const {handler,service,repository,chars}=await handlerFor(t);
  // u1 registers a second character with a higher stored combat power.
  const strong=service.register(ctx(),{name:'본캐',world:'루나',job:'비숍'},'r-strong');
  repository.db.prepare('INSERT INTO spec_snapshots VALUES(?,?,?,?,?,?,?)').run('s-weak','g','t',chars.u1.id,1,'2026-11-12',JSON.stringify({level:280,combatPower:'100000000',equipment:{},skills:{}}));
  repository.db.prepare('INSERT INTO spec_snapshots VALUES(?,?,?,?,?,?,?)').run('s-strong','g','t',strong.id,1,'2026-11-12',JSON.stringify({level:285,combatPower:'900000000',equipment:{},skills:{}}));
  const cmd=command('보스기록','히스토리',{});await handler(cmd);
  assert.equal(cmd.outputs[0].embeds[0].toJSON().title,'본캐 · 보스 히스토리');
  const button=fake('button',{customId:'mp:bhmine'});await handler(button);
  assert.equal(button.outputs[0].embeds[0].toJSON().title,'본캐 · 보스 히스토리');
  // Someone with no character in this room.
  const none=fake('button',{user:{id:'u9'},customId:'mp:bhmine'});await handler(none);
  assert.equal(none.outputs[0].content,'등록된 캐릭터가 없습니다.');
  assert.deepEqual(none.outputs[0].components[0].toJSON().components.map(b=>b.label),['내 API 키 연결','파티원 캐릭터 보기']);
  // Naming a character still opens that one.
  const named=command('보스기록','히스토리',{'캐릭터':chars.u1.id});await handler(named);
  assert.equal(named.outputs[0].embeds[0].toJSON().title,'도토리 · 보스 히스토리');
});
test('home board: actions on top (API 키 연결 · 파티 만들기 · 새로고침), places below; party home links the price site',async t=>{
  const {handler,party}=await handlerFor(t);
  const board=fake('button',{customId:'mp:board'});await handler(board);
  assert.deepEqual(board.outputs[0].components.map(r=>r.toJSON().components.map(b=>b.label)),[['내 API 키 연결','파티 만들기','새로고침'],['캐릭터','파티','보관함','일정 목록','내 일정']]);
  const detail=fake('button',{customId:`mp:detail:${party.id}`});await handler(detail);
  const fields=detail.outputs[0].embeds[0].toJSON().fields;
  assert.equal(fields.at(-1).name,'경매장 시세');assert.match(fields.at(-1).value,/\(https:\/\/mitemprice\.kr\) \(스카니아 기준\)/);
});
test('an old distribution card keeps the old wording and amounts; new cards show what to send',async t=>{
  const {handler,party,distributions,repository}=await handlerFor(t);
  distributions.create(ctx(),{partyId:party.id,sellerId:'u2',item:'미트라의 분노',price:'10억'},'old');
  repository.db.prepare("UPDATE distributions SET formula=1,mvp=1 WHERE id='old'").run();
  const open=fake('select',{customId:'mp:distopen',values:['old']});await handler(open);
  const card=open.outputs[0].embeds[0].toJSON();
  assert.match(card.description,/실수령액 \*\*9억 7,000만 메소\*\* \(× 0\.97 · MVP 할인\)/);
  assert.ok(card.description.includes('비율 1 : **4억 7,045만 메소**'));assert.ok(!card.description.includes('보낼 금액'));
  assert.equal(card.fields[0].name,'계산식 (이전 공식)');
  const detail=fake('button',{customId:`mp:detail:${party.id}`});await handler(detail);
  assert.equal(detail.outputs[0].embeds[0].toJSON().fields.find(f=>f.name==='추가 분배수익').value,'**미트라의 분노** (MVP) · 분배자 <@u2>\n- 실수령액 9억 7,000만 메소\n- 인당 최종 수령액 **4억 7,045만 메소**');
  distributions.create(ctx(),{partyId:party.id,sellerId:'u2',item:'새 아이템',price:'10억'},'new');
  const fresh=fake('select',{customId:'mp:distopen',values:['new']});await handler(fresh);
  const newCard=fresh.outputs[0].embeds[0].toJSON();
  assert.ok(newCard.description.includes('보낼 금액'));assert.equal(newCard.fields[0].name,'계산식');
});
