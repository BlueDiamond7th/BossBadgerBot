// Shared domain shapes. These are the contract the Rust core will expose over HTTP later,
// so keep them plain JSON (no classes, Maps or Sets) except where noted.

export type Difficulty='이지'|'노말'|'하드'|'카오스'|'익스트림';

/** Who is acting and where: one Discord channel or thread is one boss room. */
export interface Ctx {
  guildId: string;
  threadId: string;
  userId: string;
  isManager?: boolean;
  /** Owners currently allowed in this channel; derived from Discord, never from user input. */
  eligibleOwnerIds?: Set<string>;
}

export interface Character {
  id: string;
  ownerId: string;
  name: string;
  world: string|null;
  job: string|null;
  active: boolean;
  apiLinked?: boolean;
  ocid?: string|null;
  level?: number|null;
}

export interface PartyBoss { bossId: string; difficulty: Difficulty|string }

export interface Party {
  id: string;
  name: string;
  creatorId: string;
  characterIds: string[];
  bosses: PartyBoss[];
  archived: boolean;
  version: number;
}

export interface WorkspaceState {
  version: number;
  characters: Character[];
  parties: Party[];
  boardMessageId: string|null;
}

export interface Boss {
  id: string;
  name: string;
  difficulties: string[];
  maxParty: number;
  partyLimits?: Record<string,number>;
  monthly?: boolean;
}

/** Crystal prices keyed by `${bossId}:${difficulty}`, in meso. */
export type Prices=Record<string,number>;
/** A SQLite row as node:sqlite returns it. */
export type Row=Record<string,any>;
export type Clock=()=>number;
/** node:sqlite with rows typed loosely; modules that store JSON blobs read rows through this. */
export interface Db {
  exec(sql: string): void;
  prepare(sql: string): { get(...params: any[]): any; all(...params: any[]): any[]; run(...params: any[]): {changes: number|bigint; lastInsertRowid: number|bigint} };
}
