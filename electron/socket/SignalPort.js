'use strict';

const { EventEmitter } = require('events');
const { SerialPort } = require('serialport');

/**
 * Write-only serial port for the relay box (Arduino). It is independent of the
 * Unmanned reader, so the relay can be driven by RFID scans alone.
 *
 * An Arduino resets when its port is opened, so it only listens after about two
 * seconds. The port is therefore opened once and kept open, and a signal sent
 * before it is ready is held and delivered as soon as it is.
 */
class SignalPort extends EventEmitter {
  constructor(comPort, baudRate = 9600) {
    super();
    this.comPort = String(comPort || '').trim();
    this.baudRate = Number(baudRate) || 9600;
    this.port = null;
    this.running = false;
    this.ready = false;
    this.pending = null;
    this.reconnectTimer = null;
    this.readyTimer = null;
  }

  start() {
    if (this.running || !this.comPort) return;
    this.running = true;
    this._connect();
  }

  stop(cb) {
    this.running = false;
    this.ready = false;
    this.pending = null;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.readyTimer);
    const p = this.port;
    this.port = null;
    if (!p) { if (cb) cb(); return; }
    try {
      p.removeAllListeners();
      p.on('error', () => {});
      if (p.isOpen) p.close(() => { setTimeout(() => cb && cb(), 200); });
      else setTimeout(() => cb && cb(), 50);
    } catch (_) { if (cb) cb(); }
  }

  _connect() {
    if (!this.running) return;
    try {
      this.port = new SerialPort({ path: this.comPort, baudRate: this.baudRate, autoOpen: false });
    } catch (e) {
      console.error('[SignalPort] Setup error:', e.message);
      return this._retry();
    }
    this.port.on('error', (e) => console.warn(`[SignalPort] ${this.comPort} error: ${e.message}`));
    this.port.on('close', () => {
      this.ready = false;
      if (this.running) { console.warn(`[SignalPort] ${this.comPort} closed. Reconnecting...`); this._retry(); }
    });
    this.port.open((err) => {
      if (!this.running) return;
      if (err) {
        console.warn(`[SignalPort] Cannot open ${this.comPort}: ${err.message}. Retrying in 5 s.`);
        this.emit('status', { connected: false, error: err.message });
        try { this.port.removeAllListeners(); } catch (_) {}
        this.port = null;
        return this._retry();
      }
      console.log(`[SignalPort] ${this.comPort} opened at ${this.baudRate} baud. Waiting for the Arduino to start...`);
      this.readyTimer = setTimeout(() => {
        this.ready = true;
        console.log(`[SignalPort] ${this.comPort} ready.`);
        this.emit('status', { connected: true, port: this.comPort });
        if (this.pending) { const c = this.pending; this.pending = null; this.write(c); }
      }, 2000);
    });
  }

  _retry() {
    if (!this.running || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.port = null; this._connect(); }, 5000);
  }

  /** @returns {boolean} true when the byte was written or held for delivery */
  write(code) {
    if (!this.running) return false;
    if (!this.port || !this.port.isOpen) return false;
    if (!this.ready) { this.pending = code; return true; }
    this.port.write(code, (err) => {
      if (err) console.error(`[SignalPort] Error sending "${code}":`, err.message);
      else console.log(`[SignalPort] Sent "${code}" to ${this.comPort}`);
    });
    return true;
  }
}

module.exports = SignalPort;
