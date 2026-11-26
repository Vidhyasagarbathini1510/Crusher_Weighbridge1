// Prints a Loading Slip on an 80 mm (3 inch) thermal receipt printer, with a QR
// code underneath. The layout lives in thermalSlip.js.
import { getPrinterConfig } from './printHelper.js';
import { buildThermalSlipHtml, THERMAL_SHEET_MM as SHEET_MM } from './thermalSlip.js';

export async function buildLoadingSlipHtml(slip = {}) {
  return buildThermalSlipHtml(slip, { title: 'LOADING SLIP' });
}

// Names thermal receipt / label printers usually carry in Windows.
const THERMAL_NAME = /thermal|receipt|pos[-\s_]?\d|xprinter|xp-|gprinter|rongta|hprt|tsc|zebra|bixolon|epson tm|tvs|label|58mm|80mm|3inch/i;
const VIRTUAL_NAME = /onenote|pdf|xps|fax/i;

// The Loading Slip always goes to the thermal printer, never to the ticket / DC /
// gate-pass printer chosen in Settings. The printer is found by itself: first the
// one saved for loading slips, otherwise the first installed printer that looks
// like a thermal one.
async function findThermalPrinter() {
  const saved = getPrinterConfig().loadingSlipPrinterName;
  if (saved) return saved;
  const list = (await window.electronAPI.getPrinters?.()) || [];
  // Same rule as the old VB app: the RP3200 is matched by name first.
  const found = list.find(p => /rp[-\s_]?3200/i.test(p.name))
    || list.find(p => THERMAL_NAME.test(p.name) && !VIRTUAL_NAME.test(p.name));
  if (!found) {
    throw new Error('Thermal printer not found. Install its driver in Windows (name should show in Printers & scanners).');
  }
  return found.name;
}

export async function printLoadingSlip(slip) {
  const html = await buildLoadingSlipHtml(slip);
  if (!window.electronAPI?.printHtml) throw new Error('Printing is only available in the desktop app.');
  const printerName = await findThermalPrinter();
  await window.electronAPI.printHtml({
    printerName,
    htmlContent: html,
    options: {
      copies: 1,
      jobName: `Loading Slip ${slip.dc_num || slip.dcNum || ''}`.trim(),
      marginMm: 2,
      pageSize: 'A4',
      sheetMm: SHEET_MM
    }
  });
}
