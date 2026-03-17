import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';

const quoteArg = (value: string): string => `"${value.replaceAll('"', '\\"')}"`;

const linuxDesktopFilePath = (): string =>
  path.join(os.homedir(), '.config', 'autostart', 'uncramp.desktop');

const linuxExecLine = (): string => {
  const args = app.isPackaged
    ? [process.execPath, '--hidden']
    : [process.execPath, app.getAppPath(), '--hidden'];

  return args.map(quoteArg).join(' ');
};

export const applyAutostart = (enabled: boolean): string | null => {
  try {
    if (process.platform === 'linux') {
      const desktopPath = linuxDesktopFilePath();
      mkdirSync(path.dirname(desktopPath), { recursive: true });

      if (!enabled) {
        rmSync(desktopPath, { force: true });
        return null;
      }

      writeFileSync(
        desktopPath,
        [
          '[Desktop Entry]',
          'Type=Application',
          'Version=1.0',
          'Name=uncramp',
          'Comment=Break enforcement app',
          `Exec=${linuxExecLine()}`,
          'X-GNOME-Autostart-enabled=true',
          'Terminal=false',
        ].join('\n'),
        'utf8',
      );

      return null;
    }

    if (process.platform === 'win32') {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        args: ['--hidden'],
      });
      return null;
    }

    return 'Autostart is not implemented for this platform yet.';
  } catch (error) {
    return error instanceof Error ? error.message : 'Autostart update failed.';
  }
};
