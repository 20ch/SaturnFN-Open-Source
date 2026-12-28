import { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EVENT_CHANNEL } from '@shared/ipc';
import type { Language, LauncherUpdateState, SaturnEvent } from '@shared/types';
import { createController } from '../../../Launcher/src/main/controller';
import { startDiscordPresence } from '../../../Launcher/src/main/discord-presence';
import { registerIpc } from '../../../Launcher/src/main/ipc';
import { createLauncherUpdater } from '../../../Launcher/src/main/launcher-update';
import { normalizeServerUrl } from '../../../Launcher/src/main/online';
import { resolvePaths } from '../../../Launcher/src/main/paths';
import { loadSettings } from '../../../Launcher/src/main/settings';
import { allowNavigation } from '../../../Launcher/src/main/window-guard';
import { systemLanguage } from '@shared/i18n';
import type { AfterLaunch } from '../shared/beta';
import { betaStorage, createBetaLifecycle, parseAfterLaunch } from './beta-policy';
import config from '../../saturnfn.config.json';

// A beta installation never reads/writes the production session, preferences or engine.
app.setName('SaturnFN Beta');
const storage = betaStorage(app.getPath('appData'), homedir());
app.setPath('userData', storage.userData);
protocol.registerSchemesAsPrivileged([{ scheme: 'saturn-engine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let mainWindow: BrowserWindow | null = null;
let afterLaunch: AfterLaunch = 'keep';
let explicitQuit = false;
let allowedWindowClose = false;
let requestWindowClose: () => Promise<void> = async () => {};
const nativeSettingsFile = join(app.getPath('userData'), 'beta-window.json');

try {
  afterLaunch = parseAfterLaunch(JSON.parse(readFileSync(nativeSettingsFile, 'utf8')).afterLaunch);
} catch { /* first launch or unreadable preferences */ }

function restoreWindow() {
  if (!mainWindow) return;
  mainWindow.show();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

function applicationIconPath() {
  return app.isPackaged ? join(__dirname, '../renderer/assets/saturn-logo.png')
    : join(app.getAppPath(), 'src/renderer/public/assets/saturn-logo.png');
}

function createWindow(language: Language): BrowserWindow {
  const icon = applicationIconPath();
  const window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 680,
    title: 'SaturnFN Beta', frame: false, roundedCorners: true,
    backgroundColor: '#070d18', show: false,
    icon: existsSync(icon) ? icon : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      additionalArguments: [`--saturn-language=${language}`],
    },
  });
  window.once('ready-to-show', () => window.show());
  window.webContents.on('will-navigate', (event, url) => {
    if (!allowNavigation(url, window.webContents.getURL())) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.on('close', event => {
    if (explicitQuit || allowedWindowClose) return;
    event.preventDefault();
    void requestWindowClose().catch(error => dialog.showErrorBox('SaturnFN Beta', (error as Error).message));
  });
  window.on('closed', () => { if (mainWindow === window) mainWindow = null; });
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void window.loadFile(join(__dirname, '../renderer/index.html'));
  return window;
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', restoreWindow);
app.on('activate', restoreWindow);
app.on('before-quit', () => { explicitQuit = true; });

app.whenReady().then(() => {
  const icon = applicationIconPath();
  if (!app.isPackaged && existsSync(icon)) app.dock?.setIcon(icon);
  const paths = resolvePaths({ userData: app.getPath('userData'), appPath: app.getAppPath(), resourcesPath: process.resourcesPath,
    engineMode: !app.isPackaged ? process.env.SATURN_ENGINE : undefined });
  paths.defaultInstallDir = storage.defaultInstallDir;
  // Development can use the existing release engine ZIP without changing it.
  const developmentBundle = join(app.getAppPath(), '../Launcher/resources/engine.zip');
  if (!app.isPackaged && existsSync(developmentBundle)) paths.bundledEngineZip = developmentBundle;

  let serverUrl: string | null;
  try {
    serverUrl = normalizeServerUrl(!app.isPackaged && process.env.SATURN_SERVER_URL !== undefined ? process.env.SATURN_SERVER_URL : config.serverUrl);
  } catch (error) {
    dialog.showErrorBox('SaturnFN Beta', (error as Error).message);
    app.quit(); return;
  }

  protocol.handle('saturn-engine', request => {
    let name: string;
    const url = new URL(request.url);
    try { name = decodeURIComponent(url.pathname.slice(1)); } catch { return new Response(null, { status: 404 }); }
    if (url.host !== 'images' || !/^[A-Za-z0-9_-]{1,100}\.png$/.test(name)) return new Response(null, { status: 404 });
    return net.fetch(serverUrl ? `${serverUrl}/images/${name}` : pathToFileURL(join(paths.engineRoot, 'Tools/Lobby/Season13/images', name)).toString());
  });

  const emit = (event: SaturnEvent) => {
    if (event.type === 'game') lifecycle.observe(event.status);
    mainWindow?.webContents.send(EVENT_CHANNEL, event);
  };
  // Read the real production manifest, but never download/install its app over beta.
  // `packaged: false` deliberately makes the reused updater check-only, even in a DMG.
  const updater = createLauncherUpdater({ currentVersion: app.getVersion(), manifestUrl: config.manifestUrl,
    userData: app.getPath('userData'), execPath: process.execPath, packaged: false, bundleId: 'fn.saturn.launcher.beta',
    onChange: () => { void controller.getState().then(state => emit({ type: 'state', state })).catch(() => {}); },
    canInstall: () => false, quit: () => {} });
  const updateNotSupported = async (): Promise<never> => {
    throw new Error('Les mises à jour du launcher de production ne peuvent pas remplacer SaturnFN Beta. Installe une nouvelle beta séparément.');
  };
  const controller = createController({ paths, manifestUrl: config.manifestUrl, serverUrl,
    secrets: safeStorage, execPath: process.execPath, locale: app.getLocale(),
    launcherUpdate: (): LauncherUpdateState => updater.getState(), emit });
  const lifecycle = createBetaLifecycle({
    window: () => mainWindow,
    afterLaunch: () => afterLaunch,
    gameStatus: () => controller.gameStatus(),
    closeIdle: () => { allowedWindowClose = true; mainWindow?.close(); },
  });
  requestWindowClose = () => lifecycle.close();
  registerIpc(controller, () => mainWindow, {
    checkLauncherUpdate: () => updater.checkLauncherUpdate(),
    downloadLauncherUpdate: updateNotSupported,
    installLauncherUpdate: updateNotSupported,
  });

  const verifySender = (event: Electron.IpcMainInvokeEvent) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
      throw new Error('Fenêtre SaturnFN Beta inconnue.');
  };
  ipcMain.handle('beta:minimize', event => { verifySender(event); mainWindow?.minimize(); });
  ipcMain.handle('beta:close', event => { verifySender(event); return requestWindowClose(); });
  ipcMain.handle('beta:setAfterLaunch', (event, value: unknown) => {
    verifySender(event);
    afterLaunch = parseAfterLaunch(value);
    mkdirSync(paths.userData, { recursive: true });
    writeFileSync(nativeSettingsFile + '.tmp', JSON.stringify({ afterLaunch }), { mode: 0o600 });
    renameSync(nativeSettingsFile + '.tmp', nativeSettingsFile);
  });

  const discordPresence = startDiscordPresence();
  app.once('will-quit', () => discordPresence.stop());
  mainWindow = createWindow(loadSettings(paths.settingsFile).language ?? systemLanguage(app.getLocale()));
  const stopStatus = controller.startPolling();
  app.once('will-quit', stopStatus);
  void controller.init().catch(error => dialog.showErrorBox('SaturnFN Beta', (error as Error).message));
});
app.on('window-all-closed', () => app.quit());
