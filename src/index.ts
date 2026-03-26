import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  screen,
  Tray,
  type Display,
} from 'electron';
import squirrelStartup from 'electron-squirrel-startup';

import { DEFAULT_STORED_SETTINGS } from './shared/defaults';
import type { RuntimeState, ViolationVerificationInput } from './shared/types';
import { ProtectionController } from './main/controller';
import { AppStore } from './main/store';

declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

if (squirrelStartup) {
  app.quit();
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

const RUNTIME_CHANNEL = 'runtime:changed';
const TEST_MODE_ENABLED =
  process.argv.includes('--test-mode') || process.env.UNCRAMP_TEST_MODE === '1';
const TRAY_ICON_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAiklEQVR42u3ZQQ3AIBBFQSQgoRLw7wQP9UAtNATIkp3Du5Iwx/2lPm1krgAAAAAAAAAAAAAAAAAAAAAAAACYrL/jV6feAQAAAAAAAAAAAAAAAAAAAAAAABAFYFUhb4IAAAAAkBrgFELoZSg9wG6Ea7bBGz5vHAUAAAAAAAAAAAAAAAAAAAAAAMjYB+DztJobGVVKAAAAAElFTkSuQmCC';

const trayIcon = nativeImage
  .createFromDataURL(`data:image/png;base64,${TRAY_ICON_PNG_BASE64}`)
  .resize({ width: 24, height: 24, quality: 'best' });

let tray: Tray | null = null;
let dashboardWindow: BrowserWindow | null = null;
let quitPromptWindow: BrowserWindow | null = null;
let blockerWindows = new Map<number, BrowserWindow>();
let blockerWindowRoles = new Map<number, boolean>();
let controller: ProtectionController | null = null;
let latestRuntime: RuntimeState | null = null;
let isQuitting = false;
let screenLocked = false;

const makeAppUrl = (hash: string): string => `${MAIN_WINDOW_WEBPACK_ENTRY}${hash}`;

const getPrimaryDisplayId = (): number => screen.getPrimaryDisplay().id;

const shouldStartHidden = (): boolean => process.argv.includes('--hidden');

const formatReminderLead = (seconds: number): string => {
  const roundedMinutes = Math.max(1, Math.ceil(seconds / 60));
  return roundedMinutes === 1 ? '1 minute' : `${roundedMinutes} minutes`;
};

const showUpcomingBreakNotification = (breakKind: RuntimeState['nextBreakKind'], startsInSeconds: number): void => {
  if (!Notification.isSupported()) {
    return;
  }

  try {
    const notification = new Notification({
      title: 'Upcoming break',
      body: `${breakKind === 'long' ? 'Long' : 'Short'} break starts in ${formatReminderLead(startsInSeconds)}.`,
    });
    notification.show();
  } catch (error) {
    console.warn('[uncramp] unable to show upcoming break notification', error);
  }
};

const buildMenu = (): Menu => {
  const runtime = latestRuntime;
  const pauseChoices = [15, 30, 60, 120];

  return Menu.buildFromTemplate([
    {
      label: 'Open Dashboard',
      click: () => {
        showDashboard();
      },
    },
    {
      label: runtime?.mode === 'paused' ? 'Extend Pause' : 'Pause',
      enabled: runtime?.mode !== 'break',
      submenu: pauseChoices.map((minutes) => ({
        label: minutes < 60 ? `${minutes} Minutes` : `${minutes / 60} Hour${minutes === 60 ? '' : 's'}`,
        click: () => {
          controller?.pauseProtection(minutes);
        },
      })),
    },
    {
      label: 'Resume',
      enabled: runtime?.mode === 'paused',
      click: () => {
        controller?.resumeProtection();
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      enabled: !runtime?.blockerVisible,
      click: async () => {
        const result = controller?.requestQuit();
        if (result?.ok) {
          isQuitting = true;
          app.quit();
          return;
        }

        if (runtime?.blockerVisible) {
          await dialog.showMessageBox({
            type: 'warning',
            title: 'Quit unavailable during a break',
            message: 'Use the break blocker to unlock early before quitting.',
          });
          return;
        }

        openQuitPrompt();
      },
    },
  ]);
};

const createDashboardWindow = (): BrowserWindow => {
  if (dashboardWindow) {
    return dashboardWindow;
  }

  dashboardWindow = new BrowserWindow({
    width: 1200,
    height: 860,
    minWidth: 1024,
    minHeight: 720,
    show: false,
    backgroundColor: '#0d1726',
    title: 'uncramp',
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  dashboardWindow.setMenuBarVisibility(false);
  void dashboardWindow.loadURL(makeAppUrl('#dashboard'));

  dashboardWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      dashboardWindow?.hide();
    }
  });

  dashboardWindow.on('closed', () => {
    dashboardWindow = null;
  });

  return dashboardWindow;
};

const showDashboard = (): void => {
  const window = createDashboardWindow();
  window.show();
  window.focus();
};

const createQuitPromptWindow = (): BrowserWindow => {
  if (quitPromptWindow) {
    return quitPromptWindow;
  }

  quitPromptWindow = new BrowserWindow({
    width: 420,
    height: 360,
    resizable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    autoHideMenuBar: true,
    title: 'Quit uncramp',
    parent: dashboardWindow ?? undefined,
    modal: Boolean(dashboardWindow),
    backgroundColor: '#0d1726',
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  quitPromptWindow.setMenuBarVisibility(false);
  void quitPromptWindow.loadURL(makeAppUrl('#quit'));

  quitPromptWindow.on('closed', () => {
    quitPromptWindow = null;
  });

  return quitPromptWindow;
};

const openQuitPrompt = (): void => {
  const window = createQuitPromptWindow();
  window.show();
  window.focus();
};

const closeQuitPrompt = (): void => {
  quitPromptWindow?.close();
};

const reinforceBlockerWindow = (
  blockerWindow: BrowserWindow,
  display: Display,
  shouldFocus: boolean,
): void => {
  if (blockerWindow.isDestroyed()) {
    return;
  }

  blockerWindow.setBounds(display.bounds);
  blockerWindow.setAlwaysOnTop(true, 'screen-saver');
  blockerWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  blockerWindow.setFullScreen(true);
  blockerWindow.setKiosk(true);
  if (blockerWindow.isMinimized()) {
    blockerWindow.restore();
  }
  blockerWindow.show();
  blockerWindow.moveTop();
  if (shouldFocus && !blockerWindow.isFocused()) {
    blockerWindow.focus();
  }
};

const createBlockerWindow = (display: Display, isPrimary: boolean): BrowserWindow => {
  const blockerWindow = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    focusable: isPrimary,
    minimizable: false,
    maximizable: false,
    closable: false,
    fullscreen: true,
    kiosk: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#08111d',
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  blockerWindow.setAlwaysOnTop(true, 'screen-saver');
  blockerWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  blockerWindow.setMenuBarVisibility(false);
  blockerWindow.setFullScreen(true);

  void blockerWindow.loadURL(
    makeAppUrl(
      `#overlay?primary=${isPrimary ? '1' : '0'}&display=${encodeURIComponent(
        String(display.id),
      )}`,
    ),
  );

  blockerWindow.on('close', (event) => {
    if (latestRuntime?.blockerVisible) {
      event.preventDefault();
    }
  });

  let refocusTimeout: ReturnType<typeof setTimeout> | null = null;
  const clearRefocusTimeout = (): void => {
    if (refocusTimeout) {
      clearTimeout(refocusTimeout);
      refocusTimeout = null;
    }
  };

  blockerWindow.on('blur', () => {
    if (!isPrimary || !latestRuntime?.blockerVisible) {
      return;
    }

    clearRefocusTimeout();
    refocusTimeout = setTimeout(() => {
      refocusTimeout = null;
      if (!latestRuntime?.blockerVisible || blockerWindow.isDestroyed()) {
        return;
      }

      try {
        blockerWindow.moveTop();
        if (!blockerWindow.isFocused()) {
          blockerWindow.focus();
        }
      } catch (error) {
        console.warn('[uncramp] unable to refocus blocker window', error);
      }
    }, 100);
  });

  blockerWindow.on('hide', () => {
    if (latestRuntime?.blockerVisible) {
      blockerWindow.show();
    }
  });

  blockerWindow.on('minimize', () => {
    if (latestRuntime?.blockerVisible) {
      blockerWindow.restore();
      if (isPrimary && !blockerWindow.isFocused()) {
        blockerWindow.focus();
      }
    }
  });

  blockerWindow.on('leave-full-screen', () => {
    if (latestRuntime?.blockerVisible) {
      blockerWindow.setFullScreen(true);
    }
  });

  blockerWindow.on('closed', () => {
    clearRefocusTimeout();
    blockerWindows.delete(display.id);
    blockerWindowRoles.delete(display.id);
  });

  return blockerWindow;
};

const destroyBlockers = (): void => {
  for (const blockerWindow of blockerWindows.values()) {
    if (!blockerWindow.isDestroyed()) {
      blockerWindow.destroy();
    }
  }
  blockerWindows = new Map<number, BrowserWindow>();
  blockerWindowRoles = new Map<number, boolean>();
};

const syncBlockerWindows = (): void => {
  if (!controller || !latestRuntime?.blockerVisible) {
    destroyBlockers();
    return;
  }

  const settings = controller.getSettings();
  const displays =
    settings.monitorCoverage === 'all'
      ? screen.getAllDisplays()
      : [screen.getPrimaryDisplay()];
  const primaryDisplayId = getPrimaryDisplayId();
  const nextIds = new Set<number>(displays.map((display) => display.id));

  for (const display of displays) {
    const isPrimaryDisplay = display.id === primaryDisplayId;
    let blockerWindow = blockerWindows.get(display.id);
    const roleChanged = blockerWindowRoles.get(display.id) !== isPrimaryDisplay;
    if (!blockerWindow || blockerWindow.isDestroyed() || roleChanged) {
      if (blockerWindow && !blockerWindow.isDestroyed()) {
        blockerWindow.destroy();
      }
      blockerWindows.delete(display.id);
      blockerWindowRoles.delete(display.id);

      blockerWindow = createBlockerWindow(display, isPrimaryDisplay);
      blockerWindows.set(display.id, blockerWindow);
      blockerWindowRoles.set(display.id, isPrimaryDisplay);
    }

    reinforceBlockerWindow(blockerWindow, display, isPrimaryDisplay);
  }

  for (const [displayId, blockerWindow] of blockerWindows.entries()) {
    if (!nextIds.has(displayId)) {
      if (!blockerWindow.isDestroyed()) {
        blockerWindow.destroy();
      }
      blockerWindows.delete(displayId);
      blockerWindowRoles.delete(displayId);
    }
  }
};

const broadcastRuntime = (runtime: RuntimeState): void => {
  latestRuntime = runtime;
  if (runtime.blockerVisible) {
    closeQuitPrompt();
  }
  dashboardWindow?.webContents.send(RUNTIME_CHANNEL, runtime);
  quitPromptWindow?.webContents.send(RUNTIME_CHANNEL, runtime);
  for (const blockerWindow of blockerWindows.values()) {
    if (!blockerWindow.isDestroyed()) {
      blockerWindow.webContents.send(RUNTIME_CHANNEL, runtime);
    }
  }
  tray?.setContextMenu(buildMenu());
  tray?.setToolTip(`uncramp: ${runtime.mode}`);
  syncBlockerWindows();

  if (!runtime.onboardingComplete) {
    showDashboard();
  }
};

const registerIpc = (): void => {
  ipcMain.handle('settings:get', () => controller?.getSettings() ?? null);
  ipcMain.handle('settings:update', (_event, input) => controller?.updateSettings(input));
  ipcMain.handle('onboarding:complete', (_event, input) =>
    controller?.completeOnboarding(input),
  );
  ipcMain.handle('protection:changePin', (_event, currentPin: string, nextPin: string) =>
    controller?.changePin(currentPin, nextPin),
  );
  ipcMain.handle('protection:resetPin', () => controller?.resetPin());
  ipcMain.handle('runtime:getSnapshot', () => controller?.getRuntimeSnapshot() ?? null);
  ipcMain.handle('protection:pause', (_event, minutes: number) =>
    controller?.pauseProtection(minutes),
  );
  ipcMain.handle('protection:resume', () => controller?.resumeProtection());
  ipcMain.handle('protection:postpone', () => controller?.postponeBreak());
  ipcMain.handle('protection:createChallenge', () => controller?.getViolationChallenge());
  ipcMain.handle('protection:verifyPin', (_event, pin: string) =>
    controller?.verifyPin(pin) ?? false,
  );
  ipcMain.handle('protection:emergencyUnlock', (_event, verification: ViolationVerificationInput, reason: string) =>
    controller?.emergencyUnlock(verification, reason),
  );
  ipcMain.handle('protection:quit', (_event, verification?: ViolationVerificationInput) => {
    const result = controller?.requestQuit(verification);
    if (result?.ok) {
      closeQuitPrompt();
      isQuitting = true;
      setTimeout(() => {
        app.quit();
      }, 0);
    }
    return result;
  });
  ipcMain.handle('test:forceBreak', (_event, kind: 'short' | 'long') =>
    controller?.forceBreak(kind),
  );
  ipcMain.handle('test:endBreakNow', () => controller?.endBreakNow());
  ipcMain.handle('test:resetPostponeBudget', () => controller?.resetPostponeBudget());
  ipcMain.handle('history:listToday', () => controller?.getHistoryToday() ?? []);
  ipcMain.handle('system:getCapabilities', () => controller?.getCapabilities() ?? null);
};

const createTray = (): void => {
  if (process.platform === 'linux') {
    console.info('[uncramp] creating Linux tray icon', {
      empty: trayIcon.isEmpty(),
      size: trayIcon.getSize(),
      sessionType: process.env.XDG_SESSION_TYPE ?? null,
      desktopSession: process.env.DESKTOP_SESSION ?? null,
      xdgCurrentDesktop: process.env.XDG_CURRENT_DESKTOP ?? null,
    });
  }

  tray = new Tray(trayIcon);
  tray.setImage(trayIcon);
  tray.setContextMenu(buildMenu());
  tray.setToolTip('uncramp');
  if (process.platform === 'linux') {
    console.info('[uncramp] tray object created');
  }
  tray.on('click', () => {
    showDashboard();
  });
};

app.on('before-quit', () => {
  isQuitting = true;
  closeQuitPrompt();
});

app.on('window-all-closed', () => {
  if (isQuitting) {
    destroyBlockers();
  }
});

app.on('activate', () => {
  showDashboard();
});

app.on('second-instance', () => {
  showDashboard();
});

const bootstrap = async (): Promise<void> => {
  const store = new AppStore();
  const settings = store.loadSettings();

  controller = new ProtectionController(store, settings, {
    getUserActive: () => {
      const threshold = controller?.getSettings().idleThresholdSeconds ?? DEFAULT_STORED_SETTINGS.idleThresholdSeconds;
      return !screenLocked && powerMonitor.getSystemIdleTime() < threshold;
    },
    onUpcomingBreakReminder: ({ breakKind, startsInSeconds }) => {
      showUpcomingBreakNotification(breakKind, startsInSeconds);
    },
    onRuntimeState: (runtime) => {
      broadcastRuntime(runtime);
    },
    testModeEnabled: TEST_MODE_ENABLED,
  });

  powerMonitor.on('lock-screen', () => {
    screenLocked = true;
    controller?.syncPresence(false);
  });
  powerMonitor.on('unlock-screen', () => {
    screenLocked = false;
    controller?.syncPresence(false);
  });
  powerMonitor.on('suspend', () => {
    controller?.syncPresence(false);
  });
  powerMonitor.on('resume', () => {
    controller?.syncPresence(false);
    syncBlockerWindows();
  });

  createDashboardWindow();
  createTray();
  registerIpc();
  controller.start();

  screen.on('display-added', syncBlockerWindows);
  screen.on('display-removed', syncBlockerWindows);
  screen.on('display-metrics-changed', syncBlockerWindows);

  if (!shouldStartHidden() || !controller.getRuntimeSnapshot().onboardingComplete) {
    showDashboard();
  }
};

if (hasSingleInstanceLock) {
  void app.whenReady().then(bootstrap);
}
