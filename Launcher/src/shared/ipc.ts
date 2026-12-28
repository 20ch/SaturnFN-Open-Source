import type { SaturnApi } from './types';

/** Every window.saturn method that is a plain request to the main process (onEvent is a subscription). */
export const SATURN_METHODS = ['getState', 'updateSettings', 'installRosetta', 'diskSpace', 'pickBuildFolder', 'pickInstallDir',
  'validateBuild', 'useBuildFolder', 'startDownload', 'installLite', 'unmountLite', 'pauseDownload', 'prepare', 'launch', 'gameStatus', 'accountSummary', 'getLeaderboard', 'getShop', 'purchaseShopOffer',
  'setDisplayName', 'login', 'register', 'logout', 'checkConnection', 'news', 'friends', 'addFriend', 'acceptFriend', 'removeFriend', 'checkEngineUpdate', 'updateEngine',
  'checkLauncherUpdate', 'downloadLauncherUpdate', 'installLauncherUpdate'] as const satisfies ReadonlyArray<Exclude<keyof SaturnApi, 'onEvent' | 'initialLanguage'>>;
export const EVENT_CHANNEL = 'saturn:event';
