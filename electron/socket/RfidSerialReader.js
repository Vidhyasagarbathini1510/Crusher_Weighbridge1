'use strict';

const { EventEmitter } = require('events');
const { SerialPort } = require('serialport');

/**
 * Calculates 16-bit CRC for RFID reader binary frames.
 * Uses Little-Endian 0x8408 (reversed 0x1021 CCITT polynomial).
 */
function calcCrc16(bytes, length) {
  let crc = 0xFFFF;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x0001) !== 0) {
        crc = (crc >> 1) ^ 0x8408;
      } else {
        crc = crc >> 1;
      }
    }
  }
  return crc & 0xFFFF;
}

/**
 * Short Number calculation matching VB.NET:
 * Takes the last 4 bytes (last 8 hex chars) of the EPC and converts to a decimal string.
 */
function toShortNumber(epcHex) {
  if (!epcHex || epcHex.length < 8) return '';
  const last8Hex = epcHex.slice(-8);
  const num = parseInt(last8Hex, 16);
  return isNaN(num) ? '' : num.toString();
}

class RfidSerialReader extends EventEmitter {
  constructor(comPort = 'COM1', baudRate = 9600) {
    super();
    let portStr = 'COM1';
    if (typeof comPort === 'string' && comPort.trim() && !comPort.includes('object')) {
      portStr = comPort.trim();
    }
    this.comPort = portStr;
    this.rawComPortArg = comPort;
    this.baudRate = Number(baudRate) || 9600;
    this.port = null;
    this.isReading = false;
    this.isConnecting = false;
    this.reconnectTimer = null;
    this.rxBuf = Buffer.alloc(0);
    this.asciiLineBuf = '';
  }

  start() {
    if (this.isReading) return;
    this.isReading = true;
    console.log(`[RfidReader] Starting RFID serial reader on ${this.comPort} (${this.baudRate} baud)...`);
    // Which COM ports Windows actually has, and what is plugged into each. USB
    // COM numbers move around, so this shows where the reader really is.
    SerialPort.list().then((ports) => {
      const list = ports.map(p => `${p.path}${p.friendlyName ? ' [' + p.friendlyName + ']' : (p.manufacturer ? ' [' + p.manufacturer + ']' : '')}`).join(', ');
      console.log(`[RfidReader] COM ports found on this PC: ${list || 'none'}`);
    }).catch(() => {});
    this._connect();
  }

  stop(cb) {
    this.isReading = false;
    this.isConnecting = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this._closePort(() => {
      console.log('[RfidReader] Stopped RFID serial reader.');
      if (cb) cb();
    });
  }

  _closePort(cb) {
    const currentPort = this.port;
    this.port = null;
    if (!currentPort) {
      if (cb) cb();
      return;
    }

    try {
      currentPort.removeAllListeners();
      if (currentPort.isOpen) {
        currentPort.close((err) => {
          if (err) console.error('[RfidReader] Error closing port:', err.message);
          setTimeout(() => { if (cb) cb(); }, 300);
        });
      } else {
        setTimeout(() => { if (cb) cb(); }, 100);
      }
    } catch (err) {
      console.error('[RfidReader] Exception closing port:', err);
      if (cb) cb();
    }
  }

  async _connect() {
    if (!this.isReading || this.isConnecting) return;
    this.isConnecting = true;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Resolve port if a Promise or non-string was passed
    let targetPort = this.comPort;
    if (this.rawComPortArg && typeof this.rawComPortArg.then === 'function') {
      try {
        const resolved = await this.rawComPortArg;
        if (typeof resolved === 'string' && resolved.trim()) {
          targetPort = resolved.trim();
        }
      } catch (_) {}
    }
    if (!targetPort || typeof targetPort !== 'string' || targetPort.includes('Promise') || targetPort.includes('object')) {
      targetPort = 'COM1';
    }
    this.comPort = targetPort;

    this._closePort(() => {
      if (!this.isReading) {
        this.isConnecting = false;
        return;
      }

      try {
        this.port = new SerialPort({
          path: this.comPort,
          baudRate: this.baudRate,
          autoOpen: false
        });

        this.port.open((err) => {
          this.isConnecting = false;
          if (!this.isReading || !this.port) return;
          if (err) {
            if (this._lastReportedError !== err.message) {
              this._lastReportedError = err.message;
              console.warn(`[RfidReader] Port ${this.comPort} unavailable: ${err.message}. (Auto-retrying in background)`);
            }
            if (this.port) {
              try { this.port.destroy(); } catch (_) {}
              this.port = null;
            }
            this.emit('status', { connected: false, error: err.message });
            this._scheduleReconnect(10000);
            return;
          }
          this._lastReportedError = null;

          console.log(`[RfidReader] Port ${this.comPort} opened successfully.`);
          this.emit('status', { connected: true, port: this.comPort });
          this._setupListeners();
        });
      } catch (err) {
        this.isConnecting = false;
        console.error('[RfidReader] Setup error:', err);
        this._scheduleReconnect();
      }
    });
  }

  _setupListeners() {
    if (!this.port) return;

    this.port.on('data', (chunk) => {
      if (!chunk || chunk.length === 0) return;

      // Raw bytes, at most one line every 2 s: shows whether the reader sends
      // anything at all, and in what form, when no card is being recognised.
      const nowMs = Date.now();
      if (!this._lastRawLog || nowMs - this._lastRawLog > 2000) {
        this._lastRawLog = nowMs;
        console.log(`[RfidReader] RX ${chunk.length} bytes on ${this.comPort}: ${chunk.subarray(0, 32).toString('hex').toUpperCase()}`);
      }

      // 1. Binary UHF reader frames:  [len][addr][0xEE][status][EPC ...][CRC lo][CRC hi]
      //    A frame counts only when it is a 0xEE tag frame AND its CRC-16 matches.
      //    Anything else is dropped one byte at a time until a real frame lines up.
      this.rxBuf = Buffer.concat([this.rxBuf, chunk]);
      let gotFrame = false;

      while (this.rxBuf.length >= 5) {
        const len = this.rxBuf[0];
        if (len < 5 || len > 64) {
          this.rxBuf = this.rxBuf.subarray(1);
          continue;
        }
        if (this.rxBuf.length < len + 1) break; // wait for the rest of the frame

        const f = this.rxBuf.subarray(0, len + 1);
        const rxCrc = f[len - 1] | (f[len] << 8);
        if (f[2] === 0xEE && calcCrc16(f, len - 1) === rxCrc) {
          const epc = Buffer.from(f.subarray(4, len - 1)).toString('hex').toUpperCase();
          const cardNo = toShortNumber(epc);
          this.rxBuf = this.rxBuf.subarray(len + 1);
          gotFrame = true;
          if (cardNo) {
            console.log(`[RfidReader] Scanned Binary RFID Tag EPC: ${epc} | Card No: ${cardNo}`);
            this.emit('card', {
              epc,
              cardNo,
              rawHex: Buffer.from(f).toString('hex').toUpperCase()
            });
          }
        } else {
          this.rxBuf = this.rxBuf.subarray(1);
        }
      }

      // 2. Plain-text scanners (e.g. "0005128492\r\n"). Skipped while binary frames are arriving,
      //    so the bytes of a frame are never also read as text.
      if (gotFrame) {
        this.asciiLineBuf = '';
      } else {
        this.asciiLineBuf += chunk.toString('utf8');

        if (this.asciiLineBuf.includes('\r') || this.asciiLineBuf.includes('\n') || this.asciiLineBuf.includes('\x03')) {
          const lines = this.asciiLineBuf.split(/[\r\n\x03]+/);
          this.asciiLineBuf = lines.pop() || '';

          for (let rawLine of lines) {
            let cleaned = rawLine.replace(/[\x00-\x1F\x7F]/g, '').trim();
            if (/^\d{1,10}$/.test(cleaned)) {
              cleaned = cleaned.padStart(10, '0');
            }
            if (cleaned.length >= 3 && cleaned.length <= 64 && /^[A-Za-z0-9\-\_]+$/.test(cleaned)) {
              console.log(`[RfidReader] Scanned ASCII RFID Tag: ${cleaned}`);
              this.emit('card', {
                epc: cleaned,
                cardNo: cleaned,
                rawHex: Buffer.from(cleaned).toString('hex').toUpperCase()
              });
            }
          }
        }
      }

      // Prevent buffer memory leak on corrupt streams
      if (this.rxBuf.length > 1024) {
        this.rxBuf = Buffer.alloc(0);
      }
      if (this.asciiLineBuf.length > 1024) {
        this.asciiLineBuf = '';
      }
    });

    this.port.on('close', () => {
      console.warn(`[RfidReader] Port ${this.comPort} closed.`);
      this.emit('status', { connected: false });
      this._scheduleReconnect();
    });

    this.port.on('error', (err) => {
      console.error(`[RfidReader] Port ${this.comPort} error:`, err.message);
      this.emit('status', { connected: false, error: err.message });
      this._scheduleReconnect();
    });
  }

  /**
   * Writes a relay command (B / C) to the same port the reader is on. Only
   * meaningful when ONE device on this port both reads cards and switches the
   * relay (e.g. an Arduino sitting between the reader and the PC).
   * @returns {boolean} false when the port is not open
   */
  sendSignal(cmd) {
    if (!this.port || !this.port.isOpen) {
      console.warn(`[RfidReader] Cannot send signal "${cmd}": port ${this.comPort} is not open.`);
      return false;
    }
    try {
      this.port.write(cmd, (err) => {
        if (err) console.error(`[RfidReader] Error sending signal "${cmd}":`, err.message);
        else console.log(`[RfidReader] Sent signal "${cmd}" to ${this.comPort}`);
      });
      return true;
    } catch (e) {
      console.error(`[RfidReader] Exception sending signal "${cmd}":`, e.message);
      return false;
    }
  }

  _scheduleReconnect() {
    if (!this.isReading) return;
    if (this.reconnectTimer) return;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connect();
    }, 3000);
  }
}

module.exports = RfidSerialReader;
