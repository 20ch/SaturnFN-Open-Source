/** Native controls kept compatible with the interface promoted from the beta. */
export type AfterLaunch = 'keep' | 'minimize' | 'close';

export interface BetaApi {
  readonly native: true;
  minimize(): Promise<void>;
  close(): Promise<void>;
  /** Close hides the window while Fortnite runs; the matchmaking agent stays alive. */
  setAfterLaunch(value: AfterLaunch): Promise<void>;
}

export const BETA_METHODS = ['minimize', 'close', 'setAfterLaunch'] as const;
