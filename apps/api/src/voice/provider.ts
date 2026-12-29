import type { VoiceRoom } from '@botc/contracts';

/**
 * 语音扩展点（§2.10）。本期只注入 NullVoiceProvider，业务代码只依赖接口；
 * R2 新增 LiveKitProvider 并在容器里切换实现，不改状态机与投影。
 */
export interface VoiceProvider {
  ensureRoom(room: VoiceRoom): Promise<void>;
  issueToken(params: { userId: string; room: VoiceRoom; canPublish: boolean }): Promise<string>;
  move(userId: string, to: VoiceRoom): Promise<void>;
  setPublish(userId: string, allowed: boolean): Promise<void>;
}
