'use strict';
/**
 * main.js — Electron MAIN PROCESS (Node.js side).
 * ----------------------------------------------------------------------------
 * The main process is the "backend" of the desktop app. It is the ONLY place
 * with full OS access: it can open TCP sockets, spawn FFmpeg, and read the disk.
 * The React UI runs in a separate, sandboxed RENDERER process and talks to main
 * only through the safe channels we expose in preload.js.
 *
 *   ┌─────────────────────┐  IPC (contextBridge)  ┌──────────────────────────┐
 *   │  MAIN (this file)   │◀────────────────────▶│  RENDERER (React in HTML) │
 *   │  net sockets, FFmpeg│                       │  no direct OS access      │
 *   └─────────────────────┘                       └──────────────────────────┘
 * ----------------------------------------------------------------------------
 */
const { app, BrowserWindow, ipcMain, nativeTheme, Menu, shell } = require('electron');
const path = require('path');
const bcrypt = require('bcryptjs');
const { registerCameraHandlers } = require('./ipc/cameraHandlers');
const NetronReader = require('./socket/NetronReader');
const db = require('./database/db');

// Fixed DD-MM-YYYY HH:mm:ss (24h). toLocaleString() follows each PC's Windows region
// and was misread with day/month swapped.
function nowDdMmYyyy() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const dbAdapter = require('./database/dbAdapter');

// Which of the three connections the user has switched on in Settings > Communication.
// Nothing saved yet means all three are on, as they always were.
const connEnabled = (settings, key) => String((settings || {})[key]) !== 'false';
const networkServer = require('./services/networkServer');
const updaterService = require('./services/updaterService');

/**
 * Software-owner password, used ONLY to unlock the Cloud Sync / Company ID
 * configuration. This is deliberately NOT the customer's admin password: a site
 * admin can clear tables, but must not be able to re-point the machine at a
 * different tenant.
 *
 * Only the bcrypt hash is stored, and it is verified here in the main process —
 * so the secret never reaches the renderer bundle, which is the easiest file to
 * read inside a packaged build. Rotate by generating a new hash with:
 *   node -e "console.log(require('bcryptjs').hashSync('YOUR-PASSWORD', 12))"
 */
const OWNER_PASSWORD_HASH = '$2b$12$2ryHmWLp/ji8pHf3R5nE4OqtSM2uAj43GpldTmrObyASjju1Yszu6';
const { startSyncService, stopSyncService, runSyncCycle } = require('./services/syncService');
const autoCleanupService = require('./services/autoCleanupService');
const printerService = require('./services/printerService');
const { startAiService, stopAiService } = require('./services/aiService');
const { startHealthMonitorService, stopHealthMonitorService, reportApplicationError } = require('./services/healthMonitorService');

process.on('uncaughtException', (err) => {
  console.error('[Main] Uncaught Exception:', err);
  reportApplicationError(`Uncaught Exception: ${err ? err.message : String(err)}`);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Main] Unhandled Rejection:', reason);
  reportApplicationError(`Unhandled Rejection: ${reason ? (reason.message || String(reason)) : 'Unknown'}`);
});

const isDev = !app.isPackaged;

// Electron derives the user-data folder from productName, so renaming the
// product from "Noris Weighbridge" to "Crusher Weighbridge" points the app at a
// brand new, empty folder — every weighment record, the Company ID lock and the
// scale/printer settings would appear to have vanished on an upgraded machine.
// This copies the old folder across once, on first run under the new name.
//
// The legacy folder is left in place: if this build is ever rolled back, the
// site still has its data. Caches are skipped — they are large and rebuild
// themselves. Must run before db.init(), which resolves the database path.
const LEGACY_USER_DATA_DIRS = ['Noris Weighbridge'];

function migrateLegacyUserData() {
  const fs = require('fs');
  const currentDir = app.getPath('userData');

  // Already has a database here — nothing to carry over.
  if (fs.existsSync(path.join(currentDir, 'weighbridge.db'))) return;

  const parent = path.dirname(currentDir);
  const legacyDir = LEGACY_USER_DATA_DIRS
    .map((name) => path.join(parent, name))
    .find((dir) => dir !== currentDir && fs.existsSync(path.join(dir, 'weighbridge.db')));

  if (!legacyDir) return;

  const skip = new Set([
    'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache',
    'DawnWebGPUCache', 'blob_storage', 'Crashpad', 'logs', 'Dictionaries'
  ]);

  console.log(`[Main] Migrating user data from "${legacyDir}" to "${currentDir}"...`);
  try {
    fs.mkdirSync(currentDir, { recursive: true });
    for (const entry of fs.readdirSync(legacyDir)) {
      if (skip.has(entry)) continue;
      fs.cpSync(path.join(legacyDir, entry), path.join(currentDir, entry), { recursive: true });
    }
    console.log('[Main] User data migration complete. The old folder was left untouched.');
  } catch (e) {
    console.error('[Main] User data migration failed:', e);
  }
}

/** Where to find the ffmpeg binary. In production, bundle it under resources/. */
function getFfmpegPath() {
  if (isDev) {
    const fs = require('fs');
    const localFfmpeg = path.join(__dirname, '..', 'ffmpeg.exe');
    if (fs.existsSync(localFfmpeg)) {
      return localFfmpeg;
    }
    return process.env.FFMPEG_PATH || 'ffmpeg'; // must be on PATH in dev
  }
  return path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe');
}

// The window/taskbar icon. In dev it sits in the repo; in a packaged build it
// is copied to resources/assets by the extraResources rule in package.json.
// electron-builder stamps the same file onto the exe and the installer via
// build.win.icon, so all three stay in sync.
function getAppIconPath() {
  return isDev
    ? path.join(__dirname, '..', 'assets', 'icon.ico')
    : path.join(process.resourcesPath, 'assets', 'icon.ico');
}

function registerDatabaseHandlers() {
  ipcMain.handle('db:login', async (event, { username, password }) => {
    return dbAdapter.call('loginUser', username, password);
  });
  ipcMain.handle('db:getCameras', async () => {
    return dbAdapter.call('getAllCameras');
  });
  ipcMain.handle('db:addCamera', async (event, cam) => {
    return dbAdapter.call('addCamera', cam);
  });
  ipcMain.handle('db:updateCamera', async (event, cam) => {
    return dbAdapter.call('updateCamera', cam);
  });
  ipcMain.handle('db:deleteCamera', async (event, id) => {
    return dbAdapter.call('deleteCamera', id);
  });
  ipcMain.handle('db:getTransactions', async () => {
    return dbAdapter.call('getAllTransactions');
  });
  ipcMain.handle('db:addTransaction', async (event, { tx, base64Image }) => {
    const result = await dbAdapter.call('addTransaction', tx, base64Image);
    const cfg = dbAdapter.getNetworkConfig();
    if (cfg.mode === 'HOST') runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:getBoulders', async () => {
    return dbAdapter.call('getAllBoulders');
  });
  ipcMain.handle('db:addBoulder', async (event, { tx, base64Image }) => {
    const result = await dbAdapter.call('addBoulderTransaction', tx, base64Image);
    const cfg = dbAdapter.getNetworkConfig();
    if (cfg.mode === 'HOST') runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:getSalesUnits', async () => {
    return dbAdapter.call('getAllSalesWeighmentUnits');
  });
  ipcMain.handle('db:addSalesUnits', async (event, { tx, base64Image }) => {
    const result = await dbAdapter.call('addSalesWeighmentUnits', tx, base64Image);
    const cfg = dbAdapter.getNetworkConfig();
    if (cfg.mode === 'HOST') runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:getYardWeighments', async () => {
    return dbAdapter.call('getAllYardWeighments');
  });
  ipcMain.handle('db:addYardWeighment', async (event, { tx, base64Image }) => {
    const result = await dbAdapter.call('addYardWeighment', tx, base64Image);
    const cfg = dbAdapter.getNetworkConfig();
    if (cfg.mode === 'HOST') runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:getLoadingSlips', async () => {
    return dbAdapter.call('getAllLoadingSlips');
  });
  ipcMain.handle('db:addLoadingSlip', async (event, { tx, base64Image }) => {
    const result = await dbAdapter.call('addLoadingSlip', tx, base64Image);
    const cfg = dbAdapter.getNetworkConfig();
    if (cfg.mode === 'HOST') runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:fulfillLoadingSlip', async (event, { identifier, finalWeight }) => {
    const result = await dbAdapter.call('fulfillLoadingSlip', identifier, finalWeight);
    const cfg = dbAdapter.getNetworkConfig();
    if (cfg.mode === 'HOST') runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:deleteLoadingSlip', async (event, identifier) => {
    const result = await dbAdapter.call('deleteLoadingSlip', identifier);
    const cfg = dbAdapter.getNetworkConfig();
    if (cfg.mode === 'HOST') runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:getFirstWeighments', async () => {
    return dbAdapter.call('getAllFirstWeighments');
  });
  ipcMain.handle('db:addFirstWeighment', async (event, { tx, base64Image }) => {
    const result = await dbAdapter.call('addFirstWeighment', tx, base64Image);
    const cfg = dbAdapter.getNetworkConfig();
    if (cfg.mode === 'HOST') runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:getSecondWeighments', async () => {
    return dbAdapter.call('getAllSecondWeighments');
  });
  ipcMain.handle('db:addSecondWeighment', async (event, { tx, base64Image }) => {
    const result = await dbAdapter.call('addSecondWeighment', tx, base64Image);
    const cfg = dbAdapter.getNetworkConfig();
    if (cfg.mode === 'HOST') runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:getSettings', async () => {
    return dbAdapter.call('getSettings');
  });
  ipcMain.handle('auth:verifyOwner', async (event, password) => {
    try {
      return bcrypt.compareSync(String(password || ''), OWNER_PASSWORD_HASH);
    } catch (e) {
      console.error('[Main] Owner password verification failed:', e.message);
      return false;
    }
  });
  ipcMain.handle('db:saveSetting', async (event, { key, value }) => {
    const result = await dbAdapter.call('saveSetting', key, value);
    if (key === 'comPort' || key === 'baudRate' || key === 'scaleType' || key === 'scaleIp' || key === 'protocol') {
      console.log(`[Main] Scale setting '${key}' changed to '${value}'. Restarting reader...`);
      if (global.restartSerialReader) {
        global.restartSerialReader();
      }
    }
    if (key === 'rfid_com_port' || key === 'rfid_baud_rate' || key === 'rfidComPort' || key === 'rfidBaudRate') {
      console.log(`[Main] RFID setting '${key}' changed to '${value}'. Restarting RFID reader...`);
      if (global.restartRfidReader) {
        global.restartRfidReader();
      }
    }
    if (key === 'signalComPort' || key === 'signalBaudRate') {
      console.log(`[Main] Relay setting '${key}' changed to '${value}'. Restarting relay port...`);
      if (global.restartSignalPort) global.restartSignalPort();
    }
    if (key === 'unmannedComPort' || key === 'unmannedBaudRate' || key === 'unmannedScaleType' || key === 'unmannedScaleIp' || key === 'unmannedProtocol') {
      console.log(`[Main] Unmanned setting '${key}' changed to '${value}'. Restarting Unmanned reader...`);
      if (global.restartUnmannedReader) {
        global.restartUnmannedReader();
      }
      if (global.restartRfidReader) {
        global.restartRfidReader();
      }
    }
    if (key === 'conn_serial_enabled' || key === 'conn_unmanned_enabled' || key === 'conn_rfid_enabled') {
      console.log(`[Main] Connection switch '${key}' changed to '${value}'.`);
      // Serial and Unmanned/RFID can share a COM port, so re-check the ones that depend on it.
      if (key === 'conn_serial_enabled' && global.restartSerialReader) global.restartSerialReader();
      if ((key === 'conn_serial_enabled' || key === 'conn_unmanned_enabled') && global.restartUnmannedReader) global.restartUnmannedReader();
      if (global.restartRfidReader) global.restartRfidReader();
    }
    return result;
  });
  ipcMain.handle('db:getDebitors', async () => {
    return dbAdapter.call('getDebitors');
  });
  ipcMain.handle('db:getMaterials', async () => {
    return dbAdapter.call('getMaterials');
  });
  ipcMain.handle('db:getDestinations', async () => {
    return dbAdapter.call('getDestinations');
  });
  ipcMain.handle('db:getTransporters', async () => {
    return dbAdapter.call('getTransporters');
  });
  ipcMain.handle('db:getContractors', async () => {
    return dbAdapter.call('getContractors');
  });
  ipcMain.handle('db:getContractorMaterials', async () => {
    return dbAdapter.call('getContractorMaterials');
  });
  ipcMain.handle('db:getSources', async () => {
    return dbAdapter.call('getSources');
  });
  ipcMain.handle('db:getDrivers', async () => {
    return dbAdapter.call('getDrivers');
  });
  ipcMain.handle('db:getVehicleTares', async () => {
    return dbAdapter.call('getVehicleTares');
  });
  ipcMain.handle('db:getRfidCards', async () => {
    return dbAdapter.call('getRfidCards');
  });
  ipcMain.handle('db:saveRfidCard', async (event, payload) => {
    return dbAdapter.call('saveRfidCard', payload);
  });
  ipcMain.handle('db:deleteRfidCard', async (event, id) => {
    return dbAdapter.call('deleteRfidCard', id);
  });
  ipcMain.handle('db:getTransporterVehicles', async () => {
    return dbAdapter.call('getTransporterVehicles');
  });
  ipcMain.handle('db:saveTransporterVehicle', async (event, payload) => {
    return dbAdapter.call('saveTransporterVehicle', payload);
  });
  ipcMain.handle('db:deleteTransporterVehicle', async (event, id) => {
    return dbAdapter.call('deleteTransporterVehicle', id);
  });
  ipcMain.handle('db:getRfidCardByNumber', async (event, cardNumber) => {
    return dbAdapter.call('getRfidCardByNumber', cardNumber);
  });
  ipcMain.handle('db:getVehicleTareByNumber', async (event, vehicleNo) => {
    return dbAdapter.call('getVehicleTareByNumber', vehicleNo);
  });
  ipcMain.handle('card:clearCooldownCache', async () => {
    if (global.clearCardCooldownCache) {
      global.clearCardCooldownCache();
    }
    return { success: true };
  });
  ipcMain.handle('db:saveVehicleTare', async (event, data) => {
    return dbAdapter.call('saveVehicleTare', data);
  });
  ipcMain.handle('db:deleteVehicleTare', async (event, id) => {
    return dbAdapter.call('deleteVehicleTare', id);
  });
  ipcMain.handle('db:deleteVehicleTareByNumber', async (event, vehicleNo) => {
    return dbAdapter.call('deleteVehicleTareByNumber', vehicleNo);
  });

  // ---- LAN Network Settings Handlers ----
  ipcMain.handle('network:getConfig', async () => {
    const config = dbAdapter.getNetworkConfig();
    const localIps = networkServer.getLocalIpAddresses();
    const serverRunning = networkServer.isServerRunning();
    return { ...config, localIps, serverRunning };
  });

  ipcMain.handle('network:saveConfig', async (event, newConfig) => {
    const saved = dbAdapter.saveNetworkConfig(newConfig);
    if (saved.mode === 'HOST') {
      try {
        await networkServer.startServer(saved.hostPort);
      } catch (e) {
        console.error('[Main] Failed to start LAN API server:', e);
      }
    } else {
      await networkServer.stopServer();
    }
    return saved;
  });

  ipcMain.handle('network:testConnection', async (event, { hostIp, hostPort }) => {
    return dbAdapter.testHostConnection(hostIp, hostPort);
  });

  ipcMain.handle('db:peekNextDcNumber', async (event, payload = {}) => {
    const { type, prefix, module: mod } = payload;
    return dbAdapter.call('peekNextDcNumber', type, prefix, mod);
  });

  ipcMain.handle('db:getNextDcSequence', async (event, payload = {}) => {
    const { type, prefix, module: mod } = payload;
    return dbAdapter.call('peekNextDcNumber', type, prefix, mod);
  });

  ipcMain.handle('db:getAndAssignDc', async (event, payload = {}) => {
    const { type, prefix, module: mod } = payload;
    return dbAdapter.call('getAndAssignDc', type, prefix, mod);
  });

  ipcMain.handle('db:setDcSequence', async (event, payload = {}) => {
    const { type, prefix, module: mod, startingNumber } = payload;
    return dbAdapter.call('setDcSequence', type, prefix, mod, startingNumber);
  });

  ipcMain.handle('db:syncMasterData', async () => {
    const { syncMasterData } = require('./services/syncService');
    return syncMasterData();
  });
  ipcMain.handle('db:pullSyncedMasterData', async () => {
    const { pullSyncedMasterData } = require('./services/syncService');
    return pullSyncedMasterData();
  });
  ipcMain.handle('db:resetSyncStatus', async () => {
    const result = db.resetSyncStatus();
    runSyncCycle().catch(() => {});
    return result;
  });
  ipcMain.handle('db:get-sync-queue-summary', async () => {
    return db.getSyncQueueSummary ? db.getSyncQueueSummary() : { pending: 0, completed: 0, failed: 0, rejected: 0, total: 0 };
  });
  ipcMain.handle('db:get-failed-sync-queue', async (event, limit) => {
    return db.getFailedSyncQueue ? db.getFailedSyncQueue(limit) : [];
  });
  ipcMain.handle('db:retry-sync-queue-item', async (event, id) => {
    const result = db.retrySyncQueueItem ? db.retrySyncQueueItem(id) : { success: false, error: 'Unavailable' };
    if (result && result.success) {
      runSyncCycle().catch(() => {});
    }
    return result;
  });
  ipcMain.handle('db:retry-all-failed-sync-queue', async () => {
    const result = db.retryAllFailedSyncQueue ? db.retryAllFailedSyncQueue() : { success: false, error: 'Unavailable' };
    if (result && result.success) {
      runSyncCycle().catch(() => {});
    }
    return result;
  });
  // clearTable/clearPreTare block this process for seconds (DELETE + VACUUM +
  // full file write). The browser process also presents the renderer's frames,
  // so starting the work the instant the IPC lands can swallow the "Clearing,
  // please wait..." frame the renderer just produced and leave the window
  // looking frozen. One tick of breathing room lets that frame go out first.
  const yieldToCompositor = () => new Promise(resolve => setTimeout(resolve, 32));

  ipcMain.handle('db:clearTable', async (event, tableName) => {
    await yieldToCompositor();
    return db.clearTable(tableName);
  });
  ipcMain.handle('db:clearPreTare', async (event, { bouldersDelete, salesDelete }) => {
    await yieldToCompositor();
    return db.clearPreTare(bouldersDelete, salesDelete);
  });
  ipcMain.handle('db:purge-old-records', async (event, payload) => {
    await yieldToCompositor();
    return db.purgeOldRecords(payload || {});
  });
  ipcMain.handle('db:get-cleanup-config', async () => {
    return db.getCleanupConfig();
  });
  ipcMain.handle('db:set-cleanup-config', async (event, payload) => {
    return db.setCleanupConfig(payload || {});
  });
  ipcMain.handle('db:get-cleanup-status', async () => {
    return db.getCleanupStatus();
  });
  ipcMain.handle('db:get-backup-status', async () => {
    return db.getBackupStatus();
  });
  ipcMain.handle('db:create-backup', async (event, reason) => {
    return db.createManualBackup(reason);
  });
  ipcMain.handle('db:verify-integrity', async () => {
    return db.verifyDatabaseIntegrity();
  });
  ipcMain.handle('db:open-backup-folder', async () => {
    try {
      const status = db.getBackupStatus ? db.getBackupStatus() : null;
      let targetDir = status?.mirrorDirectory;
      if (!targetDir || !fs.existsSync(targetDir)) {
        targetDir = status?.backupDirectory || path.join(app.getPath('userData'), 'weighbridge_backups');
      }
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      await shell.openPath(targetDir);
      return { success: true, path: targetDir };
    } catch (e) {
      console.error('[Main] Failed to open backup folder:', e);
      return { success: false, error: e.message };
    }
  });
  ipcMain.handle('serial:list-ports', async () => {
    try {
      const { SerialPort } = require('serialport');
      const ports = await SerialPort.list();
      return ports.map(p => p.path);
    } catch (e) {
      console.error('[SerialPort] Error listing ports:', e);
      return [];
    }
  });

  // Printer IPC Handlers
  ipcMain.handle('printer:get-list', async () => {
    const wins = BrowserWindow.getAllWindows();
    const activeWin = wins.length > 0 ? wins[0] : null;
    return printerService.getAvailablePrinters(activeWin);
  });
  ipcMain.handle('printer:print-raw', async (event, payload) => {
    const printerName = typeof payload === 'string' ? payload : (payload && payload.printerName);
    const rawText = typeof payload === 'object' ? payload.rawText : payload;
    return printerService.printRawText(printerName, rawText);
  });
  ipcMain.handle('printer:print-html', async (event, payload) => {
    const { printerName, htmlContent, options } = payload || {};
    return printerService.printSilentHtml(printerName, htmlContent, options);
  });

  ipcMain.handle('app:report-error', async (event, errStr) => {
    reportApplicationError(errStr);
    return { ok: true };
  });

  // ---- Auto-Updater IPC Handlers ----
  ipcMain.handle('app:check-for-updates', async () => {
    return updaterService.checkForUpdate();
  });

  ipcMain.handle('app:start-update-download', async (event, downloadUrl) => {
    updaterService.downloadAndInstallUpdate(downloadUrl, (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('app:update-progress', progress);
      }
    }).catch((err) => {
      console.error('[Updater] Download error:', err);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('app:update-error', err.message);
      }
    });

    return { started: true };
  });

  // ---- Unmanned Traffic Light / Barrier Signal Handlers (B = Green, C = Red) ----
  ipcMain.handle('unmanned:sendSignal', async (event, signalCode) => {
    if (signalCode === 'B') {
      sendUnmannedSignal('B', 7);
    } else {
      sendUnmannedSignal(signalCode || 'C');
    }
    return { ok: true };
  });
}

let mainWindow = null;
let activeUnmannedReader = null;
let relayOnRfidPort = false;   // "Same port as the RFID reader": signals are written to the RFID reader's port
let activeSignalPort = null;   // relay box (Arduino) opened on its own, independent of the Unmanned reader
let signalResetTimer = null;
let isGreenSignalActive = false;
let hasSeenLoadedWeight = false;
let globalLatestLiveWeight = '0';
// Recent scale readings (value, time, indicator "stable" flag) used by the delayed RFID auto-weigh.
const scaleReadingHistory = [];
function recordScaleReading(weight, isStable) {
  const now = Date.now();
  scaleReadingHistory.push({ w: weight, t: now, stable: isStable });
  while (scaleReadingHistory.length && now - scaleReadingHistory[0].t > 15000) scaleReadingHistory.shift();
}

function handleScaleWeightForSignal(liveWeightKg) {
  if (!isGreenSignalActive) return;
  const wt = parseFloat(liveWeightKg) || 0;
  if (wt >= 200) {
    hasSeenLoadedWeight = true;
  }
  // When truck leaves the scale and scale returns to zero (<= 50 kg threshold to account for minor scale drift)
  if ((hasSeenLoadedWeight && wt <= 50) || wt <= 0) {
    console.log(`[Main] Scale weight returned to zero (${wt} kg). Sending RED signal ('C').`);
    isGreenSignalActive = false;
    hasSeenLoadedWeight = false;
    sendUnmannedSignal('C');
  }
}

function sendUnmannedSignal(signalCode, autoResetSeconds = 0) {
  if (signalResetTimer) {
    clearTimeout(signalResetTimer);
    signalResetTimer = null;
  }

  const code = String(signalCode || 'C').trim();
  if (activeSignalPort && activeSignalPort.write(code)) {
    console.log(`[Main] Sent signal "${code}" to the relay port (${activeSignalPort.comPort})`);
  } else if (relayOnRfidPort && typeof global.sendRfidSignal === 'function' && global.sendRfidSignal(code)) {
    console.log(`[Main] Sent signal "${code}" through the RFID reader's port`);
  } else if (activeUnmannedReader && typeof activeUnmannedReader.sendSignal === 'function') {
    const queued = activeUnmannedReader.sendSignal(code);
    if (queued === false) {
      if (typeof global.sendRfidSignal === 'function' && global.sendRfidSignal(code)) {
        console.log(`[Main] Sent signal "${code}" through the RFID reader's port (the Unmanned port is not open)`);
      } else {
        console.warn(`[Main] Signal "${code}" NOT SENT: the Arduino box port (${activeUnmannedReader.comPort}) is not open. Check the Unmanned port in Settings matches the COM port Windows shows for the Arduino.`);
      }
    } else {
      console.log(`[Main] Sent signal "${code}" to unmanned serial port (${activeUnmannedReader.comPort})`);
    }
  } else if (typeof global.sendRfidSignal === 'function' && global.sendRfidSignal(code)) {
    // Nothing else is connected for signals: use the RFID reader's port. This is
    // the single-port setup (one device on that port reads cards and switches the
    // relay), so GO / STOP and card scans still work with only the RFID connected.
    console.log(`[Main] Sent signal "${code}" through the RFID reader's port (no relay or Unmanned port connected)`);
  } else {
    console.warn(`[Main] Cannot send signal "${code}": no relay, Unmanned or RFID port is connected.`);
  }

  const isGreen = code === 'B';
  if (isGreen) {
    isGreenSignalActive = true;
    hasSeenLoadedWeight = (parseFloat(globalLatestLiveWeight) || 0) >= 200;
  } else {
    isGreenSignalActive = false;
    hasSeenLoadedWeight = false;
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('signal-status-change', {
      signal: code,
      signalGo: isGreen,
      signalStop: !isGreen
    });
  }

  // If turning GREEN ('B') and autoResetSeconds > 0, auto-revert to RED ('C') after timeout if truck hasn't already left
  if (isGreen && autoResetSeconds > 0) {
    signalResetTimer = setTimeout(() => {
      signalResetTimer = null;
      console.log(`[Main] Safety timeout reached (${autoResetSeconds}s). Auto-resetting signal to RED ('C').`);
      isGreenSignalActive = false;
      hasSeenLoadedWeight = false;
      if (activeSignalPort && activeSignalPort.write('C')) {
        // sent through the relay port
      } else if (activeUnmannedReader && typeof activeUnmannedReader.sendSignal === 'function') {
        activeUnmannedReader.sendSignal('C');
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('signal-status-change', {
          signal: 'C',
          signalGo: false,
          signalStop: true
        });
      }
    }, autoResetSeconds * 1000);
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0f1720',
    icon: getAppIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,  // renderer cannot touch Node directly (secure)
      nodeIntegration: false,  // no require() in the renderer
    },
  });

  mainWindow = win;

  win.maximize();

  // Handle renderer crash / out-of-memory after long multi-day continuous runtime
  win.webContents.on('render-process-gone', (event, details) => {
    console.error('[Main] Renderer process gone (crash/OOM):', details.reason);
    reportApplicationError(`Renderer process gone: ${details.reason}`);
    if (details.reason !== 'clean-exit' && !win.isDestroyed()) {
      console.log('[Main] Reloading application window to recover from renderer crash...');
      win.reload();
    }
  });

  win.on('unresponsive', () => {
    console.error('[Main] Window became unresponsive!');
    reportApplicationError('Window became unresponsive');
  });

  // Dynamic scale reader setup
  let activeReader = null;
  let restartTimeout = null;

  const startReader = () => {
    if (restartTimeout) {
      clearTimeout(restartTimeout);
    }

    // Debounce restarts by 250ms to allow database batches to finish saving
    // and prevent concurrent port access conflicts
    restartTimeout = setTimeout(() => {
      // Serial Port not selected in Settings > Communication: leave the port alone.
      if (!connEnabled(db.getSettings ? db.getSettings() : {}, 'conn_serial_enabled')) {
        const old = activeReader;
        activeReader = null;
        if (old) old.stop();
        if (!win.isDestroyed()) win.webContents.send('netron:data', { value: 'Offline (not selected)' });
        return;
      }
      const runNewReader = () => {
        const settings = db.getSettings ? db.getSettings() : {};
        const scaleType = settings.scaleType || 'serial'; // 'serial' | 'network'
        const comPort = settings.comPort || 'COM7';
        const baudRate = Number(settings.baudRate) || 9600;
        const scaleIp = settings.scaleIp || '192.168.0.50';
        const protocol = settings.protocol || 'Weitex';

        if (scaleType === 'network') {
          let url = (scaleIp || '192.168.0.50').trim();
          if (!url.startsWith('http://') && !url.startsWith('https://')) {
            url = `http://${url}`;
          }
          try {
            const parsedUrl = new URL(url);
            if (!parsedUrl.pathname || parsedUrl.pathname === '/' || parsedUrl.pathname === '/raw') {
              parsedUrl.pathname = '/weight';
              url = parsedUrl.toString();
            }
          } catch (_) {
            if (!url.includes('/', 8)) {
              url = `${url}/weight`;
            }
          }
          console.log(`[Main] Starting Network IP scale reader on ${url}...`);
          activeReader = new NetronReader(url);
        } else {
          console.log(`[Main] Starting SerialPortReader on ${comPort} (${baudRate} baud, protocol: ${protocol})...`);
          const SerialPortReader = require('./socket/SerialPortReader');
          activeReader = new SerialPortReader(comPort, baudRate, protocol);
        }

        activeReader.on('data', (data) => {
          if (data && data.value) {
            const numeric = String(data.value).replace(/[^0-9.-]/g, '');
            if (numeric) {
              globalLatestLiveWeight = numeric;
              recordScaleReading(parseFloat(numeric) || 0, data.isStable);
              handleScaleWeightForSignal(numeric);
            }
          }
          if (!win.isDestroyed()) {
            win.webContents.send('netron:data', data);
          }
        });
        activeReader.start();
      };

      if (activeReader) {
        const oldReader = activeReader;
        activeReader = null;
        oldReader.stop(() => {
          setTimeout(() => {
            runNewReader();
          }, 300);
        });
      } else {
        runNewReader();
      }
    }, 250);
  };

  global.restartSerialReader = startReader;
  startReader();

  // Shared Card Scan Cooldown tracker (shared across Unmanned and RFID readers)
  const cardLastScannedMap = new Map();

  // ---- Connection status of the Unmanned and RFID ports ----
  // Each reader reports on its own, so one dropping never touches the others.
  // When either one connects, the Footer Bar is switched on automatically.
  function ensureFooterVisible(device) {
    try {
      const current = (db.getSettings ? db.getSettings() : {}).footer_visibility;
      if (current === 'hide' || current === 'false') db.saveSetting('footer_visibility', 'show');
    } catch (e) {
      console.warn('[Main] Could not save footer visibility:', e.message);
    }
    if (win && !win.isDestroyed()) win.webContents.send('footer-visibility-auto', { visibility: 'show', source: device });
  }
  function reportConnection(device, status) {
    const st = status || {};
    if (win && !win.isDestroyed()) win.webContents.send('connection-status', { device, connected: !!st.connected, port: st.port || '', error: st.error || '', disabled: !!st.disabled });
    if (st.connected) ensureFooterVisible(device);
  }
  global.clearCardCooldownCache = () => {
    cardLastScannedMap.clear();
    console.log('[Main] Card scan cooldown cache cleared.');
  };

  function checkCardCooldown(cardNo, markScan = true) {
    if (!cardNo) return { allowed: false };
    const settings = db.getSettings ? db.getSettings() : {};
    const enabledSetting = settings.card_scan_cooldown_enabled;
    const isEnabled = enabledSetting === undefined || enabledSetting === 'true' || enabledSetting === true || enabledSetting === '1';
    if (!isEnabled) {
      return { allowed: true, cooldownMinutes: 0 };
    }

    const cooldownSetting = settings.card_scan_cooldown_minutes !== undefined ? settings.card_scan_cooldown_minutes : '15';
    const cooldownMinutes = Number(cooldownSetting);

    if (isNaN(cooldownMinutes) || cooldownMinutes <= 0) {
      return { allowed: true, cooldownMinutes: 0 };
    }

    const cooldownMs = cooldownMinutes * 60 * 1000;
    const now = Date.now();
    const lastScanTime = cardLastScannedMap.get(cardNo);

    if (lastScanTime && (now - lastScanTime) < cooldownMs) {
      const elapsedMs = now - lastScanTime;
      const remainingMs = cooldownMs - elapsedMs;
      const remainingSecs = Math.ceil(remainingMs / 1000);
      const remainingMins = Math.ceil(remainingMs / (60 * 1000));
      return {
        allowed: false,
        remainingMs,
        remainingSecs,
        remainingMins,   
        cooldownMinutes,
        lastScanTime
      };
    }

    if (markScan) cardLastScannedMap.set(cardNo, now);
    return { allowed: true, cooldownMinutes };
  }


  // ---- Delayed RFID Boulders auto-weigh ----
  // Scan -> wait (default 5 s) -> read the LIVE weight again -> if above the minimum gross and stable
  // for consecutive readings, save through the normal addBoulderTransaction (which queues the server push
  // and retries offline). Otherwise nothing is saved.
  const pendingAutoWeigh = new Map();   // key: card / vehicle -> pending state
  const recentAutoSaved = new Map();    // card -> time of last auto save (guards against double submission)

  function getAutoWeighConfig() {
    const st = db.getSettings ? db.getSettings() : {};
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
    return {
      delayMs: num(st.boulder_auto_delay_sec, 5) * 1000,
      minGross: num(st.boulder_auto_min_gross, 40000),
      stableReadings: 5,
      toleranceKg: num(st.boulder_auto_tolerance_kg, 20),
      timeoutMs: num(st.boulder_auto_timeout_sec, 60) * 1000
    };
  }

  // Returns {ok, weight, reason}. Uses only readings received AFTER sinceMs.
  function evaluateStableWeight(cfg, sinceMs) {
    const latest = scaleReadingHistory[scaleReadingHistory.length - 1];
    if (!latest || Date.now() - latest.t > 3000) return { ok: false, reason: 'no fresh scale reading' };
    if (latest.w <= cfg.minGross) return { ok: false, below: true, weight: latest.w, reason: `gross ${latest.w} <= ${cfg.minGross}` };
    const recent = scaleReadingHistory.filter(r => r.t >= sinceMs).slice(-cfg.stableReadings);
    if (recent.length < cfg.stableReadings) return { ok: false, weight: latest.w, reason: 'waiting for consecutive readings' };
    if (recent.some(r => r.w <= cfg.minGross)) return { ok: false, weight: latest.w, reason: 'weight dipped below minimum' };
    if (recent.some(r => r.stable === false)) return { ok: false, weight: latest.w, reason: 'indicator not stable' };
    const lo = Math.min(...recent.map(r => r.w));
    const hi = Math.max(...recent.map(r => r.w));
    if (hi - lo > cfg.toleranceKg) return { ok: false, weight: latest.w, reason: `weight moving (${lo}-${hi})` };
    return { ok: true, weight: recent[recent.length - 1].w };
  }

  function scheduleBoulderAutoSave(cardNo, vehicleNo, rfidCard) {
    const key = `${cardNo}|${vehicleNo}`;
    if (pendingAutoWeigh.has(key)) {
      console.log(`[AutoWeigh] ${vehicleNo} (${cardNo}) already pending verification. Ignoring duplicate scan.`);
      return;
    }
    const cfg = getAutoWeighConfig();
    const scanTime = Date.now();
    const state = { timer: null, cancelled: false };
    pendingAutoWeigh.set(key, state);
    const finish = () => { if (state.timer) clearTimeout(state.timer); pendingAutoWeigh.delete(key); };
    const notify = (status, message) => {
      if (win && !win.isDestroyed()) win.webContents.send('rfid-auto-weigh-status', { cardNo, vehicleNo, status, message });
    };
    console.log(`[AutoWeigh] ${vehicleNo} (${cardNo}) scanned. Verifying weight in ${cfg.delayMs / 1000}s (must be > ${cfg.minGross} kg and stable).`);
    notify('pending', `Verifying ${vehicleNo}...`);

    const check = async () => {
      if (state.cancelled) return finish();
      const verdict = evaluateStableWeight(cfg, scanTime + cfg.delayMs);
      if (verdict.below) {
        console.log(`[AutoWeigh] ${vehicleNo}: ${verdict.reason}. Not submitting.`);
        notify('cancelled', `${vehicleNo}: weight ${verdict.weight} kg is not above ${cfg.minGross} kg. Not submitted.`);
        sendUnmannedSignal('C');
        return finish();
      }
      if (!verdict.ok) {
        if (Date.now() - scanTime > cfg.delayMs + cfg.timeoutMs) {
          console.log(`[AutoWeigh] ${vehicleNo}: timed out (${verdict.reason}). Cancelled.`);
          notify('cancelled', `${vehicleNo}: weight not stable in time. Cancelled.`);
          sendUnmannedSignal('C');
          return finish();
        }
        state.timer = setTimeout(check, 500);
        return;
      }

      // Duplicate guard for the same card + vehicle
      const last = recentAutoSaved.get(key);
      if (last && last >= scanTime) return finish();

      try {
        const tareRecord = await dbAdapter.call('getVehicleTareByNumber', vehicleNo);
        const tareWeight = tareRecord ? Number(tareRecord.weight || 0) : 0;
        // A vehicle with no tare saved (tare 0 / not mapped) is never submitted.
        if (!(tareWeight > 0)) {
          console.log(`[AutoWeigh] ${vehicleNo}: no tare weight mapped for this vehicle. Not submitting.`);
          notify('cancelled', `${vehicleNo}: tare weight is not set for this vehicle. Not submitted.`);
          sendUnmannedSignal('C');
          return finish();
        }
        // The heavier reading is always the gross and the lighter one the tare,
        // whichever way round the scale and the saved tare happen to be.
        const grossWeight = Math.max(verdict.weight, tareWeight);
        const tareLow = Math.min(verdict.weight, tareWeight);
        const nettWeight = grossWeight - tareLow;

        let contractorQuarry = 'QUARRY';
        try {
          const cName = (rfidCard.contractor || '').trim().toUpperCase();
          if (cName) {
            const cmList = await dbAdapter.call('getContractorMaterials');
            const cmMatch = (cmList || []).find(cm => (cm.contractorName || '').trim().toUpperCase() === cName && cm.quarryName);
            if (cmMatch && cmMatch.quarryName && cmMatch.quarryName.toUpperCase() !== 'CRUSHER') {
              contractorQuarry = cmMatch.quarryName;
            } else {
              const cList = await dbAdapter.call('getContractors');
              const cMatch = (cList || []).find(c => ((c.contractorName || c.contractor || '')).trim().toUpperCase() === cName && (c.quarryName || c.quarry));
              if (cMatch && (cMatch.quarryName || cMatch.quarry) && (cMatch.quarryName || cMatch.quarry).toUpperCase() !== 'CRUSHER') {
                contractorQuarry = cMatch.quarryName || cMatch.quarry;
              }
            }
          }
        } catch (_) {}

        // Weight may have left while we were looking things up
        const again = evaluateStableWeight(cfg, Date.now() - 1500);
        if (state.cancelled || again.below) {
          notify('cancelled', `${vehicleNo}: vehicle left the weighbridge. Cancelled.`);
          sendUnmannedSignal('C');
          return finish();
        }

        const txData = {
          date_time: nowDdMmYyyy(),
          vehicle_no: vehicleNo,
          contractor: rfidCard.contractor || 'N/A',
          party: rfidCard.contractor || 'N/A',
          quarry: contractorQuarry,
          source: contractorQuarry,
          destination: 'HOPPER',
          material: rfidCard.material || 'BOULDERS',
          gross: grossWeight,
          tare: tareLow,
          net: nettWeight,
          operator: 'RFID Auto-Weigh',
          card: cardNo
        };
        // Tare date/time = when the vehicle's tare was actually recorded (same as the manual Boulders save),
        // not the moment of this auto-save.
        const tDate = tareRecord ? String(tareRecord.date || '').trim() : '';
        let tTime = tareRecord ? String(tareRecord.time || '').trim() : '';
        if (tDate) {
          if (/^\d{1,2}:\d{2}$/.test(tTime)) tTime = `${tTime.padStart(5, '0')}:00`;
          txData.tare_date = tDate;
          txData.tare_time = tTime;
        }
        const savedTx = await dbAdapter.call('addBoulderTransaction', txData, null);
        recentAutoSaved.set(key, Date.now());
        checkCardCooldown(cardNo, true); // stamp the cooldown only after a real save
        console.log(`[AutoWeigh] Saved Boulder transaction ${savedTx.dc_num} (UUID: ${savedTx.uuid}) for ${vehicleNo}: gross ${grossWeight} kg. Queued for server upload.`);
        // GREEN on the relay box. Goes back to RED when the scale returns to zero,
        // or after 20 s as a safety timeout (same as the Unmanned reader).
        sendUnmannedSignal('B', 20);
        if (win && !win.isDestroyed()) {
          win.webContents.send('rfid-auto-weigh-success', {
            tx: savedTx,
            message: `Auto-weighed vehicle ${vehicleNo} (${nettWeight} kg Net). Saved DC ${savedTx.dc_num} and syncing to server!`
          });
        }
      } catch (e) {
        console.error('[AutoWeigh] Error in RFID auto-weighing:', e.message);
        sendUnmannedSignal('C');
      }
      finish();
    };

    state.timer = setTimeout(check, cfg.delayMs);
  }

  // ---- RFID Serial Reader Setup ----
  let activeRfidReader = null;
  const runRfidReader = async () => {
    try {
      const settings = db.getSettings ? db.getSettings() : {};
      if (!connEnabled(settings, 'conn_rfid_enabled')) {
        if (activeRfidReader) { activeRfidReader.stop(); activeRfidReader = null; }
        reportConnection('rfid', { connected: false, disabled: true });
        return;
      }
      const rfidPortSetting = settings.rfid_com_port || settings.rfidComPort || 'COM1';
      const rfidBaudSetting = settings.rfid_baud_rate || settings.rfidBaudRate || '9600';
      const unmannedPortSetting = settings.unmannedComPort || 'COM8';
      const RfidSerialReader = require('./socket/RfidSerialReader');

      // Let the old reader fully release the COM port before it is opened again.
      if (activeRfidReader) {
        const oldReader = activeRfidReader;
        activeRfidReader = null;
        await new Promise((resolve) => oldReader.stop(resolve));
      }

      const scalePortSetting = settings.comPort || 'COM9';
      const scaleType = settings.scaleType || 'serial';

      // If RFID port happens to match the Primary Scale port, yield port to Primary Scale
      if (connEnabled(settings, 'conn_serial_enabled') && scaleType === 'serial' && rfidPortSetting && scalePortSetting && rfidPortSetting.toUpperCase() === scalePortSetting.toUpperCase()) {
        console.warn(`[Main] RFID port (${rfidPortSetting}) is identical to Primary Scale port (${scalePortSetting}). RFID reader yielding port to Primary Scale.`);
        return;
      }

      // If RFID port happens to match Unmanned Serial Port, yield port to Unmanned Reader to avoid COM lock conflicts
      if (connEnabled(settings, 'conn_unmanned_enabled') && rfidPortSetting && unmannedPortSetting && rfidPortSetting.toUpperCase() === unmannedPortSetting.toUpperCase()) {
        console.warn(`[Main] RFID port (${rfidPortSetting}) is identical to Unmanned port (${unmannedPortSetting}). RFID reader yielding port to Unmanned Serial box.`);
        return;
      }

      console.log(`[Main] Starting RfidSerialReader on ${rfidPortSetting} (${rfidBaudSetting} baud)...`);
      activeRfidReader = new RfidSerialReader(rfidPortSetting, rfidBaudSetting);
      activeRfidReader.on('status', (st) => reportConnection('rfid', st));
      activeRfidReader.on('card', async (cardData) => {
        if (!win || win.isDestroyed()) return;

        const cardNo = cardData.cardNo || cardData.epc;
        if (!cardNo) return;

        // Check Card Scan Cooldown Window
        // Peek only: the cooldown is stamped after the delayed auto-weigh actually saves.
        const cooldownCheck = checkCardCooldown(cardNo, false);
        if (!cooldownCheck.allowed) {
          console.warn(`[AutoWeigh] RFID Card ${cardNo} already scanned! Cooldown active for another ${cooldownCheck.remainingMins} minute(s). Skipping duplicate scan.`);
          sendUnmannedSignal('C'); // RED on the relay box for a blocked card
          win.webContents.send('card-scan-cooldown-blocked', {
            source: 'RFID Scanner',
            cardNo,
            remainingMins: cooldownCheck.remainingMins,
            remainingSecs: cooldownCheck.remainingSecs,
            cooldownMinutes: cooldownCheck.cooldownMinutes
          });
          return;
        }

        win.webContents.send('rfid-card-data', cardData);

        try {
          const rfidCard = await dbAdapter.call('getRfidCardByNumber', cardNo);
          if (rfidCard && rfidCard.vehicle) {
            const vehicleNo = rfidCard.vehicle;
            const tareRecord = await dbAdapter.call('getVehicleTareByNumber', vehicleNo);
            const savedTare = tareRecord ? Number(tareRecord.weight || 0) : 0;
            const liveNow = Number(globalLatestLiveWeight) || 0;
            const grossWeight = Math.max(liveNow, savedTare);   // heavier = gross
            const tareWeight = Math.min(liveNow, savedTare);    // lighter = tare
            const nettWeight = grossWeight - tareWeight;

            console.log(`[AutoWeigh] RFID Card ${cardNo} mapped to Vehicle ${vehicleNo} | Tare: ${tareWeight} kg | Gross: ${grossWeight} kg | Nett: ${nettWeight} kg`);

            win.webContents.send('rfid-auto-mapped', {
              cardNo,
              vehicleNo,
              material: rfidCard.material || 'BOULDERS',
              contractor: rfidCard.contractor || '',
              tareWeight,
              grossWeight
            });

            // "Immediate" mode behaves like the Unmanned reader: a registered card
            // opens the gate straight away. The weight check below still decides
            // whether a record is saved, and turns the signal red if it fails.
            try {
              const st = db.getSettings ? db.getSettings() : {};
              if (st.rfidSignalMode === 'immediate') sendUnmannedSignal('B', 20);
            } catch (_) {}

            // Delayed verification: nothing is saved now. The weight is re-read after the delay.
            scheduleBoulderAutoSave(cardNo, vehicleNo, rfidCard);
          } else {
            console.log(`[AutoWeigh] RFID Card ${cardNo} is not registered to a vehicle.`);
            sendUnmannedSignal('C'); // RED for an unregistered card
          }
        } catch (e) {
          console.error('[AutoWeigh] Error in RFID auto-weighing:', e.message);
        }
      });
      activeRfidReader.start();
    } catch (e) {
      console.error('[Main] Error starting RfidSerialReader:', e);
    }
  };

  // Saving the RFID settings writes several values one after another. Wait for them to finish
  // (and for the old reader to let go of the port) so the new reader never races it for the port,
  // which Windows reports as "Access denied".
  let rfidRestartTimeout = null;
  const startRfidReader = () => {
    if (rfidRestartTimeout) clearTimeout(rfidRestartTimeout);
    rfidRestartTimeout = setTimeout(runRfidReader, 400);
  };
  global.restartRfidReader = startRfidReader;
  global.sendRfidSignal = (code) => !!(activeRfidReader && typeof activeRfidReader.sendSignal === 'function' && activeRfidReader.sendSignal(code));
  startRfidReader();

  // ---- Unmanned Serial Reader Setup (Reads card number for footer only - no auto-weighing) ----
  let unmannedRestartTimeout = null;
  const startUnmannedReader = () => {
    if (unmannedRestartTimeout) {
      clearTimeout(unmannedRestartTimeout);
    }
    unmannedRestartTimeout = setTimeout(() => {
      try {
        const settings = db.getSettings ? db.getSettings() : {};
        if (!connEnabled(settings, 'conn_unmanned_enabled')) {
          if (activeUnmannedReader) { const old = activeUnmannedReader; activeUnmannedReader = null; old.stop(); }
          reportConnection('unmanned', { connected: false, disabled: true });
          return;
        }
        const unmannedPort = settings.unmannedComPort || 'COM8';
        const unmannedBaud = Number(settings.unmannedBaudRate) || 9600;
        try {
          delete require.cache[require.resolve('./socket/UnmannedSerialReader')];
        } catch (_) {}
        cardLastScannedMap.clear();
        const UnmannedSerialReader = require('./socket/UnmannedSerialReader');

        const scalePortSetting = settings.comPort || 'COM9';
        const scaleType = settings.scaleType || 'serial';

        // If Unmanned port happens to match Primary Scale port, yield port to Primary Scale
        if (connEnabled(settings, 'conn_serial_enabled') && scaleType === 'serial' && unmannedPort && scalePortSetting && unmannedPort.toUpperCase() === scalePortSetting.toUpperCase()) {
          console.warn(`[Main] Unmanned port (${unmannedPort}) is identical to Primary Scale port (${scalePortSetting}). Unmanned reader yielding port to Primary Scale.`);
          return;
        }

        const runNewUnmannedReader = () => {
          console.log(`[Main] Starting UnmannedSerialReader on ${unmannedPort} (${unmannedBaud} baud)...`);
          activeUnmannedReader = new UnmannedSerialReader(unmannedPort, unmannedBaud);
          activeUnmannedReader.on('status', (st) => reportConnection('unmanned', st));
          activeUnmannedReader.on('card', async (cardData) => {
            if (!win || win.isDestroyed()) return;
            const cardNo = cardData.cardNo || cardData.epc;
            if (!cardNo) return;

            console.log(`[Main] Unmanned card scanned: "${cardNo}"`);

            // 1. Immediately send cardNo so "RF IDs Adding" and Footer display the card number
            win.webContents.send('unmanned-card-data', { cardNo });

            // 2. Lookup registered vehicle mapping in rfid_cards
            let rfidCard = null;
            try {
              rfidCard = await dbAdapter.call('getRfidCardByNumber', cardNo);
            } catch (err) {
              console.error('[Unmanned AutoWeigh] Error querying rfid_cards:', err.message);
            }

            // If card is not registered to a vehicle yet, nothing to auto-weigh
            if (!rfidCard || !rfidCard.vehicle) {
              console.log(`[Unmanned AutoWeigh] Card "${cardNo}" is not registered to a vehicle yet.`);
              sendUnmannedSignal('C'); // Keep RED signal for unregistered card
              return;
            }

            const vehicleNo = (rfidCard.vehicle || '').trim().toUpperCase();

            // 3. Check Card Scan Cooldown Window for registered auto-weigh cards
            const cooldownCheck = checkCardCooldown(cardNo);
            if (!cooldownCheck.allowed) {
              console.warn(`[Unmanned AutoWeigh] Card "${cardNo}" (${vehicleNo}) already scanned! Cooldown active for another ${cooldownCheck.remainingMins} minute(s).`);
              sendUnmannedSignal('C'); // Turn RED signal for cooldown-blocked card
              win.webContents.send('unmanned-card-data', { cardNo, vehicleNo });
              win.webContents.send('card-scan-cooldown-blocked', {
                source: 'Unmanned Reader',
                cardNo,
                remainingMins: cooldownCheck.remainingMins,
                remainingSecs: cooldownCheck.remainingSecs,
                cooldownMinutes: cooldownCheck.cooldownMinutes
              });
              return;
            }

            // 4. Auto-Weigh: Fetch Tare, Live Scale Weight, and compute Nett
            try {
              const tareRecord = await dbAdapter.call('getVehicleTareByNumber', vehicleNo);
              const savedTare = tareRecord ? Number(tareRecord.weight || 0) : 0;
              const liveNow = Number(globalLatestLiveWeight) || 0;
              const grossWeight = Math.max(liveNow, savedTare);   // heavier = gross
              const tareWeight = Math.min(liveNow, savedTare);    // lighter = tare
              const nettWeight = grossWeight - tareWeight;

              console.log(`[Unmanned AutoWeigh] Card ${cardNo} mapped to Vehicle ${vehicleNo} | Tare: ${tareWeight} kg | Gross: ${grossWeight} kg | Nett: ${nettWeight} kg`);

              // Update Footer & frontend UI with complete mapped weighment
              win.webContents.send('unmanned-card-data', {
                cardNo,
                vehicleNo,
                material: rfidCard.material || 'BOULDERS',
                contractor: rfidCard.contractor || '',
                gross: grossWeight,
                tare: tareWeight,
                net: nettWeight
              });

              win.webContents.send('rfid-auto-mapped', {
                cardNo,
                vehicleNo,
                material: rfidCard.material || 'BOULDERS',
                contractor: rfidCard.contractor || '',
                tareWeight,
                grossWeight
              });

              // Resolve contractor quarry if available, otherwise default to QUARRY
              let contractorQuarry = 'QUARRY';
              try {
                const cName = (rfidCard.contractor || '').trim().toUpperCase();
                if (cName) {
                  const cmList = await dbAdapter.call('getContractorMaterials');
                  const cmMatch = (cmList || []).find(cm => (cm.contractorName || '').trim().toUpperCase() === cName && cm.quarryName);
                  if (cmMatch && cmMatch.quarryName && cmMatch.quarryName.toUpperCase() !== 'CRUSHER') {
                    contractorQuarry = cmMatch.quarryName;
                  } else {
                    const cList = await dbAdapter.call('getContractors');
                    const cMatch = (cList || []).find(c => ((c.contractorName || c.contractor || '')).trim().toUpperCase() === cName && (c.quarryName || c.quarry));
                    if (cMatch && (cMatch.quarryName || cMatch.quarry) && (cMatch.quarryName || cMatch.quarry).toUpperCase() !== 'CRUSHER') {
                      contractorQuarry = cMatch.quarryName || cMatch.quarry;
                    }
                  }
                }
              } catch (_) {}

              // 5. Automatically save Boulder transaction into local SQLite DB & queue for server upload
              // Tare date/time = when the saved vehicle tare was recorded (not the gross scan time).
              // Only accept an unambiguous DD-MM-YYYY / HH:mm[:ss]; otherwise leave empty (sync falls back to gross time).
              const tDateMatch = String((tareRecord && tareRecord.date) || '').trim().match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
              const tTimeMatch = String((tareRecord && tareRecord.time) || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
              const tareDateStr = tDateMatch ? `${tDateMatch[1].padStart(2, '0')}-${tDateMatch[2].padStart(2, '0')}-${tDateMatch[3]}` : '';
              const tareTimeStr = (tDateMatch && tTimeMatch) ? `${tTimeMatch[1].padStart(2, '0')}:${tTimeMatch[2]}:${tTimeMatch[3] || '00'}` : '';

              const txData = {
                date_time: nowDdMmYyyy(),
                tare_date: tareDateStr,
                tare_time: tareTimeStr,
                vehicle_no: vehicleNo,
                contractor: rfidCard.contractor || 'N/A',
                party: rfidCard.contractor || 'N/A',
                quarry: contractorQuarry,
                source: contractorQuarry,
                destination: 'HOPPER',
                material: rfidCard.material || 'BOULDERS',
                gross: grossWeight,
                tare: tareWeight,
                net: nettWeight,
                operator: 'Unmanned Auto-Weigh',
                card: cardNo
              };

              const savedTx = await dbAdapter.call('addBoulderTransaction', txData, null);
              console.log(`[Unmanned AutoWeigh] Successfully saved Boulder transaction DC ${savedTx.dc_num} (UUID: ${savedTx.uuid}) for ${vehicleNo}. Pushed to sync queue for cloud server upload.`);

              // 6. Send GREEN signal ('B') to allow vehicle passage. Will turn RED ('C') as soon as weight returns to zero (or after 20s safety timeout)
              sendUnmannedSignal('B', 20);

              win.webContents.send('rfid-auto-weigh-success', {
                tx: savedTx,
                message: `Auto-weighed vehicle ${vehicleNo} (${nettWeight} kg Net). Saved DC ${savedTx.dc_num} and syncing to server!`
              });
            } catch (e) {
              console.error('[Unmanned AutoWeigh] Error auto-weighing vehicle:', e.message);
              sendUnmannedSignal('C'); // Red signal on error
            }
          });
          activeUnmannedReader.start();
        };

        if (activeUnmannedReader) {
          const oldReader = activeUnmannedReader;
          activeUnmannedReader = null;
          // A port that was unplugged can leave close() hanging, which used to
          // stop the new reader from ever starting ("unmanned reader is not
          // connected" until the app was restarted). Start it after 2.5 s anyway.
          let started = false;
          const startOnce = () => {
            if (started) return;
            started = true;
            setTimeout(() => {
              // A newer restart may already have created a reader.
              if (!activeUnmannedReader) runNewUnmannedReader();
            }, 300);
          };
          const guard = setTimeout(() => {
            console.warn('[Main] Old unmanned reader did not close in time; starting the new one anyway.');
            startOnce();
          }, 2500);
          oldReader.stop(() => { clearTimeout(guard); startOnce(); });
        } else {
          runNewUnmannedReader();
        }
      } catch (e) {
        console.error('[Main] Error starting UnmannedSerialReader:', e);
      }
    }, 500);
  };

  global.restartUnmannedReader = startUnmannedReader;
  startUnmannedReader();

  // ---- Relay / Signal port (Arduino) ----
  // Lets RFID scans switch the relay without the Unmanned serial box. Leave the
  // setting empty to keep sending signals through the Unmanned port as before.
  let signalRestartTimeout = null;
  const startSignalPort = () => {
    clearTimeout(signalRestartTimeout);
    signalRestartTimeout = setTimeout(() => {
      try {
        const st = db.getSettings ? db.getSettings() : {};
        const port = String(st.signalComPort || '').trim();
        const baud = Number(st.signalBaudRate) || 9600;
        const up = (v) => String(v || '').trim().toUpperCase();
        const clash = [st.comPort, st.rfidComPort, st.rfid_com_port]
          .some(p => p && up(p) === up(port));
        // The Arduino may already be opened by the Unmanned reader (same COM).
        // A port can only be opened once, so in that case the Unmanned reader
        // keeps carrying the signals and no second connection is made.
        const sharedWithUnmanned = connEnabled(st, 'conn_unmanned_enabled') && up(st.unmannedComPort) === up(port);
        const old = activeSignalPort;
        activeSignalPort = null;
        relayOnRfidPort = port === '__RFID__';
        const begin = () => {
          if (!port) return;
          if (relayOnRfidPort) {
            console.log('[Main] Relay signals will be written to the RFID reader\'s own port (single-port setup).');
            return;
          }
          if (sharedWithUnmanned) {
            console.log(`[Main] Relay port ${port} is already opened by the Unmanned reader; signals will go through it.`);
            return;
          }
          if (clash) {
            console.warn(`[Main] Relay port ${port} is the same as the scale or RFID port. Pick the Arduino's own COM port in Settings.`);
            return;
          }
          const SignalPort = require('./socket/SignalPort');
          activeSignalPort = new SignalPort(port, baud);
          console.log(`[Main] Starting relay port on ${port} (${baud} baud)...`);
          activeSignalPort.start();
        };
        if (old) old.stop(() => begin()); else begin();
      } catch (e) {
        console.error('[Main] Error starting relay port:', e);
      }
    }, 600);
  };
  global.restartSignalPort = startSignalPort;
  startSignalPort();

  win.on('closed', () => {
    mainWindow = null;
    if (restartTimeout) {
      clearTimeout(restartTimeout);
    }
    if (unmannedRestartTimeout) {
      clearTimeout(unmannedRestartTimeout);
    }
    if (activeReader) {
      activeReader.stop();
    }
    if (activeRfidReader) {
      activeRfidReader.stop();
      activeRfidReader = null;
    }
    if (activeUnmannedReader) {
      activeUnmannedReader.stop();
      activeUnmannedReader = null;
    }
    if (activeSignalPort) {
      activeSignalPort.stop();
      activeSignalPort = null;
    }
    global.restartSignalPort = null;
    global.restartSerialReader = null;
    global.restartRfidReader = null;
    global.restartUnmannedReader = null;
    try {
      db.saveToDiskSync();
    } catch (e) {
      console.error('[Main] Error saving database synchronously on window close:', e);
    }
  });

  // In dev, load the Vite dev server; in prod, load the built files.
  if (isDev) {
    win.loadURL('http://localhost:5173');
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  // Wire up all camera IPC handlers, bound to this window.
  registerCameraHandlers(win, getFfmpegPath);

  // Start local Python AI Material Detection Engine
  startAiService(win);

  // Background Auto-Update Check (runs 4 seconds after boot)
  setTimeout(async () => {
    try {
      const updateInfo = await updaterService.checkForUpdate();
      if (updateInfo && updateInfo.hasUpdate && !win.isDestroyed()) {
        console.log(`[Updater] New version detected: v${updateInfo.latestVersion} (Current: v${updateInfo.currentVersion})`);
        win.webContents.send('app:update-available', updateInfo);
      }
    } catch (err) {
      console.log('[Updater] Background check error:', err.message);
    }
  }, 4000);
}

// Single Instance Lock: Prevents duplicate instances running in Task Manager
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  console.log('[Main] Another instance of Crusher Weighbridge is already running. Quitting duplicate instance...');
  app.quit();
} else {
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    console.log('[Main] Second instance launched. Bringing existing window to focus...');
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // Without this Windows groups the taskbar button under "Electron" and shows
    // the default Electron icon instead of the installed shortcut's icon.
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.norissolutions.weighbridge');
    }
    nativeTheme.themeSource = 'light';
    // Disable default menu bar (File, Edit, etc.)
    Menu.setApplicationMenu(null);

    // Carry data over from the pre-rename folder, before anything reads the disk.
    try {
      migrateLegacyUserData();
    } catch (e) {
      console.error('[Main] User data migration error:', e);
    }

    // Initialize Database schemas & seed data
    try {
      await db.init();
    } catch (e) {
      console.error('[Main] Database init error:', e);
    }

    // Register DB IPC handlers
    try {
      registerDatabaseHandlers();
    } catch (e) {
      console.error('[Main] Register DB handlers error:', e);
    }

    // Start LAN Network API Server if configured in HOST mode
    try {
      const netConfig = dbAdapter.getNetworkConfig();
      if (netConfig.mode === 'HOST') {
        networkServer.startServer(netConfig.hostPort).catch(err => {
          console.error('[Main] Failed to start LAN Network Server on boot:', err);
        });
        startSyncService();
      }
    } catch (e) {
      console.error('[Main] Network config / Sync start error:', e);
    }

    // Start Automated Daily Retention / Cleanup Service
    try {
      autoCleanupService.start();
    } catch (e) {
      console.error('[Main] Auto cleanup service error:', e);
    }

    // Start Issue Detection & Health Monitoring Service
    try {
      startHealthMonitorService();
    } catch (e) {
      console.error('[Main] Health monitor service error:', e);
    }

    createWindow();
  });
}

app.on('window-all-closed', () => {
  stopHealthMonitorService();
  stopSyncService();
  stopAiService();
  autoCleanupService.stop();
  networkServer.stopServer().catch(() => {});
  try {
    db.saveToDiskSync();
  } catch (e) {
    console.error('[Main] Error saving database synchronously on app quit:', e);
  }
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
