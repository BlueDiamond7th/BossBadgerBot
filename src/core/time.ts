import { requireRule } from './errors.ts';

// Korea time helpers. Everything here is pure: callers pass the current time.
const DAY=86400_000,WEEK=7*DAY,KST=9*3600_000;
export const kstDay=(time=Date.now()): string=>new Date(time+9*3600_000).toISOString().slice(0,10);
// MapleStory weekly bosses reset on Thursday 00:00 KST. Returns that Thursday as YYYY-MM-DD.
export function weekStart(time: number): string {
  const kst=new Date(time+9*3600_000),since=(kst.getUTCDay()-4+7)%7;
  return new Date(Date.UTC(kst.getUTCFullYear(),kst.getUTCMonth(),kst.getUTCDate())-since*DAY).toISOString().slice(0,10);
}
export const addDays=(day: string,n: number): string=>new Date(Date.parse(`${day}T00:00:00Z`)+n*DAY).toISOString().slice(0,10);
export const scheduleDate=(at: number): string=>new Date(at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',weekday:'short',hour:'2-digit',minute:'2-digit',hour12:false});
export function parseScheduleTime(input: unknown,now=Date.now()): number {
  const s=String(input??'').trim(),today=new Date(now+KST).toISOString().slice(0,10);
  const m=s.match(/^(?:(\d{4}-\d{2}-\d{2})|(오늘|내일)|([일월화수목금토])(?:요일)?)\s+(\d{1,2}):(\d{2})$/);
  requireRule(m,'시간은 오늘 22:00, 토 21:30 또는 2026-11-21 22:00처럼 입력해 주세요.');
  const hour=Number(m[4]),minute=Number(m[5]);requireRule(hour<24&&minute<60,'시각은 00:00~23:59로 입력해 주세요.');
  let day=m[1]??today;
  if(m[2]==='내일') day=new Date(Date.parse(`${today}T00:00:00Z`)+DAY).toISOString().slice(0,10);
  let at=Date.parse(`${day}T${String(hour).padStart(2,'0')}:${m[5]}:00+09:00`);
  requireRule(Number.isFinite(at)&&new Date(at+KST).toISOString().slice(0,10)===day,'실제 존재하는 날짜를 입력해 주세요.');
  if(m[3]) {at+=('일월화수목금토'.indexOf(m[3])-new Date(now+KST).getUTCDay()+7)%7*DAY;if(at<=now) at+=WEEK;}
  requireRule(at>now,'이미 지난 시간이에요. 앞으로 출발할 시간을 입력해 주세요.');
  requireRule(at<=now+90*DAY,'일정은 앞으로 90일 이내로 등록해 주세요.');
  return at;
}
