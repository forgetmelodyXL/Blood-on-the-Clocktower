import type {
  EngineError,
  GameEvent,
  GameSettings,
  GameTruth,
  Phase,
  SetupDelta,
  SetupRatio,
  Team,
  Viewer,
} from '@botc/contracts';

/** 剧本规则的注入形态：引擎不读文件、不联网，内容由 packages/content 适配后传入。 */
export interface ScriptRoleRule {
  id: string;
  /** 角色卡展示所需字段（投影白名单里只给 ST 或本人）。 */
  nameZh: string;
  abilityText: string;
  team: Team;
  firstNight: number;
  otherNight: number;
  prompt: string | null;
  reminderTokens: string[];
  /** 配板位移；未提供按 0 处理（自定义剧本可省略）。 */
  setup?: SetupDelta;
}

export interface ScriptRules {
  id: string;
  name: string;
  /** 导入剧本 = true；投影的 `script.isCustom` 直接用它。 */
  isCustom: boolean;
  roles: ScriptRoleRule[];
  /** 空数组 = 剧本没有配比表，投影按官方 5~15 人公式派生并标 `derived`（D26）。 */
  setupRatios: SetupRatio[];
}

export interface ActorContext {
  /** 服务端时间戳，注入以保证引擎可回放、可测试。 */
  now: number;
  userId: string;
  nickname: string;
  /** 身份只由服务端会话判定；`viewer.kind === 'st'` 还要求 userId 等于对局 stUserId。 */
  viewer: Viewer;
  /** 注入的 id 生成器与随机源，保持 apply 在测试中完全确定。 */
  ids: () => string;
  random: () => number;
  script: ScriptRules;
}

export interface CreateGameInput {
  id: string;
  roomCode: string;
  scriptId: string;
  seatCount?: number;
  settings?: Partial<GameSettings>;
  /** 测试局标记（§2.16）：正式局恒 false。 */
  isTest?: boolean;
}

export interface EngineSuccess {
  ok: true;
  state: GameTruth;
  events: GameEvent[];
}

export interface EngineFailure {
  ok: false;
  error: EngineError;
}

export type EngineResult = EngineSuccess | EngineFailure;

export type PhaseSetter = (phase: Phase, day?: number) => void;

export interface CreateGameInput {
  id: string;
  roomCode: string;
  scriptId: string;
  settings?: Partial<GameSettings>;
  seatCount?: number;
}
