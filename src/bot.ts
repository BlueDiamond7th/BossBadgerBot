import { Client, Events, GatewayIntentBits, ActivityType } from 'discord.js';
import { Repository } from './store/repository.ts';
import { PartyService } from './store/party-service.ts';
import { createHandler } from './discord/handler.ts';
import { createBoardRefresher } from './discord/board.ts';
import { loadConfig } from './config.ts';
import type { Config } from './config.ts';
import { errorCode } from './core/errors.ts';
import { ErrorLog, setErrorSink, report } from './ops/error-log.ts';
import { PersonalConnections } from './store/connections.ts';
import { SpecTracker } from './store/spec-tracker.ts';
import { BossRecords } from './store/boss-records.ts';
import { PriceBook } from './store/prices.ts';
import { DistributionBook } from './store/distributions.ts';
import { ScheduleService } from './store/schedules.ts';
import { ScheduleWorker } from './jobs/schedule-worker.ts';
import { isParticipant, supportedChannel } from './discord/access.ts';
import { randomUUID } from 'node:crypto';
import { writeFileSync, rmSync } from 'node:fs';

let config: Config;
try {config=loadConfig();} catch(error) {console.error((error as Error).message);process.exit(1);}
const repository=new Repository(config.databasePath);
const service=new PartyService(repository);
const client=new Client({intents:[GatewayIntentBits.Guilds],allowedMentions:{parse:[]},rest:{timeout:15_000}});
const healthFile=process.env.HEALTH_FILE;
if(healthFile) rmSync(healthFile,{force:true});
const heartbeat=healthFile?setInterval(()=>{
  if(client.isReady()) writeFileSync(healthFile,'ready');
  else rmSync(healthFile,{force:true});
},5000):null;
heartbeat?.unref();
// Failures from here on are kept for /오류로그 (30 days, at most 2,000 rows).
const errorLog=new ErrorLog(repository);setErrorSink(errorLog);
// Monitor only: Node still crashes on an uncaught error as before, but the cause is stored first.
process.on('uncaughtExceptionMonitor',error=>report('process',error));
const schedules=new ScheduleService({repository,service});
const refreshBoard=createBoardRefresher(service,schedules);
// Receipt and delivery-job tables grow with every click; prune them at start and then hourly.
function pruneStorage() {
  try {
    const receipts=repository.pruneReceipts(),schedule=schedules.pruneHistory(),errors=errorLog.prune();
    if(receipts||schedule.receipts||schedule.jobs||errors) console.log(`[storage] 정리: 요청 기록 ${receipts+schedule.receipts}건, 알림 작업 ${schedule.jobs}건, 오류 로그 ${errors}건`);
  } catch(error) {report('storage',error,{kind:'background'});}
}
pruneStorage();
const storageTimer=setInterval(pruneStorage,3600_000);storageTimer.unref();
const scheduleWorker=new ScheduleWorker({schedules,guildId:config.guildId,getChannel:id=>client.channels.fetch(id) as Promise<any>,onUpdate:(ctx,channel)=>refreshBoard({channel,id:`schedule-${randomUUID()}`},ctx)});
const connections=new PersonalConnections({repository,service,encryptionKey:config.apiKeyEncryptionKey});
const tracker=new SpecTracker({repository,service,connections});
const records=new BossRecords({repository,service,tracker,connections});
const prices=new PriceBook(repository),distributions=new DistributionBook({repository,service});
const handle=createHandler({service,guildId:config.guildId,tracker,connections,records,prices,distributions,schedules,scheduleWorker,onConnectionChanged:()=>collectSpecs(),refreshBoard,errorLog});
let specTimer: NodeJS.Timeout|undefined,sweepTask: Promise<void>|null=null;
function collectSpecs() {
  if(stopping||sweepTask||!client.isReady()) return;
  tracker.prune();
  if(!connections.vault.configured)return;
  const options={guildId:config.guildId,canCollect:async ctx=>{
    const channel=await client.channels.fetch(ctx.threadId) as any;
    return supportedChannel(channel)&&!channel.archived&&!channel.locked&&await isParticipant(channel,ctx.userId);
  },onUpdate:async ctx=>{
    const channel=await client.channels.fetch(ctx.threadId);
    await refreshBoard({channel,id:`spec-${randomUUID()}`},ctx);
  }};
  sweepTask=(async()=>{await connections.sweep(options);if(!stopping)await tracker.sweep(options);})()
    .catch(error=>{report('spec-sync',error,{kind:'background'});}).finally(()=>{sweepTask=null;});
}
client.once(Events.ClientReady,ready=>{
  if(ready.application.id!==config.applicationId) {console.error('DISCORD_TOKEN과 DISCORD_APPLICATION_ID가 같은 앱의 값인지 확인해 주세요.');client.destroy();repository.close();process.exitCode=1;return;}
  console.log('봇 연결 완료. 스레드에서 /보스방 시작을 실행하세요.');
  collectSpecs();specTimer=setInterval(collectSpecs,3600_000);specTimer.unref();
  void scheduleWorker.start().catch(error=>report('schedule',error,{kind:'background',action:'start'}));
  ready.user.setActivity('/보스방 시작',{type:ActivityType.Listening});
});
client.on(Events.InteractionCreate,interaction=>{void handle(interaction).catch(error=>report('handler',error,{guildId:interaction.guildId,threadId:interaction.channelId}));});
client.on(Events.Error,error=>report('discord',error,{kind:'background'}));
let stopping=false;
async function stop() {if(stopping)return;stopping=true;clearInterval(heartbeat??undefined);clearInterval(specTimer);clearInterval(storageTimer);connections.close();await scheduleWorker.stop();await tracker.stop();await sweepTask;if(healthFile)rmSync(healthFile,{force:true});await client.destroy();repository.close();}
process.once('SIGINT',()=>void stop());process.once('SIGTERM',()=>void stop());
try {await client.login(config.token);} catch(error) {console.error('봇 로그인 실패. 토큰·네트워크 설정을 확인해 주세요.',errorCode(error)??(error as Error).name);await stop();process.exitCode=1;}
