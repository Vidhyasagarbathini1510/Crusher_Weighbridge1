// One 80 mm (3 inch) thermal slip layout with a QR code underneath. It is used
// for the Loading Slip and is also offered as a template in Print Settings, so
// the same design can be chosen for Gate Pass (or any other slip).
import QRCode from 'qrcode';
import { getCompanyHeaderLines } from './rptPageHeader.js';

export const THERMAL_TEMPLATE_ID = 'THERMAL-80-SLIP';

// 80 mm roll, ~72 mm printable. Height is generous; thermal drivers cut at content.
export const THERMAL_SHEET_MM = { width: 80, height: 200 };

const esc = (v) => (v === null || v === undefined ? '' : String(v))
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Synchronous QR as inline SVG, so the template can be built like any other.
function qrSvg(text) {
  try {
    const qr = QRCode.create(String(text), { errorCorrectionLevel: 'M' });
    const n = qr.modules.size;
    const data = qr.modules.data;
    let path = '';
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (data[y * n + x]) path += `M${x} ${y}h1v1h-1z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" style="width:35mm;height:35mm;"><path d="${path}" fill="#000"/></svg>`;
  } catch (_) {
    return '';
  }
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * @param {object} slip  loading-slip or weighment fields (dc_num/dcNum, vehicle,
 *                       party, material, destination, payment, weight, gross,
 *                       tare, net, date, time, transporter, source)
 * @param {object} opts  { title }  heading, e.g. "LOADING SLIP" / "GATE PASS"
 */
export function buildThermalSlipHtml(slip = {}, { title } = {}) {
  const dc = slip.dc_num || slip.dcNum || '';
  const vehicle = slip.vehicle_no || slip.vehicle || '';
  const now = new Date();
  const date = slip.date || `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()}`;
  const time = slip.time || now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const category = slip.category || slip.printCategory;
  const heading = title
    || slip.slipTitle
    || (category === 'GATE_PASS' ? 'GATE PASS' : category === 'DC' ? 'DELIVERY CHALLAN' : 'WEIGHMENT SLIP');

  const kg = (v) => (v !== undefined && v !== null && v !== '' && v !== 'Pending' && !isNaN(Number(v)) ? `${Number(v).toLocaleString('en-IN')} kg` : '');

  const qr = qrSvg(['LS', dc, vehicle, slip.party || '', slip.material || ''].join('|'));

  const header = getCompanyHeaderLines().map((l, i) =>
    `<div style="text-align:center;${i === 0 ? 'font-size:15px;font-weight:bold;' : 'font-size:11px;'}">${esc(l)}</div>`).join('');

  const row = (label, value) => value ? `
    <tr><td style="width:24mm;padding:1px 0;">${label}</td><td style="font-weight:bold;padding:1px 0;">${esc(value)}</td></tr>` : '';

  return `<div style="width:72mm;margin:0 auto;font-family:Arial,sans-serif;font-size:12px;color:#000;">
    ${header}
    <hr style="border:0;border-top:1px solid #000;margin:4px 0;">
    <div style="text-align:center;font-size:14px;font-weight:bold;margin-bottom:3px;">${esc(heading)}</div>
    <table style="width:100%;border-collapse:collapse;">
      ${row('DC No', dc)}
      ${row('Party', slip.party || slip.contractor)}
      ${row('Vehicle', vehicle)}
      ${row('Material', slip.material)}
      ${row('Source', slip.source)}
      ${row('Destination', slip.destination)}
      ${row('Transporter', slip.transporter)}
      ${row('Weight', kg(slip.weight))}
      ${row('Gross', kg(slip.gross))}
      ${row('Tare', kg(slip.tare))}
      ${row('Nett', kg(slip.net))}
    </table>
    <div style="display:flex;justify-content:space-between;margin:4px 0;font-size:11px;"><span>${esc(date)}</span><span>${esc(time)}</span></div>
    <div style="text-align:center;margin-top:4px;">${qr}</div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Second thermal layout: boxed, with a solid title bar, dotted row separators
// and the weights set apart in their own block. Same 80 mm roll, same data.
// ---------------------------------------------------------------------------
export const THERMAL_NEAT_TEMPLATE_ID = 'THERMAL-80-NEAT';

export function buildThermalNeatSlipHtml(slip = {}, { title } = {}) {
  const dc = slip.dc_num || slip.dcNum || '';
  const vehicle = slip.vehicle_no || slip.vehicle || '';
  const now = new Date();
  const date = slip.date || `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()}`;
  const time = slip.time || now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const category = slip.category || slip.printCategory;
  const heading = title
    || slip.slipTitle
    || (category === 'GATE_PASS' ? 'GATE PASS' : category === 'DC' ? 'DELIVERY CHALLAN' : 'WEIGHMENT SLIP');

  const kg = (v) => (v !== undefined && v !== null && v !== '' && v !== 'Pending' && !isNaN(Number(v)) ? Number(v).toLocaleString('en-IN') : '');

  const qr = qrSvg(['LS', dc, vehicle, slip.party || '', slip.material || ''].join('|'));
  const lines = getCompanyHeaderLines();
  const header = lines.map((l, i) =>
    `<div style="text-align:center;${i === 0 ? 'font-size:16px;font-weight:800;letter-spacing:.5px;' : 'font-size:10.5px;'}">${esc(l)}</div>`).join('');

  const row = (label, value) => value ? `
    <div style="display:flex;justify-content:space-between;gap:6px;padding:3px 0;border-bottom:1px dotted #000;">
      <span style="font-size:11px;">${label}</span>
      <span style="font-size:12.5px;font-weight:800;text-align:right;">${esc(value)}</span>
    </div>` : '';

  const w = (label, value, big) => value ? `
    <div style="display:flex;justify-content:space-between;align-items:baseline;padding:${big ? '4px 0 1px' : '2px 0'};${big ? 'border-top:1.5px solid #000;margin-top:2px;' : ''}">
      <span style="font-size:${big ? 13 : 11.5}px;font-weight:${big ? 800 : 600};">${label}</span>
      <span style="font-size:${big ? 17 : 13}px;font-weight:800;">${value} <span style="font-size:10px;font-weight:600;">kg</span></span>
    </div>` : '';

  const weights = w('Gross', kg(slip.gross)) + w('Tare', kg(slip.tare)) + w('Nett', kg(slip.net), true) + w('Weight', kg(slip.weight));

  return `<div style="width:72mm;margin:0 auto;font-family:Arial,sans-serif;color:#000;border:1.5px solid #000;padding:2.5mm;box-sizing:border-box;">
    ${header}
    <div style="background:#000;color:#fff;text-align:center;font-size:14px;font-weight:800;letter-spacing:1.5px;padding:3px 0;margin:5px 0;-webkit-print-color-adjust:exact;print-color-adjust:exact;">${esc(heading)}</div>
    <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px;">
      <span><b>No:</b> ${esc(dc)}</span><span>${esc(date)} &nbsp; ${esc(time)}</span>
    </div>
    ${row('Vehicle', vehicle)}
    ${row('Party', slip.party || slip.contractor)}
    ${row('Material', slip.material)}
    ${row('Source', slip.source)}
    ${row('Destination', slip.destination)}
    ${row('Transporter', slip.transporter)}
    ${weights ? `<div style="border:1.5px solid #000;padding:2px 6px;margin-top:6px;">${weights}</div>` : ''}
    <div style="text-align:center;margin-top:7px;">${qr}</div>
    <div style="display:flex;justify-content:space-between;margin-top:10px;font-size:10px;">
      <span style="border-top:1px solid #000;padding-top:2px;width:30mm;text-align:center;">Operator</span>
      <span style="border-top:1px solid #000;padding-top:2px;width:30mm;text-align:center;">Driver</span>
    </div>
  </div>`;
}
