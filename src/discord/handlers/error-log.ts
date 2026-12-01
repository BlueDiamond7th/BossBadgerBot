import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { ERROR_KINDS } from '../../ops/error-log.ts';
import type { ErrorKind } from '../../ops/error-log.ts';
import { requireRule } from '../../core/errors.ts';
import * as view from '../views/index.ts';
import type { View } from '../views/common.ts';
import type { Kit } from '../kit.ts';

// /오류로그 is for server managers only and works in any channel; it never touches a boss room.
export async function errorLogs(k: Kit,i: any) {
  const {guildId,errorLog,need}=k;
  requireRule(i.inGuild()&&i.guildId===guildId,'설정한 디스코드 서버 안에서 사용해 주세요.','FORBIDDEN');
  requireRule(i.memberPermissions?.has(PermissionFlagsBits.ManageGuild),'서버 관리 권한이 있는 사람만 오류 로그를 볼 수 있어요.','FORBIDDEN');
  const log=need(errorLog,'오류 로그');
  if(i.isButton()||i.isStringSelectMenu()) await i.deferUpdate();else await i.deferReply({flags:MessageFlags.Ephemeral});
  const parts=i.isChatInputCommand()?['mp','errlog',i.options.getString('종류')??'all','0']:i.customId.split(':');
  const kindOf=(v: string): ErrorKind|null=>v in ERROR_KINDS?v as ErrorKind:null;
  let payload: View;
  if(parts[1]==='errlogshow') {
    const entry=log.get(guildId,Number(i.values[0]));
    requireRule(entry,'오류 기록을 찾을 수 없어요. 30일이 지나 정리됐을 수 있어요.','NOT_FOUND');
    payload=view.errorDetail(entry,parts[2]??'all',Number(parts[3])||0);
  } else {
    const kind=kindOf(parts[1]==='errlogkind'?i.values[0]:parts[2]);
    payload=view.errorLogList(log.list({guildId,kind,page:Number(parts[3])||0}),kind,log.counts(guildId));
  }
  await i.editReply({...payload,allowedMentions:{parse:[]}});
}
