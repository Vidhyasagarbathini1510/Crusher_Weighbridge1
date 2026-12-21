import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import Loader from '../components/Loader.jsx';
import SearchableSelect from '../components/SearchableSelect.jsx';
import CameraManagement from './CameraManagement.jsx';
import {
  LANDSCAPE_MODES, getLandscapeMode, setLandscapeMode,
  PRINTER_TEMPLATES, getSelectedTemplate, setSelectedTemplate,
  getDcPrintTemplate, setDcPrintTemplate, getGatePassTemplate, setGatePassTemplate,
  generateSlipHtml, printTicket, getPrinterConfig, setPrinterConfig, getPaperForTemplate
} from '../utils/printHelper.js';
import { RPT_TEMPLATE_CATALOGUE } from '../utils/rptSlipTemplates.js';
import { getCompanyDetails, saveCompanyDetails } from '../utils/classicReportPrinter.js';
import {
  RPT_HEADER_MODES, getRptHeaderMode, setRptHeaderMode,
  getRptHeaderGap, setRptHeaderGap, getCompanyHeaderLines
} from '../utils/rptPageHeader.js';
import { useScale } from '../context/ScaleContext.jsx';
import { isThickFieldDesign, loadFieldDesign, saveFieldDesign } from '../utils/fieldDesign.js';
import { DATE_FORMAT_OPTIONS, getClockSettings, saveClockSettings } from '../utils/clockSettings.js';
import { VEHICLE_OPTION_MODES, getVehicleOptionMode, setVehicleOptionMode } from '../utils/vehicleFilterUtil.js';
import { SALES_SUMMARY_PRINT_MODES, getSalesSummaryPrintMode, setSalesSummaryPrintMode, getSalesDotMatrixPaperConfig, setSalesDotMatrixPaperConfig } from '../utils/salesSummaryPrinter.js';
import {
  DUPLICATE_BILL_MODES,
  PRINT_ONCE_MODES,
  getDuplicateBillsMode,
  setDuplicateBillsMode,
  getPrintOnceHideMode,
  setPrintOnceHideMode
} from '../utils/duplicateBillUtil.js';
import {
  getReportGstShortcutsSync,
  getReportGstShortcuts,
  setReportGstShortcuts
} from '../utils/reportGstUtil.js';


// Display names for the slip templates. The `id` is the value stored in
// localStorage and handed to generateSlipHtml/printTicket — it must stay
// exactly as it is. Only the wording shown to the operator lives here, so the
// picker reads as plain language instead of "IMAGE-4".
const TEMPLATE_CATALOGUE_RAW = [
  // The Crystal Reports designs come first — these are the layouts the site
  // already prints, so they are what an operator is normally looking for.
  ...RPT_TEMPLATE_CATALOGUE,
  { id: 'THERMAL-80-SLIP', name: 'Thermal Slip 80mm (with QR)', detail: 'Narrow 3-inch receipt slip with QR code — for thermal printers (Loading Slip / Gate Pass)', paper: '80mm' },
  { id: 'THERMAL-80-NEAT', name: 'Thermal Slip 80mm — Neat Boxed (with QR)', detail: 'Boxed 3-inch slip with title bar, dotted rows, weights block, QR and signature lines — for thermal printers', paper: '80mm' },
  { id: 'TEMPLATE 7 - AMR INFRA', name: 'AMR INFRA (A4 Dual Slip with CCTV Images)', detail: '2-Up A4 layout with vehicle CCTV camera snapshots', paper: 'A4' },
  { id: 'IMAGE-8', name: 'Delivery Challan Dual A5 (Photo Exact Match)', detail: 'Twin side-by-side Delivery Challan slips on A5 paper matching printed sample photo', paper: 'A5' },
  { id: 'IMAGE-9', name: 'IMAGE-9 (Weighment Slip 2-Up A5 Vertical Photo Match)', detail: 'Twin weighment slips vertically on A5 paper matching printed sample photo', paper: 'A5 P' },
  { id: 'RAW', name: 'Dot-Matrix Slip', detail: 'ESC/P text, 5in continuous form, auto form feed', paper: 'RAW' },
  { id: 'RAW_LARGE', name: 'Dot-Matrix Slip (Large Text)', detail: 'ESC/P text, enlarged font size for high visibility', paper: 'RAW' },
  { id: 'RAW_BOLD', name: 'Dot-Matrix Slip (Bold + Spaced)', detail: 'ESC/P text, slightly bold with extra line spacing for clean reading', paper: 'RAW' },
  { id: 'RAW_SPACED', name: 'Dot-Matrix Slip (Gross/Tare/Nett Spaced)', detail: 'Same ESC/P slip with a blank line between Gross, Tare and Nett', paper: 'RAW' }
];

const TEMPLATE_CATALOGUE = TEMPLATE_CATALOGUE_RAW;

const BAUD_RATES = ['110', '300', '1200', '2400', '4800', '9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'];

// Sample ticket used for every preview and for Test Print, so what the operator
// sees on screen is exactly what the test page prints.
const PREVIEW_TICKET = {
  dcNum: '270', vehicle: 'TN20DM3666', material: 'CRF SAND', party: 'SRI SRINIVASA', destination: 'CHENNAI',
  source: 'CRUSHER', gross: '59260', tare: '14900', net: '44360', qty: '44360', units_val: '44360',
  stationary: 'STN-1001', transporter: 'GSM INFRA', driver: 'ASHOK', gstin: '33AAAAA0000A1Z5',
  siteAddress: 'CHENNAI', billType: 'GST', date: '13-08-2026', time: '18:26', tareDate: '12-08-2026', tareTime: '17:57'
};

// Lets the browser actually paint before we hand control to a blocking call
// (a native confirm(), or an IPC round trip that stalls the main process while
// SQLite VACUUMs and rewrites the file). React commits state synchronously but
// the frame is only composited on the next tick — without this wait the button
// still reads "Clear Selected Table" for the whole operation, which looks like
// a frozen label. Two rAFs plus a macrotask guarantee one composited frame.
const waitForPaint = () => new Promise((resolve) => {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
});

// How long a Notice banner stays on screen before it dismisses itself.
const NOTICE_TIMEOUT_MS = 4000;

export default function Settings() {
  const { card, gross, isConnected } = useScale() || {};
  const [activeTab, setActiveTab] = useState('printer');
  const [msg, setMsg] = useState('');
  const [printCategory, setPrintCategory] = useState('PRINT'); // 'PRINT' | 'DC' | 'GATE_PASS'
  const [selectedTemplate, setSelectedTemplateState] = useState(getSelectedTemplate());
  const [dcPrintTemplate, setDcPrintTemplateState] = useState(getDcPrintTemplate());
  const [landscapeMode, setLandscapeModeState] = useState(getLandscapeMode());
  const [gatePassTemplate, setGatePassTemplateState] = useState(getGatePassTemplate());
  const [showFullPreviewModal, setShowFullPreviewModal] = useState(false);

  // Active template based on selected print category (Print, DC Print, Gate Pass)
  const activeCategoryTemplate =
    printCategory === 'DC' ? dcPrintTemplate :
    printCategory === 'GATE_PASS' ? gatePassTemplate :
    selectedTemplate;

  const handleTemplateChange = (newTpl) => {
    if (printCategory === 'DC') {
      setDcPrintTemplate(newTpl);
      setDcPrintTemplateState(newTpl);
      setMsg(`DC Print format updated to "${newTpl}"`);
    } else if (printCategory === 'GATE_PASS') {
      setGatePassTemplate(newTpl);
      setGatePassTemplateState(newTpl);
      setMsg(`Gate Pass format updated to "${newTpl}"`);
    } else {
      setSelectedTemplate(newTpl);
      setSelectedTemplateState(newTpl);
      setMsg(`Print format updated to "${newTpl}"`);
    }
    setTimeout(() => setMsg(''), 4000);
  };

  // Look up name, paper size and description for active category template
  const selectedTemplateInfo = TEMPLATE_CATALOGUE.find(t => t.id === activeCategoryTemplate) || null;
  const rptTemplates = TEMPLATE_CATALOGUE.filter(t => t.id.startsWith('RPT-'));
  const appTemplates = TEMPLATE_CATALOGUE.filter(t => !t.id.startsWith('RPT-'));
  const selectedPaper = getPaperForTemplate(activeCategoryTemplate);

  // Page header printed above the slip. Separate configuration per document type (Print Bill, DC Print, Gate Pass)
  const [printHeaderMode, setPrintHeaderModeState] = useState(getRptHeaderMode('PRINT'));
  const [dcHeaderMode, setDcHeaderModeState] = useState(getRptHeaderMode('DC'));
  const [gatePassHeaderMode, setGatePassHeaderModeState] = useState(getRptHeaderMode('GATE_PASS'));
  const [rptHeaderGap, setRptHeaderGapState] = useState(getRptHeaderGap());

  const activeHeaderMode =
    printCategory === 'DC' ? dcHeaderMode :
    printCategory === 'GATE_PASS' ? gatePassHeaderMode :
    printHeaderMode;

  const handleRptHeaderModeChange = (mode) => {
    if (printCategory === 'DC') {
      setRptHeaderMode(mode, 'DC');
      setDcHeaderModeState(mode);
    } else if (printCategory === 'GATE_PASS') {
      setRptHeaderMode(mode, 'GATE_PASS');
      setGatePassHeaderModeState(mode);
    } else {
      setRptHeaderMode(mode, 'PRINT');
      setPrintHeaderModeState(mode);
    }
    const catLabel = printCategory === 'DC' ? 'DC Print' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Print (Bill)';
    const modeLabel = RPT_HEADER_MODES.find(m => m.value === mode)?.label || mode;
    setMsg(`Page header for ${catLabel} updated to "${modeLabel}"`);
    setTimeout(() => setMsg(''), 3000);
  };

  const handleRptHeaderGapChange = (px) => {
    const value = Math.max(0, Number(px) || 0);
    setRptHeaderGap(value);
    setRptHeaderGapState(value);
  };
  const [printersList, setPrintersList] = useState([]);
  const [hardwarePrinterConfig, setHardwarePrinterConfig] = useState(getPrinterConfig());
  const [isPrinterSetupOpen, setIsPrinterSetupOpen] = useState(false);

  const activeCategoryPrinter =
    printCategory === 'DC' ? (hardwarePrinterConfig.dcPrinterName || hardwarePrinterConfig.printerName || 'Windows Default') :
    printCategory === 'GATE_PASS' ? (hardwarePrinterConfig.gatePassPrinterName || hardwarePrinterConfig.printerName || 'Windows Default') :
    (hardwarePrinterConfig.printerName || 'Windows Default');

  const activeCategoryMode =
    (activeCategoryTemplate && activeCategoryTemplate.startsWith('RPT-')) ? 'HTML_DRIVER' :
    printCategory === 'DC' ? (hardwarePrinterConfig.dcMode || 'HTML_DRIVER') :
    printCategory === 'GATE_PASS' ? (hardwarePrinterConfig.gatePassMode || 'HTML_DRIVER') :
    (hardwarePrinterConfig.mode || 'RAW_TEXT');

  const handleSaveHardwarePrinter = () => {
    setPrinterConfig(hardwarePrinterConfig);
    setMsg('Hardware Printer Settings saved successfully!');
    setIsPrinterSetupOpen(false);
  };

  // 1. Primary Scale Settings State
  const [commSettings, setCommSettings] = useState({
    scaleType: 'serial',
    scaleIp: '192.168.0.50',
    comPort: 'COM7',
    baudRate: '9600',
    company: 'Weitex'
  });

  // 2. Unmanned Scale Settings State
  const [unmannedSettings, setUnmannedSettings] = useState({
    scaleType: 'serial',
    scaleIp: '192.168.0.51',
    comPort: 'COM1',
    baudRate: '9600',
    company: 'Icom'
  });

  // Relay box (Arduino) port, used so RFID scans can switch the relay.
  // Empty = send through the Unmanned port as before.
  const [signalSettings, setSignalSettings] = useState({ enabled: false, comPort: '', baudRate: '9600', rfidMode: 'verify' });

  // 3. RFID Settings State
  const [rfidSettings, setRfidSettings] = useState({
    scaleType: 'serial',
    scaleIp: '192.168.0.52',
    comPort: 'COM1',
    baudRate: '9600',
    rfIdNo: 'RFID-01'
  });

  const [availablePorts, setAvailablePorts] = useState([]);

  // Server & Company Sync State
  const [syncSettings, setSyncSettings] = useState({
    companyId: '',
    masterSyncUrl: 'https://crusher.norissolutions.com/backend/api/weighbridge/pending',
    boulderSyncUrl: 'https://crusher.norissolutions.com/backend/api/weighbridge/boulders',
    salesSyncUrl: 'https://crusher.norissolutions.com/backend/api/weighbridge/sales',
    yardSyncUrl: 'https://crusher.norissolutions.com/backend/api/weighbridge/yard'
  });

  const [isCompanyIdSaved, setIsCompanyIdSaved] = useState(false);
  const [showUnlock, setShowUnlock] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');

  // Footer display visibility state ('show' | 'hide')
  const [footerVisibility, setFooterVisibility] = useState('show');

  // Which connections are switched on (Settings > Communication). All three are on until changed.
  const [enabledConns, setEnabledConns] = useState({ serial: true, unmanned: true, rfid: true });
  const [connStatus, setConnStatus] = useState({ unmanned: null, rfid: null });
  const connCount = Object.values(enabledConns).filter(Boolean).length;
  const connCol = connCount === 2 ? 'col-12 col-md-6' : 'col-12 col-md-4';
  useEffect(() => {
    const offStatus = window.electronAPI && window.electronAPI.onConnectionStatus
      ? window.electronAPI.onConnectionStatus((d) => {
          if (d && (d.device === 'unmanned' || d.device === 'rfid')) {
            setConnStatus(prev => ({ ...prev, [d.device]: d.disabled ? null : !!d.connected }));
          }
        })
      : null;
    // Footer Bar switched on automatically when Unmanned / RFID connects
    const onFooter = (e) => {
      if (e && e.detail && e.detail.visibility) setFooterVisibility(e.detail.visibility);
    };
    window.addEventListener('footer-visibility-changed', onFooter);
    return () => {
      if (offStatus) offStatus();
      window.removeEventListener('footer-visibility-changed', onFooter);
    };
  }, []);
  const toggleConn = async (key) => {
    const next = { ...enabledConns, [key]: !enabledConns[key] };
    setEnabledConns(next);
    try {
      await api.saveSetting(`conn_${key}_enabled`, next[key] ? 'true' : 'false');
    } catch (err) {
      setEnabledConns(enabledConns);
      setMsg(`Error saving connection selection: ${err.message}`);
    }
  };

  // Royalty Rates state
  const [govRoyaltyRate, setGovRoyaltyRate] = useState(localStorage.getItem('noris_royalty_gov_rate') || '0');
  const [genRoyaltyRate, setGenRoyaltyRate] = useState(localStorage.getItem('noris_royalty_gen_rate') || '0');

  const handleSaveRoyaltySettings = () => {
    localStorage.setItem('noris_royalty_gov_rate', govRoyaltyRate);
    localStorage.setItem('noris_royalty_gen_rate', genRoyaltyRate);
    setMsg('Royalty Rates saved successfully!');
  };

  // LAN Multi-PC Network Settings state
  const [netConfig, setNetConfig] = useState({
    mode: 'HOST',
    hostIp: '127.0.0.1',
    hostPort: 5000,
    localIps: [],
    serverRunning: false
  });
  const [netTestStatus, setNetTestStatus] = useState(null);

  // Vehicle Option Type Settings State
  const [vehicleOptionMode, setVehicleOptionModeState] = useState(VEHICLE_OPTION_MODES.STAY_ALL);

  useEffect(() => {
    getVehicleOptionMode().then(mode => {
      if (mode) setVehicleOptionModeState(mode);
    });
  }, []);

  const handleSaveVehicleOptionMode = async (mode) => {
    await setVehicleOptionMode(mode);
    setVehicleOptionModeState(mode);
    const labels = {
      [VEHICLE_OPTION_MODES.STAY_ALL]: 'Show All (Stay)',
      [VEHICLE_OPTION_MODES.HIDE_COMPLETED_EMPTY]: 'Hide Empty Completed',
      [VEHICLE_OPTION_MODES.QUARRY_STAY_OTHERS_HIDE]: 'Quarry/Own Stay, Others Hide'
    };
    setMsg(`Vehicle Option Type updated to "${labels[mode] || mode}"`);
  };

  // Duplicate Bills Feature State (SHOW / HIDE)
  const [duplicateBillsMode, setDuplicateBillsModeState] = useState(DUPLICATE_BILL_MODES.SHOW);

  // Print Once Hide State (STAY / HIDE)
  const [printOnceHideMode, setPrintOnceHideModeState] = useState(PRINT_ONCE_MODES.STAY);

  // F1 / F2 / F3 GST shortcuts in reports (off = all records)
  const [reportGstShortcuts, setReportGstShortcutsState] = useState(() => getReportGstShortcutsSync());

  useEffect(() => {
    getDuplicateBillsMode().then(mode => {
      if (mode) setDuplicateBillsModeState(mode);
    });
    getPrintOnceHideMode().then(mode => {
      if (mode) setPrintOnceHideModeState(mode);
    });
    getReportGstShortcuts().then(enabled => setReportGstShortcutsState(enabled));
  }, []);

  const handleSaveReportGstShortcuts = async (enabled) => {
    await setReportGstShortcuts(enabled);
    setReportGstShortcutsState(enabled);
    setMsg(enabled
      ? 'Report GST shortcuts ON: reports open with GST only. F1 = Non-GST, F2 = both, F3 = GST only.'
      : 'Report GST shortcuts OFF: normal reports, all GST & Non-GST records shown.');
    setTimeout(() => setMsg(''), 4000);
  };


  const handleSaveDuplicateBillsMode = async (mode) => {
    await setDuplicateBillsMode(mode);
    setDuplicateBillsModeState(mode);
    setMsg(`Duplicate Bills setting updated to "${mode === DUPLICATE_BILL_MODES.SHOW ? 'Show Duplicate Bills' : 'Hide Duplicate Bills'}".`);
    setTimeout(() => setMsg(''), 4000);
  };

  const handleSavePrintOnceHideMode = async (mode) => {
    await setPrintOnceHideMode(mode);
    setPrintOnceHideModeState(mode);
    setMsg(`Print Action setting updated to "${mode === PRINT_ONCE_MODES.HIDE ? 'Hide Print button once clicked' : 'Stay visible after click'}".`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Loading Slip Workflow State
  const [loadingSlipWorkflow, setLoadingSlipWorkflow] = useState(() => localStorage.getItem('noris_enable_loading_slip') === 'true');
  const [loadingSlipMenuMode, setLoadingSlipMenuMode] = useState(
    () => localStorage.getItem('noris_loading_slip_menu_mode') || (localStorage.getItem('noris_enable_loading_slip') === 'true' ? 'both' : 'vehicles')
  );
  const [loadingSlipCompletionMode, setLoadingSlipCompletionMode] = useState(
    () => localStorage.getItem('noris_loading_slip_completion_mode') || 'stay'
  );

  const handleSaveLoadingSlipMenuMode = (mode) => {
    localStorage.setItem('noris_loading_slip_menu_mode', mode);
    setLoadingSlipMenuMode(mode);
    const isSlipActive = mode === 'loading_slip' || mode === 'both';
    localStorage.setItem('noris_enable_loading_slip', isSlipActive ? 'true' : 'false');
    setLoadingSlipWorkflow(isSlipActive);
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { menuMode: mode, enabled: isSlipActive } }));
    const labels = {
      vehicles: 'Vehicles Only',
      loading_slip: 'Loading Slip Only',
      both: 'Both (Vehicles & Loading Slip)'
    };
    setMsg(`Display mode updated to "${labels[mode] || mode}".`);
    setTimeout(() => setMsg(''), 4000);
  };

  const handleSaveLoadingSlipWorkflow = (enabled) => {
    const newMode = enabled ? 'both' : 'vehicles';
    handleSaveLoadingSlipMenuMode(newMode);
  };

  const [slipMaterialEdit, setSlipMaterialEdit] = useState(
    () => localStorage.getItem('noris_loading_slip_material_edit') === 'true'
  );
  const handleSaveSlipMaterialEdit = (enabled) => {
    localStorage.setItem('noris_loading_slip_material_edit', enabled ? 'true' : 'false');
    setSlipMaterialEdit(enabled);
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { slipMaterialEdit: enabled } }));
    setMsg(`Loading slip material is now ${enabled ? 'editable' : 'locked (not editable)'} in Sales Weighment.`);
    setTimeout(() => setMsg(''), 4000);
  };

  const handleSaveLoadingSlipCompletionMode = (mode) => {
    localStorage.setItem('noris_loading_slip_completion_mode', mode);
    setLoadingSlipCompletionMode(mode);
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { completionMode: mode } }));
    setMsg(`Loading Slip Completion Action set to "${mode === 'delete' ? 'Delete after Weighment' : 'Stay after Weighment'}".`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Sales Weighment Units Screen Layout State ('compact' = New Type screen-fit without scroll, 'classic' = Old Design)
  const [clockCfg, setClockCfg] = useState(getClockSettings);
  const [boldFields, setBoldFields] = useState(isThickFieldDesign());
  useEffect(() => {
    const h = () => setBoldFields(isThickFieldDesign());
    window.addEventListener('field-design-changed', h);
    loadFieldDesign();
    return () => window.removeEventListener('field-design-changed', h);
  }, []);
  useEffect(() => {
    const h = () => setClockCfg({ ...getClockSettings() });
    window.addEventListener('clock-settings-changed', h);
    return () => window.removeEventListener('clock-settings-changed', h);
  }, []);
  const [salesLayoutDesign, setSalesLayoutDesign] = useState(
    () => localStorage.getItem('noris_sales_layout_design') || 'compact'
  );

  const handleSaveSalesLayoutDesign = (design) => {
    localStorage.setItem('noris_sales_layout_design', design);
    setSalesLayoutDesign(design);
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new CustomEvent('sales-layout-changed', { detail: { design } }));
    setMsg(`Sales Weighment layout updated to "${design === 'compact' ? 'New Design (Screen-Fit / No Scroll)' : 'Old Design (Classic / Standard)'}".`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Cash Party & Cash Default Options in Sales Weighment
  const [enableCashParties, setEnableCashParties] = useState(
    () => localStorage.getItem('noris_enable_cash_parties') === 'true'
  );

  const handleSaveEnableCashParties = async (enabled) => {
    localStorage.setItem('noris_enable_cash_parties', enabled ? 'true' : 'false');
    setEnableCashParties(enabled);
    if (api && api.saveSetting) {
      try {
        await api.saveSetting('enable_cash_parties', enabled ? 'true' : 'false');
      } catch (e) {
        console.warn('Error saving enable_cash_parties to db:', e);
      }
    }
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { enableCashParties: enabled } }));
    setMsg(`Cash Party & Cash default options in Sales Weighment are now ${enabled ? 'ENABLED (Visible in party list)' : 'DISABLED (Hidden)'}.`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Show / hide the Rate field in Payment Calculation for LOCAL SALE (shown by default)
  const [localSaleRate, setLocalSaleRate] = useState(
    () => localStorage.getItem('noris_rate_checkbox') === 'true'
  );

  const handleSaveLocalSaleRate = (enabled) => {
    localStorage.setItem('noris_rate_checkbox', enabled ? 'true' : 'false');
    setLocalSaleRate(enabled);
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { localSaleRate: enabled } }));
    setMsg(`Rate checkbox in Sales Weighment is now ${enabled ? 'ENABLED (tick to enter rate)' : 'DISABLED (rate always editable)'}.`);
    setTimeout(() => setMsg(''), 4000);
  };

  // GST highlight on the Sales Weighment Party field: 'off' | 'cash' | 'all'
  const [gstHighlightMode, setGstHighlightMode] = useState(
    () => localStorage.getItem('noris_gst_party_highlight') || 'all'
  );

  const handleSaveGstHighlightMode = (mode) => {
    localStorage.setItem('noris_gst_party_highlight', mode);
    setGstHighlightMode(mode);
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { gstHighlightMode: mode } }));
    const label = mode === 'off' ? 'OFF' : mode === 'all' ? 'ON for all GST parties' : 'ON for CASH / CASH PARTY only';
    setMsg(`GST party highlight is now ${label}.`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Boulders Report Lock: records hidden until filters are set and F1 is pressed
  const [bouldersReportLock, setBouldersReportLock] = useState(
    () => localStorage.getItem('noris_boulders_report_lock') === 'true'
  );

  const handleSaveBouldersReportLock = (enabled) => {
    localStorage.setItem('noris_boulders_report_lock', enabled ? 'true' : 'false');
    setBouldersReportLock(enabled);
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { bouldersReportLock: enabled } }));
    setMsg(`Boulders Report lock is now ${enabled ? 'ON (set filters, then press F1)' : 'OFF (normal report)'}.`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Show / hide "Sales Cash" in the Reports menu (shown by default)
  const [showSalesCashReport, setShowSalesCashReport] = useState(
    () => localStorage.getItem('noris_show_sales_cash_report') !== 'false'
  );

  const handleSaveShowSalesCashReport = (show) => {
    localStorage.setItem('noris_show_sales_cash_report', show ? 'true' : 'false');
    setShowSalesCashReport(show);
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { showSalesCashReport: show } }));
    setMsg(`Sales Cash report is now ${show ? 'SHOWN' : 'HIDDEN'} in the Reports menu.`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Auto-select Royalty Type = Government when a Stationary Number is entered (off by default)
  const [autoRoyaltyStationary, setAutoRoyaltyStationary] = useState(
    () => localStorage.getItem('noris_auto_royalty_by_stationary') === 'true'
  );

  const handleSaveAutoRoyaltyStationary = (enabled) => {
    localStorage.setItem('noris_auto_royalty_by_stationary', enabled ? 'true' : 'false');
    setAutoRoyaltyStationary(enabled);
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { autoRoyaltyStationary: enabled } }));
    setMsg(`Auto-select Royalty Type based on Stationary Number is now ${enabled ? 'ENABLED' : 'DISABLED'}.`);
    setTimeout(() => setMsg(''), 4000);
  };

  // DC Num/RST on Sales Weighment (Units): 'always' or 'after_save'
  const [dcDisplayMode, setDcDisplayMode] = useState(
    () => localStorage.getItem('noris_sales_dc_display_mode') || 'always'
  );

  const handleSaveDcDisplayMode = (mode) => {
    localStorage.setItem('noris_sales_dc_display_mode', mode);
    setDcDisplayMode(mode);
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { dcDisplayMode: mode } }));
    setMsg(`DC Number on Sales Weighment: ${mode === 'after_save' ? 'hidden until Save' : 'always shown'}.`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Show Gross / Tare date & time under the weights on Sales Weighment and Boulders
  const [showWeighTimes, setShowWeighTimes] = useState(
    () => localStorage.getItem('noris_sales_show_weigh_times') === 'true'
  );

  const handleSaveShowWeighTimes = (enabled) => {
    localStorage.setItem('noris_sales_show_weigh_times', enabled ? 'true' : 'false');
    setShowWeighTimes(enabled);
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { showWeighTimes: enabled } }));
    setMsg(`Gross / Tare times on Sales Weighment are now ${enabled ? 'SHOWN' : 'HIDDEN'}.`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Relay / signal (Arduino): turned on here, and the port choices then appear on
  // the Connection cards. Turning it off clears the saved relay port.
  const handleToggleRelay = async (enabled) => {
    setSignalSettings(prev => ({ ...prev, enabled, comPort: prev.comPort || '__RFID__' }));
    try {
      await api.saveSetting('relay_enabled', enabled ? 'true' : 'false');
      if (!enabled) await api.saveSetting('signalComPort', '');
    } catch (e) {
      console.error('[Settings] Could not save the relay switch:', e);
    }
    setMsg(enabled ? 'Relay / signal turned ON. Choose its port on the Connection cards.' : 'Relay / signal turned OFF.');
    setTimeout(() => setMsg(''), 4000);
  };

  // Boulders Weighment Screen Layout State ('compact' = New Type screen-fit without scroll, 'classic' = Old Design)
  const [bouldersLayoutDesign, setBouldersLayoutDesign] = useState(
    () => localStorage.getItem('noris_boulders_layout_design') || 'compact'
  );

  const handleSaveBouldersLayoutDesign = async (design) => {
    localStorage.setItem('noris_boulders_layout_design', design);
    setBouldersLayoutDesign(design);
    if (api && api.saveSetting) {
      try {
        await api.saveSetting('boulders_layout_design', design);
      } catch (e) {
        console.warn('Failed to save boulders_layout_design setting:', e);
      }
    }
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new CustomEvent('boulders-layout-changed', { detail: { design } }));
    setMsg(`Boulders Weighment layout updated to "${design === 'compact' ? 'New Design (Screen-Fit / No Scroll)' : 'Old Design (Classic / Standard)'}".`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Sales Summary Report Print Mode State ('NORMAL' or 'DOT_MATRIX')
  const [salesSummaryPrintMode, setSalesSummaryPrintModeState] = useState(
    () => getSalesSummaryPrintMode()
  );

  const handleSaveSalesSummaryPrintMode = (mode) => {
    setSalesSummaryPrintMode(mode);
    setSalesSummaryPrintModeState(mode);
    setMsg(`Reports Print Mode (all reports) updated to "${mode === SALES_SUMMARY_PRINT_MODES.DOT_MATRIX ? 'Dot Matrix Printer' : 'Normal Report (Standard A4)'}".`);
    setTimeout(() => setMsg(''), 4000);
  };

  // Continuous-form paper size for the Sales Summary dot-matrix print
  const [salesDmPaper, setSalesDmPaper] = useState(() => getSalesDotMatrixPaperConfig());

  const handleSalesDmPaperChange = (field, value) => {
    setSalesDotMatrixPaperConfig({ [field]: value });
    setSalesDmPaper(getSalesDotMatrixPaperConfig());
  };

  // DC Cyclic Sequence Settings State (e.g. 1 to 50, then restart at 1)
  const [dcCycleLimitEnabled, setDcCycleLimitEnabled] = useState(() => {
    return localStorage.getItem('noris_dc_cycle_limit_enabled') === 'true';
  });
  const [dcCycleLimitMax, setDcCycleLimitMax] = useState(() => {
    return localStorage.getItem('noris_dc_cycle_limit_max') || '50';
  });

  useEffect(() => {
    if (api && api.getSettings) {
      api.getSettings().then(s => {
        if (s) {
          if (s.dc_cycle_limit_enabled !== undefined) {
            const en = String(s.dc_cycle_limit_enabled).toLowerCase() === 'true' || s.dc_cycle_limit_enabled === '1' || s.dc_cycle_limit_enabled === true;
            setDcCycleLimitEnabled(en);
            localStorage.setItem('noris_dc_cycle_limit_enabled', en ? 'true' : 'false');
          }
          if (s.dc_cycle_limit_max !== undefined) {
            const m = String(s.dc_cycle_limit_max || '50');
            setDcCycleLimitMax(m);
            localStorage.setItem('noris_dc_cycle_limit_max', m);
          }
          if (s.boulders_layout_design) {
            setBouldersLayoutDesign(s.boulders_layout_design);
            localStorage.setItem('noris_boulders_layout_design', s.boulders_layout_design);
          }
          if (s.card_scan_cooldown_enabled !== undefined) {
            const en = String(s.card_scan_cooldown_enabled).toLowerCase() === 'true' || s.card_scan_cooldown_enabled === true;
            setCardCooldownEnabled(en);
            localStorage.setItem('noris_card_cooldown_enabled', en ? 'true' : 'false');
          }
          if (s.card_scan_cooldown_minutes !== undefined) {
            const mins = String(s.card_scan_cooldown_minutes || '15');
            setCardCooldownMinutes(mins);
            localStorage.setItem('noris_card_cooldown_minutes', mins);
          }
          if (s.boulder_auto_min_gross !== undefined && s.boulder_auto_min_gross !== '') {
            setAutoMinGross(String(s.boulder_auto_min_gross));
          }
          if (s.enable_cash_parties !== undefined) {
            const en = String(s.enable_cash_parties).toLowerCase() === 'true' || s.enable_cash_parties === '1' || s.enable_cash_parties === true;
            setEnableCashParties(en);
            localStorage.setItem('noris_enable_cash_parties', en ? 'true' : 'false');
          }
        }
      }).catch(() => {});
    }
  }, []);

  // Card Scan Cooldown Settings State (e.g. 15 minutes cooldown for Unmanned & RFID)
  const [cardCooldownEnabled, setCardCooldownEnabled] = useState(() => {
    return localStorage.getItem('noris_card_cooldown_enabled') !== 'false';
  });
  const [cardCooldownMinutes, setCardCooldownMinutes] = useState(() => {
    return localStorage.getItem('noris_card_cooldown_minutes') || '15';
  });

  const handleSaveCardCooldown = async (enabledVal, minutesVal) => {
    const isEn = enabledVal !== undefined ? enabledVal : cardCooldownEnabled;
    const mins = minutesVal !== undefined ? Math.max(1, parseInt(minutesVal, 10) || 15) : Math.max(1, parseInt(cardCooldownMinutes, 10) || 15);

    setCardCooldownEnabled(isEn);
    setCardCooldownMinutes(String(mins));
    localStorage.setItem('noris_card_cooldown_enabled', isEn ? 'true' : 'false');
    localStorage.setItem('noris_card_cooldown_minutes', String(mins));

    try {
      if (api && api.saveSetting) {
        await api.saveSetting('card_scan_cooldown_enabled', isEn ? 'true' : 'false');
        await api.saveSetting('card_scan_cooldown_minutes', String(mins));
      }
      setMsg(isEn
        ? `✔ Card Scan Cooldown active: Once scanned, the same card cannot be scanned again for ${mins} minute(s).`
        : `✔ Card Scan Cooldown disabled: Cards can be scanned repeatedly without timer restriction.`
      );
    } catch (err) {
      console.error('Error saving card cooldown setting:', err);
      setMsg(`Error saving card cooldown setting: ${err.message}`);
    }
    setTimeout(() => setMsg(''), 4000);
  };

  // RFID Boulders auto-weigh: minimum gross (kg) before a record is submitted. Stored in the DB.
  const AUTO_GROSS_PRESETS = ['20000', '30000', '35000', '40000', '45000', '50000'];
  const [autoMinGross, setAutoMinGross] = useState('40000');
  const [autoGrossCustom, setAutoGrossCustom] = useState(false);
  const saveAutoMinGross = async (val) => {
    const kg = Math.max(1, parseInt(val, 10) || 40000);
    setAutoMinGross(String(kg));
    try {
      await api.saveSetting('boulder_auto_min_gross', String(kg));
      setMsg(`✔ RFID auto-weigh: records are submitted only when gross is above ${kg} kg.`);
    } catch (err) {
      setMsg(`Error saving auto-weigh minimum: ${err.message}`);
    }
    setTimeout(() => setMsg(''), 4000);
  };

  const handleClearCardCooldownCache = async () => {
    try {
      if (api && api.clearCardCooldownCache) {
        await api.clearCardCooldownCache();
      }
      setMsg('✔ Card Scan Cooldown Cache cleared successfully! All cards can be scanned immediately.');
    } catch (err) {
      setMsg(`Error clearing cooldown cache: ${err.message}`);
    }
    setTimeout(() => setMsg(''), 4000);
  };

  const handleSaveDcCycleLimit = async (enabledVal, maxVal) => {
    const isEn = enabledVal !== undefined ? enabledVal : dcCycleLimitEnabled;
    const maxNum = maxVal !== undefined ? Math.max(1, parseInt(maxVal, 10) || 50) : Math.max(1, parseInt(dcCycleLimitMax, 10) || 50);

    setDcCycleLimitEnabled(isEn);
    setDcCycleLimitMax(String(maxNum));
    localStorage.setItem('noris_dc_cycle_limit_enabled', isEn ? 'true' : 'false');
    localStorage.setItem('noris_dc_cycle_limit_max', String(maxNum));

    try {
      if (api && api.saveSetting) {
        await api.saveSetting('dc_cycle_limit_enabled', isEn ? 'true' : 'false');
        await api.saveSetting('dc_cycle_limit_max', String(maxNum));
      }
      setMsg(isEn 
        ? `✔ DC Number Cycle Limit enabled: Sequence will count up to ${maxNum} and then restart from 1.`
        : `✔ Continuous DC Number Sequence restored (Cycle Limit Disabled).`
      );
    } catch (err) {
      console.error('Error saving DC cycle limit:', err);
      setMsg(`Error saving DC cycle limit: ${err.message}`);
    }
  };

  // Boulders Manual Weight Entry Mode State & Password Protection (Noris@123)
  const [bouldersManualEntry, setBouldersManualEntry] = useState(() => {
    return localStorage.getItem('noris_boulders_manual_entry') === 'true';
  });
  const [showBouldersPasswordModal, setShowBouldersPasswordModal] = useState(false);
  const [bouldersTargetState, setBouldersTargetState] = useState(false);
  const [bouldersPasswordInput, setBouldersPasswordInput] = useState('');
  const [bouldersPasswordError, setBouldersPasswordError] = useState('');
  const [showBouldersPasswordText, setShowBouldersPasswordText] = useState(false);

  useEffect(() => {
    if (api.getSettings) {
      api.getSettings().then((s) => {
        if (s && s.boulders_manual_entry !== undefined) {
          const val = s.boulders_manual_entry === 'true' || s.boulders_manual_entry === true;
          setBouldersManualEntry(val);
          localStorage.setItem('noris_boulders_manual_entry', val ? 'true' : 'false');
        }
      }).catch(err => console.error('[Settings] Error loading boulders manual setting:', err));
    }
  }, []);

  const handleRequestBouldersManualToggle = (targetVal) => {
    setBouldersTargetState(targetVal);
    setBouldersPasswordInput('');
    setBouldersPasswordError('');
    setShowBouldersPasswordText(false);
    setShowBouldersPasswordModal(true);
  };

  const handleConfirmBouldersPassword = async () => {
    if (bouldersPasswordInput === 'Noris@123') {
      const newVal = bouldersTargetState;
      setBouldersManualEntry(newVal);
      localStorage.setItem('noris_boulders_manual_entry', newVal ? 'true' : 'false');
      try {
        if (api.saveSetting) {
          await api.saveSetting('boulders_manual_entry', newVal ? 'true' : 'false');
        }
      } catch (e) {
        console.error('Error saving boulders manual entry setting:', e);
      }
      window.dispatchEvent(new Event('storage'));
      window.dispatchEvent(new CustomEvent('boulders-manual-entry-changed', { detail: { enabled: newVal } }));
      setShowBouldersPasswordModal(false);
      setBouldersPasswordInput('');
      setBouldersPasswordError('');
      setMsg(`Boulders Manual Weight Entry mode ${newVal ? 'ENABLED' : 'DISABLED'} successfully.`);
      setTimeout(() => setMsg(''), 4000);
    } else {
      setBouldersPasswordError('Incorrect password! Access denied.');
    }
  };

  useEffect(() => {
    if (window.electronAPI && window.electronAPI.getNetworkConfig) {
      window.electronAPI.getNetworkConfig().then((cfg) => {
        if (cfg) {
          setNetConfig(cfg);
        }
      }).catch(err => console.error('[Settings] Error fetching network config:', err));
    }
  }, []);

  const handleSaveNetworkConfig = async () => {
    try {
      if (window.electronAPI && window.electronAPI.saveNetworkConfig) {
        const saved = await window.electronAPI.saveNetworkConfig({
          mode: netConfig.mode,
          hostIp: netConfig.hostIp,
          hostPort: netConfig.hostPort
        });
        setNetConfig(prev => ({ ...prev, ...saved }));
        setMsg(`Network configuration saved! App set to ${saved.mode} mode.`);
      }
    } catch (err) {
      setMsg(`Error saving network settings: ${err.message}`);
    }
  };

  const handleTestNetworkConnection = async () => {
    setNetTestStatus({ testing: true, success: false, msg: 'Testing connection to Host PC...' });
    try {
      if (window.electronAPI && window.electronAPI.testHostConnection) {
        const res = await window.electronAPI.testHostConnection({
          hostIp: netConfig.hostIp,
          hostPort: netConfig.hostPort
        });
        if (res.success) {
          setNetTestStatus({
            testing: false,
            success: true,
            msg: `Connected successfully to Host PC (${netConfig.hostIp}:${netConfig.hostPort})!`
          });
        } else {
          setNetTestStatus({
            testing: false,
            success: false,
            msg: `Connection Failed: ${res.error}`
          });
        }
      }
    } catch (err) {
      setNetTestStatus({ testing: false, success: false, msg: `Error testing connection: ${err.message}` });
    }
  };

  // Guards against a second port scan starting while the previous one is still
  // running. Without it, a burst of queued timers (for example after a modal
  // dialog has blocked the UI thread) fires several scans back to back.
  const portScanInFlight = useRef(false);

  const refreshSerialPorts = () => {
    if (window.electronAPI && window.electronAPI.listSerialPorts) {
      if (portScanInFlight.current) return;
      portScanInFlight.current = true;
      window.electronAPI.listSerialPorts()
        .then((ports) => {
          if (ports && Array.isArray(ports)) {
            setAvailablePorts(ports);
          } else {
            setAvailablePorts([]);
          }
        })
        .catch(err => {
          console.error('[Settings] Error listing serial ports:', err);
          setAvailablePorts([]);
        })
        .finally(() => { portScanInFlight.current = false; });
    }
  };

  // Only scan serial ports while the Communication tab is on screen — it is the
  // only tab with port dropdowns. Scanning while the operator is on Clearing or
  // Camera IP Settings just loads the main process for nothing.
  useEffect(() => {
    if (activeTab !== 'comm') return;
    refreshSerialPorts();
    const portsInterval = setInterval(refreshSerialPorts, 3000);
    return () => clearInterval(portsInterval);
  }, [activeTab]);

  useEffect(() => {
    if (window.electronAPI && window.electronAPI.getPrinters) {
      window.electronAPI.getPrinters().then((printers) => {
        if (printers && Array.isArray(printers)) {
          setPrintersList(printers);
        }
      }).catch(err => console.error('[Settings] Error fetching printers:', err));
    }

    api.settings().then((s) => {
      if (s) {
        setIsCompanyIdSaved(!!s.company_id);
        setSyncSettings({
          companyId: s.company_id || '',
          masterSyncUrl: s.master_sync_url || 'https://crusher.norissolutions.com/backend/api/weighbridge/pending',
          boulderSyncUrl: s.boulder_sync_url || 'https://crusher.norissolutions.com/backend/api/weighbridge/boulders',
          salesSyncUrl: s.sales_sync_url || 'https://crusher.norissolutions.com/backend/api/weighbridge/sales',
          yardSyncUrl: s.yard_sync_url || 'https://crusher.norissolutions.com/backend/api/weighbridge/yard',
          secondWeighmentSyncUrl: s.second_weighment_sync_url || 'https://crusher.norissolutions.com/backend/api/weighbridge/second-weighment'
        });

        const activePort = s.comPort || 'COM7';
        setCommSettings({
          scaleType: s.scaleType || 'serial',
          scaleIp: s.scaleIp || '192.168.0.50',
          comPort: activePort,
          baudRate: s.baudRate || '9600',
          company: s.protocol || 'Weitex'
        });

        setUnmannedSettings({
          scaleType: s.unmannedScaleType || 'serial',
          scaleIp: s.unmannedScaleIp || '192.168.0.51',
          comPort: s.unmannedComPort || 'COM1',
          baudRate: s.unmannedBaudRate || '9600',
          company: s.unmannedProtocol || 'Icom'
        });

        setSignalSettings({
          enabled: s.relay_enabled === 'true' || (s.relay_enabled === undefined && !!s.signalComPort),
          comPort: s.signalComPort || '',
          baudRate: s.signalBaudRate || '9600',
          rfidMode: s.rfidSignalMode === 'immediate' ? 'immediate' : 'verify'
        });

        setRfidSettings({
          scaleType: s.rfidScaleType || 'serial',
          scaleIp: s.rfidScaleIp || '192.168.0.52',
          comPort: s.rfidComPort || 'COM1',
          baudRate: s.rfidBaudRate || '9600',
          rfIdNo: s.rfIdNo || 'RFID-01'
        });

        if (s.footer_visibility) {
          setFooterVisibility(s.footer_visibility);
        }
        setEnabledConns({
          serial: s.conn_serial_enabled !== 'false',
          unmanned: s.conn_unmanned_enabled !== 'false',
          rfid: s.conn_rfid_enabled !== 'false'
        });


      }
    }).catch(err => console.error('[Settings] Error fetching settings:', err));
  }, []);

  const handleSaveSerialSettings = async () => {
    try {
      await api.saveSetting('scaleType', commSettings.scaleType);
      await api.saveSetting('scaleIp', commSettings.scaleIp);
      await api.saveSetting('comPort', commSettings.comPort);
      await api.saveSetting('baudRate', commSettings.baudRate);
      await api.saveSetting('protocol', commSettings.company);
      setMsg(`Primary Scale settings saved: Connection type is ${commSettings.scaleType.toUpperCase()}`);
    } catch (e) {
      setMsg('Error saving serial settings: ' + e.message);
    }
  };

  const handleSaveUnmannedSettings = async () => {
    try {
      await api.saveSetting('unmannedScaleType', unmannedSettings.scaleType);
      await api.saveSetting('unmannedScaleIp', unmannedSettings.scaleIp);
      await api.saveSetting('unmannedComPort', unmannedSettings.comPort);
      await api.saveSetting('unmannedBaudRate', unmannedSettings.baudRate);
      await api.saveSetting('unmannedProtocol', unmannedSettings.company);
      await api.saveSetting('signalComPort', signalSettings.enabled ? signalSettings.comPort : '');
      await api.saveSetting('signalBaudRate', signalSettings.baudRate);
      setMsg(`Unmanned Scale settings saved: Connection type is ${unmannedSettings.scaleType.toUpperCase()}` +
        (signalSettings.enabled && signalSettings.comPort ? `, relay on ${signalSettings.comPort}` : ''));
    } catch (e) {
      setMsg('Error saving unmanned settings: ' + e.message);
    }
  };

  const handleSaveRfidSettings = async () => {
    try {
      await api.saveSetting('rfidScaleType', rfidSettings.scaleType);
      await api.saveSetting('rfidScaleIp', rfidSettings.scaleIp);
      await api.saveSetting('rfidComPort', rfidSettings.comPort);
      await api.saveSetting('rfidBaudRate', rfidSettings.baudRate);
      await api.saveSetting('rfid_com_port', rfidSettings.comPort);
      await api.saveSetting('rfid_baud_rate', rfidSettings.baudRate);
      await api.saveSetting('rfIdNo', rfidSettings.rfIdNo);
      await api.saveSetting('rfidSignalMode', signalSettings.rfidMode);
      await api.saveSetting('signalComPort', signalSettings.enabled ? signalSettings.comPort : '');
      await api.saveSetting('signalBaudRate', signalSettings.baudRate);
      setMsg(`RFID settings saved: Port ${rfidSettings.comPort} (${rfidSettings.baudRate} baud)` +
        (signalSettings.enabled && signalSettings.comPort ? `, relay on ${signalSettings.comPort}` : ''));
    } catch (e) {
      setMsg('Error saving RFID settings: ' + e.message);
    }
  };

  const handleSaveSyncSettings = async () => {
    try {
      await api.saveSetting('company_id', syncSettings.companyId);
      await api.saveSetting('master_sync_url', syncSettings.masterSyncUrl);
      await api.saveSetting('boulder_sync_url', syncSettings.boulderSyncUrl);
      await api.saveSetting('sales_sync_url', syncSettings.salesSyncUrl);
      await api.saveSetting('yard_sync_url', syncSettings.yardSyncUrl);
      await api.saveSetting('second_weighment_sync_url', syncSettings.secondWeighmentSyncUrl);
      setMsg(`Server & Sync settings updated! Company ID: ${syncSettings.companyId}`);
      if (syncSettings.companyId) {
        setIsCompanyIdSaved(true);
      }
    } catch (e) {
      setMsg('Error saving sync settings: ' + e.message);
    }
  };

  const handleSaveFooterSetting = async () => {
    try {
      await api.saveSetting('footer_visibility', footerVisibility);
      window.dispatchEvent(new CustomEvent('footer-visibility-changed', {
        detail: { visibility: footerVisibility }
      }));
      setMsg(`Footer display setting saved: ${footerVisibility === 'hide' ? 'Hidden' : 'Shown'}`);
    } catch (e) {
      setMsg('Error saving footer display setting: ' + e.message);
    }
  };

  // Pull Synced Data & Module Mode card — owner password gated, same check as the
  // Cloud Sync unlock. Module mode decides which of Boulders / Sales the navbar shows.
  const [pullUnlocked, setPullUnlocked] = useState(false);
  const [pullPassword, setPullPassword] = useState('');
  const [pullBusy, setPullBusy] = useState(false);
  const [pullResult, setPullResult] = useState('');
  const [moduleMode, setModuleMode] = useState(() => localStorage.getItem('noris_module_mode') || 'both');

  const handleUnlockPullCard = async () => {
    if (!pullPassword) {
      setMsg('⚠️ Please enter the Software Owner Password.');
      return;
    }
    let authorised = false;
    try {
      if (window.electronAPI && window.electronAPI.verifyOwnerPassword) {
        authorised = await window.electronAPI.verifyOwnerPassword(pullPassword);
      } else {
        setMsg('⚠️ Owner verification is unavailable outside the desktop app.');
        return;
      }
    } catch (e) {
      setMsg('⚠️ Could not verify the owner password: ' + e.message);
      return;
    }
    setPullPassword('');
    if (!authorised) {
      setMsg('⚠️ Incorrect Software Owner Password. Unauthorized action!');
      return;
    }
    setPullUnlocked(true);
  };

  const handleModuleModeChange = (mode) => {
    setModuleMode(mode);
    localStorage.setItem('noris_module_mode', mode);
    window.dispatchEvent(new CustomEvent('workflow-setting-changed', { detail: { moduleMode: mode } }));
    const label = mode === 'boulders' ? 'Boulders only' : mode === 'sales' ? 'Sales only' : 'Boulders & Sales';
    setMsg(`Navbar module mode set to ${label}.`);
  };

  const handlePullSyncedData = async () => {
    setPullBusy(true);
    setPullResult('');
    try {
      const res = await api.pullSyncedMasterData();
      if (res && res.success) {
        const c = res.counts || {};
        setPullResult(res.message ||
          `✅ Pulled: ${c.debitors || 0} parties, ${c.materials || 0} materials, ${c.destinations || 0} destinations, ` +
          `${c.transporters || 0} transporters, ${c.contractors || 0} contractors, ${c.contractor_materials || 0} contractor materials, ` +
          `${c.sources || 0} sources, ${c.drivers || 0} drivers`);
      } else {
        setPullResult(`⚠️ Pull failed: ${res ? res.error : 'No response'}`);
      }
    } catch (e) {
      setPullResult(`⚠️ Pull failed: ${e.message}`);
    } finally {
      setPullBusy(false);
    }
  };

  // Re-opens the Cloud Sync form after it has been locked. Gated by the SOFTWARE
  // OWNER password — deliberately not the site admin password used elsewhere in
  // Settings, so a customer's admin cannot re-point this machine to another
  // tenant. The password is verified in the main process (see main.js), so no
  // hash or secret is present in this bundle. Saved values are kept, so the form
  // reappears pre-filled — pressing Save locks it again.
  const handleUnlockSyncSettings = async () => {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    if (!unlockPassword) {
      setMsg('⚠️ Please enter the Software Owner Password to unlock the configuration.');
      return;
    }

    let authorised = false;
    try {
      if (window.electronAPI && window.electronAPI.verifyOwnerPassword) {
        authorised = await window.electronAPI.verifyOwnerPassword(unlockPassword);
      } else {
        setMsg('⚠️ Owner verification is unavailable outside the desktop app.');
        return;
      }
    } catch (e) {
      setMsg('⚠️ Could not verify the owner password: ' + e.message);
      return;
    }

    if (!authorised) {
      setMsg('⚠️ Incorrect Software Owner Password. Unauthorized action!');
      setUnlockPassword('');
      return;
    }

    setIsCompanyIdSaved(false);
    setShowUnlock(false);
    setUnlockPassword('');
    setMsg('Cloud Sync configuration unlocked — edit the values, then press Save to lock it again.');
  };

  // 2. Printer Settings State
  const [printerSettings, setPrinterSettings] = useState({
    printerName: 'POS-80 Thermal Printer',
    copies: '2',
    slipHeader: 'NORIS WEIGHBRIDGE SYSTEM',
    slipFooter: 'Thank you! Drive Safely.'
  });

  // 3. Address Settings State. Seeded from whatever the report masthead is
  // currently using, so opening the tab shows what actually prints.
  const [addressSettings, setAddressSettings] = useState(() => ({
    ...getCompanyDetails(),
    phone: '+91 98765 43210',
    gstin: '37AAAAA0000A1Z5'
  }));
  const [addressSaved, setAddressSaved] = useState(false);

  const handleSaveAddress = () => {
    saveCompanyDetails({
      companyName: addressSettings.companyName || '',
      address1: addressSettings.address1 || '',
      address2: addressSettings.address2 || '',
      pageFormat: addressSettings.pageFormat || ''
    });
    setAddressSaved(true);
    setTimeout(() => setAddressSaved(false), 2500);
  };

  // 4. RFID Cards State (Tab: RF IDs Adding)
  const [rfidForm, setRfidForm] = useState({
    cardNumber: '',
    vehicle: '',
    material: 'BOULDERS',
    contractor: ''
  });
  const [rfidList, setRfidList] = useState([]);
  const [contractorsList, setContractorsList] = useState([]);

  // 5. Transporter Vehicles State
  const [transporterForm, setTransporterForm] = useState({ transporter: '', vehicleNo: '', capacity: '' });
  const [transporterList, setTransporterList] = useState([]);
  const [transportersMasterList, setTransportersMasterList] = useState([]);
  const [vehiclesMasterList, setVehiclesMasterList] = useState([]);

  // 6. Get Old DC State
  const [searchDc, setSearchDc] = useState('');
  const [oldDcResult, setOldDcResult] = useState(null);

  // 7. Clearing Tab States
  const [clearTableSelected, setClearTableSelected] = useState('boulders');
  const [clearAdminPassword, setClearAdminPassword] = useState('');
  const [deleteBouldersPretare, setDeleteBouldersPretare] = useState('NO');
  const [deleteSalesPretare, setDeleteSalesPretare] = useState('NO');
  const [isClearing, setIsClearing] = useState(false);
  const [isPurgingPreTare, setIsPurgingPreTare] = useState(false);

  // Auto Data Cleanup & Retention States
  const [autoCleanupEnabled, setAutoCleanupEnabled] = useState(true);
  const [autoCleanupDays, setAutoCleanupDays] = useState(1);
  const [autoCleanupTables, setAutoCleanupTables] = useState('all');
  const [lastCleanupInfo, setLastCleanupInfo] = useState(null);
  const [isPurgingManual, setIsPurgingManual] = useState(false);
  const [cleanupStatusText, setCleanupStatusText] = useState('Idle (Protected)');

  // Critical Database Safety & Backup State
  const [backupStatus, setBackupStatus] = useState(null);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isVerifyingDb, setIsVerifyingDb] = useState(false);

  const refreshBackupStatus = async () => {
    try {
      if (api && api.getBackupStatus) {
        const status = await api.getBackupStatus();
        if (status) setBackupStatus(status);
      }
    } catch (e) {
      console.error('[Settings] Error fetching backup status:', e);
    }
  };

  useEffect(() => {
    if (activeTab === 'clearing' && window.electronAPI && window.electronAPI.getCleanupConfig) {
      window.electronAPI.getCleanupConfig().then(cfg => {
        if (cfg) {
          setAutoCleanupEnabled(cfg.enabled !== false);
          setAutoCleanupDays(cfg.days || 1);
          setAutoCleanupTables(cfg.tables || 'all');
          setLastCleanupInfo({
            lastRun: cfg.lastRun,
            lastResult: cfg.lastResult
          });
        }
      }).catch(() => {});
      refreshBackupStatus();
    }
  }, [activeTab]);

  const handleCreateManualBackup = async () => {
    if (isBackingUp) return;
    setIsBackingUp(true);
    setMsg('Creating verified database backup, please wait...');
    try {
      await waitForPaint();
      if (api && api.createBackup) {
        const res = await api.createBackup('manual_settings_trigger');
        if (res && res.success) {
          setMsg(`✔ Verified backup created successfully! Saved: ${res.dailyBackup || res.backupName || 'Daily & Slot Backups'}`);
          await refreshBackupStatus();
        } else {
          setMsg(`Failed to create backup: ${res?.error || 'Unknown error'}`);
        }
      }
    } catch (err) {
      setMsg(`Error creating backup: ${err.message}`);
    } finally {
      setIsBackingUp(false);
    }
  };

  const handleVerifyDatabaseIntegrity = async () => {
    if (isVerifyingDb) return;
    setIsVerifyingDb(true);
    setMsg('Running deep SQLite PRAGMA integrity check, please wait...');
    try {
      await waitForPaint();
      if (api && api.verifyDatabaseIntegrity) {
        const res = await api.verifyDatabaseIntegrity();
        if (res && res.ok) {
          setMsg(`✔ Database Integrity Verified: 100% HEALTHY (${res.details})`);
          await refreshBackupStatus();
        } else {
          setMsg(`⚠️ Database Check Notice: ${res?.error || res?.details || 'Integrity check failed'}`);
        }
      }
    } catch (err) {
      setMsg(`Error verifying database: ${err.message}`);
    } finally {
      setIsVerifyingDb(false);
    }
  };

  const handleOpenBackupFolder = async () => {
    try {
      if (api && api.openBackupFolder) {
        const res = await api.openBackupFolder();
        if (res && res.success) {
          setMsg(`Opened backup folder: ${res.path}`);
        } else {
          setMsg(`Notice: ${res?.error || 'Could not open folder automatically'}`);
        }
      }
    } catch (e) {
      setMsg(`Error opening folder: ${e.message}`);
    }
  };

  const handleSaveAutoCleanupPolicy = async (e) => {
    if (e) e.preventDefault();
    try {
      if (window.electronAPI && window.electronAPI.setCleanupConfig) {
        const res = await window.electronAPI.setCleanupConfig({
          enabled: autoCleanupEnabled,
          days: Number(autoCleanupDays) || 1,
          tables: autoCleanupTables
        });
        if (res && res.success) {
          setMsg(`Auto-Cleanup Policy saved: ${autoCleanupEnabled ? `Enabled (${autoCleanupDays} Day(s) retention)` : 'Disabled'}`);
        }
      }
    } catch (err) {
      setMsg('Error saving auto cleanup policy: ' + err.message);
    }
  };

  const handleManualPurgeNow = async () => {
    if (isPurgingManual) return;
    setIsPurgingManual(true);
    setCleanupStatusText('Cleaning synchronized records older than retention period...');
    setMsg('Purging records older than retention period, please wait...');
    try {
      await waitForPaint();
      if (window.electronAPI && window.electronAPI.purgeOldRecords) {
        const res = await window.electronAPI.purgeOldRecords({
          days: Number(autoCleanupDays) || 1,
          tables: autoCleanupTables
        });
        if (res && res.success) {
          setLastCleanupInfo({
            lastRun: res.timestamp,
            lastResult: res
          });
          setCleanupStatusText(`Completed: ${res.totalDeleted} records purged, ${res.reclaimedFormatted} reclaimed.`);
          setMsg(`Success: ${res.totalDeleted} synchronized records purged. Reclaimed ${res.reclaimedFormatted} storage.`);
        } else {
          setMsg('Cleanup notice: ' + (res?.error || 'Failed to complete cleanup'));
          setCleanupStatusText('Idle (Notice: ' + (res?.error || 'No records affected') + ')');
        }
      }
    } catch (err) {
      setMsg('Error during manual cleanup: ' + err.message);
      setCleanupStatusText('Error: ' + err.message);
    } finally {
      setIsPurgingManual(false);
    }
  };

  // Auto-dismiss the Notice banner.
  const busy = isClearing || isPurgingPreTare || isPurgingManual || isBackingUp || isVerifyingDb;
  useEffect(() => {
    if (!msg || busy) return undefined;
    const timer = setTimeout(() => setMsg(''), NOTICE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [msg, busy]);

  const handleClearSelectedTable = async (e) => {
    if (e) e.preventDefault();
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    if (isClearing) return;
    if (!clearAdminPassword) {
      setMsg('⚠️ Please enter Admin Password to authorize clearing data.');
      return;
    }
    if (clearAdminPassword !== 'admin.123$') {
      setMsg('⚠️ Incorrect Admin Password. Unauthorized action!');
      return;
    }

    const labels = {
      boulders: 'Boulders Weighment',
      sales_weighment_units: 'Sales Weighment Units',
      yard_weighments: 'Yard Weighment',
      first_weighments: 'First Weighment',
      second_weighments: 'Second Weighment',
      loading_slips: 'Loading Slips',
      transactions: 'All Transactions / Weighments',
      all: 'ALL TABLES (RESET ALL)'
    };

    const targetLabel = labels[clearTableSelected] || clearTableSelected;

    setIsClearing(true);
    setMsg(`Clearing '${targetLabel}' and compacting the database, please wait...`);
    try {
      await waitForPaint();
      const res = await api.clearTable(clearTableSelected);
      if (res && res.success) {
        if (clearTableSelected === 'yard_weighments' || clearTableSelected === 'all') {
          localStorage.removeItem('noris_yard_transactions');
          localStorage.removeItem('noris_yard_dc_counter_seq');
          localStorage.removeItem('noris_yard_dc_counter_date');
        }
        if (clearTableSelected === 'boulders' || clearTableSelected === 'all') {
          localStorage.removeItem('noris_boulders_transactions');
          localStorage.removeItem('noris_boulders_dc_counter_seq');
          localStorage.removeItem('noris_boulders_dc_counter_date');
        }
        if (clearTableSelected === 'sales_weighment_units' || clearTableSelected === 'transactions' || clearTableSelected === 'all') {
          localStorage.removeItem('noris_sales_transactions');
          localStorage.removeItem('noris_sales_dc_counter_seq');
          localStorage.removeItem('noris_sales_dc_counter_date');
          localStorage.removeItem('noris_dc_counter_seq');
          localStorage.removeItem('noris_dc_counter_date');
        }
        if (clearTableSelected === 'transactions' || clearTableSelected === 'all') {
          localStorage.removeItem('noris_yard_transactions');
          localStorage.removeItem('noris_boulders_transactions');
          localStorage.removeItem('noris_sales_transactions');
          localStorage.removeItem('noris_transactions');
        }
        setMsg(`Success: All records from '${targetLabel}' table have been permanently deleted.`);
        setClearAdminPassword('');
      } else {
        setMsg('Failed to clear table: ' + (res?.error || 'Unknown error'));
      }
    } catch (err) {
      console.error(err);
      setMsg('Error clearing table: ' + err.message);
    } finally {
      setIsClearing(false);
    }
  };

  const handleSavePreTareSettings = async (e) => {
    if (e) e.preventDefault();
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    if (isPurgingPreTare) return;
    const bDel = deleteBouldersPretare === 'YES';
    const sDel = deleteSalesPretare === 'YES';

    if (!bDel && !sDel) {
      setMsg('PreTare Settings saved.');
      return;
    }

    setIsPurgingPreTare(true);
    setMsg('Purging the selected PreTare records, please wait...');
    try {
      await waitForPaint();
      const res = await api.clearPreTare(bDel, sDel);
      if (res && res.success) {
        setMsg('Selected PreTare records have been purged from local database.');
        setDeleteBouldersPretare('NO');
        setDeleteSalesPretare('NO');
      } else {
        setMsg('Error purging PreTare records: ' + (res?.error || 'Unknown error'));
      }
    } catch (err) {
      console.error(err);
      setMsg('Error purging PreTare records: ' + err.message);
    } finally {
      setIsPurgingPreTare(false);
    }
  };

  // Load RFID Cards from SQLite database
  const loadRfidCardsFromDb = async () => {
    try {
      if (api.getRfidCards) {
        const list = await api.getRfidCards();
        if (Array.isArray(list)) {
          setRfidList(list.map(r => ({
            id: r.id,
            cardNumber: r.card_number || r.cardNumber,
            vehicle: r.vehicle,
            material: r.material || 'BOULDERS',
            contractor: r.contractor || ''
          })));
        }
      }
    } catch (e) {
      console.error('[Settings] Error loading RFID cards:', e);
    }
  };

  // Load Contractors from local SQLite database
  const loadContractorsFromDb = async () => {
    try {
      if (api.getContractors) {
        const list = await api.getContractors();
        if (Array.isArray(list)) {
          const names = list
            .map(c => typeof c === 'string' ? c : (c.contractorName || c.contractor || c.name || c.title))
            .filter(Boolean);
          setContractorsList([...new Set(names)]);
        }
      }
    } catch (e) {
      console.error('[Settings] Error loading contractors from local DB:', e);
    }
  };

  const loadTransporterVehiclesMaster = async () => {
    try {
      // 1. Transporters master list
      if (api.getTransporters) {
        const tList = await api.getTransporters().catch(() => []);
        if (Array.isArray(tList)) {
          const names = tList.map(t => {
            if (typeof t === 'string') return t;
            return t.transporterName || t.transporter || t.name;
          }).filter(Boolean);
          setTransportersMasterList([...new Set(['OWN', ...names])]);
        }
      }

      // 2. Vehicles master list
      const vSet = new Set();
      if (api.getVehicleTares) {
        const vList = await api.getVehicleTares().catch(() => []);
        if (Array.isArray(vList)) {
          vList.forEach(v => {
            const vNo = (v.vehicle || v.vehicleNo || '').trim().toUpperCase();
            if (vNo) vSet.add(vNo);
          });
        }
      }
      const localTares = localStorage.getItem('noris_vehicle_tares');
      if (localTares) {
        try {
          const parsed = JSON.parse(localTares);
          if (Array.isArray(parsed)) {
            parsed.forEach(v => {
              const vNo = (v.vehicle || v.vehicleNo || '').trim().toUpperCase();
              if (vNo) vSet.add(vNo);
            });
          }
        } catch (e) {}
      }
      setVehiclesMasterList(Array.from(vSet).sort());

      // 3. Stored mappings from local SQLite DB
      let dbMappings = [];
      if (api.getTransporterVehicles) {
        dbMappings = await api.getTransporterVehicles().catch(() => []);
      }

      if (Array.isArray(dbMappings) && dbMappings.length > 0) {
        setTransporterList(dbMappings);
        localStorage.setItem('noris_transporter_vehicles', JSON.stringify(dbMappings));
      } else {
        // If DB is empty, migrate any existing localStorage records to SQLite
        const stored = localStorage.getItem('noris_transporter_vehicles');
        if (stored) {
          try {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed) && parsed.length > 0) {
              setTransporterList(parsed);
              if (api.saveTransporterVehicle) {
                for (const item of parsed) {
                  await api.saveTransporterVehicle({
                    transporter: item.transporter,
                    vehicleNo: item.vehicleNo
                  }).catch(() => {});
                }
                const refreshed = await api.getTransporterVehicles().catch(() => []);
                if (Array.isArray(refreshed) && refreshed.length > 0) {
                  setTransporterList(refreshed);
                  localStorage.setItem('noris_transporter_vehicles', JSON.stringify(refreshed));
                }
              }
            }
          } catch (e) {}
        }
      }
    } catch (e) {
      console.error('[Settings] Error loading transporter vehicles master:', e);
    }
  };

  useEffect(() => {
    loadContractorsFromDb();
    loadTransporterVehiclesMaster();
  }, []);

  useEffect(() => {
    if (activeTab === 'rfid') {
      loadRfidCardsFromDb();
      loadContractorsFromDb();
    }
    if (activeTab === 'transporter') {
      loadTransporterVehiclesMaster();
    }
  }, [activeTab]);

  // Auto-fill CARD NUMBER field when an RFID card is swiped/scanned
  useEffect(() => {
    if (activeTab === 'rfid' && card) {
      setRfidForm(prev => ({ ...prev, cardNumber: card }));
    }
  }, [card, activeTab]);

  // Save RFID Card to Database
  const handleSaveRfid = async (e) => {
    if (e) e.preventDefault();
    if (!rfidForm.cardNumber || !rfidForm.vehicle) {
      setMsg('⚠️ Please enter Card Number and Vehicle');
      return;
    }
    try {
      if (api.saveRfidCard) {
        await api.saveRfidCard(rfidForm);
        await loadRfidCardsFromDb();
        setRfidForm({ cardNumber: '', vehicle: '', material: 'BOULDERS', contractor: '' });
        setMsg('RFID Card saved successfully.');
      }
    } catch (err) {
      console.error(err);
      setMsg('Error saving RFID card: ' + err.message);
    }
  };

  const handleDeleteRfid = async (id) => {
    try {
      if (api.deleteRfidCard) {
        await api.deleteRfidCard(id);
        await loadRfidCardsFromDb();
        setMsg('RFID Card deleted.');
      }
    } catch (err) {
      console.error(err);
      setMsg('Error deleting RFID card: ' + err.message);
    }
  };

  // Search Old DC
  const handleSearchOldDc = (e) => {
    e.preventDefault();
    if (!searchDc) return;
    setOldDcResult({
      dcNum: searchDc.toUpperCase(),
      date: new Date().toLocaleDateString(),
      vehicle: 'AP 39 AB 1234',
      material: 'BOULDERS',
      gross: '12,560 kg',
      tare: '6,670 kg',
      net: '5,890 kg',
      contractor: 'RAO CONTRACTS'
    });
  };

  // DC Sequence Tab State
  const [dcModule, setDcModule] = useState('sales');
  const [dcType, setDcType] = useState('NON-GST');
  const [dcPrefix, setDcPrefix] = useState('DC-');
  const [dcStartingNumber, setDcStartingNumber] = useState('1');
  const [dcPreview, setDcPreview] = useState('DC-1');
  const [dcResetTime, setDcResetTime] = useState('07:00');
  const [isDcLoading, setIsDcLoading] = useState(false);

  const formatTime12Hour = (timeStr) => {
    if (!timeStr) return '7:00 AM';
    const parts = String(timeStr).split(':');
    let h = parseInt(parts[0], 10);
    const m = parts[1] ? String(parts[1]).padStart(2, '0') : '00';
    if (isNaN(h)) return '7:00 AM';
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${m} ${ampm}`;
  };

  const loadDcSequenceInfo = async (mod = dcModule, typ = dcType, pfx = dcPrefix) => {
    try {
      if (api.settings) {
        const s = await api.settings();
        if (s && s.dc_reset_time) {
          setDcResetTime(s.dc_reset_time);
        }
      }
    } catch (_) {}
    if (window.electronAPI && window.electronAPI.peekNextDcNumber) {
      try {
        setIsDcLoading(true);
        const nextDc = await window.electronAPI.peekNextDcNumber({ type: typ, prefix: pfx, moduleKey: mod });
        setDcPreview(nextDc || `${pfx}1`);
        const numericPart = String(nextDc || '').replace(/[^0-9]/g, '');
        if (numericPart) {
          setDcStartingNumber(numericPart);
        }
      } catch (err) {
        console.error('Failed to load DC sequence preview:', err);
      } finally {
        setIsDcLoading(false);
      }
    }
  };

  useEffect(() => {
    if (activeTab === 'dc_sequence') {
      loadDcSequenceInfo();
    }
  }, [activeTab, dcModule, dcType]);

  const handleSaveDcSequence = async () => {
    if (!window.electronAPI || !window.electronAPI.setDcSequence) {
      setMsg('Sequence management is available on Electron runtime.');
      return;
    }
    try {
      if (api.saveSetting) {
        await api.saveSetting('dc_reset_time', dcResetTime || '07:00');
      }
      const startNum = Math.max(1, parseInt(dcStartingNumber, 10) || 1);
      const res = await window.electronAPI.setDcSequence({
        type: dcType,
        prefix: dcPrefix,
        moduleKey: dcModule,
        startingNumber: startNum
      });

      if (res && res.success) {
        setMsg(`✔ DC Sequence for ${dcModule.toUpperCase()} (${dcType}) set to ${res.dcNumber || `${dcPrefix}${startNum}`} (Daily Reset: ${formatTime12Hour(dcResetTime)})`);
        await loadDcSequenceInfo(dcModule, dcType, dcPrefix);
      } else {
        setMsg(`Error setting DC Sequence: ${res?.error || 'Unknown error'}`);
      }
    } catch (err) {
      console.error('Error saving DC sequence:', err);
      setMsg(`Error saving DC sequence: ${err.message}`);
    }
  };

  const tabs = [
    { id: 'vehicle_options', label: '🚚 Vehicle & Workflow' },
    { id: 'dc_sequence', label: '🔢 DC Sequence' },
    { id: 'comm', label: 'Communication' },
    { id: 'royalty', label: '👑 Royalty Rates' },
    { id: 'clearing', label: 'Clearing' },
    { id: 'printer', label: 'Printer Setting' },
    { id: 'address', label: 'Address Setting' },
    { id: 'camera', label: 'Camera IP Settings' },
    { id: 'rfid', label: 'RF IDs Adding' },
    { id: 'transporter', label: 'Transporter Vehicles' },
    { id: 'olddc', label: 'Get Old DC' }
  ];

  return (
    <div className="d-flex flex-column gap-3 animate-fade-in settings-container" style={{ minHeight: '100%', paddingBottom: '120px' }}>
      {/* Sub-Tab Navigation Bar */}
      <div 
        className="d-flex gap-2 flex-wrap bg-white p-2 border rounded-3 shadow-sm mb-3" 
        style={{ borderColor: 'var(--line-strong)', zIndex: 10 }}
      >
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              className={`btn btn-sm px-3 py-2 fw-bold transition-all ${
                isActive 
                  ? 'btn-dark bg-dark text-white shadow-sm' 
                  : 'btn-light text-secondary bg-transparent border-0'
              }`}
              style={{ 
                fontSize: '0.85rem', 
                borderRadius: '6px',
                letterSpacing: '0.01em',
                transition: 'all 0.15s ease-in-out'
              }}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {msg && (
        <div
          className={`alert ${/^(error|failed)/i.test(msg) ? 'alert-danger' : 'alert-success'} alert-dismissible fade show py-2 px-3 mb-2 shadow-sm`}
          role="alert"
          style={{ fontSize: '0.85rem' }}
        >
          <strong>Notice:</strong> {msg}
          <button type="button" className="btn-close py-2" onClick={() => setMsg('')}></button>
        </div>
      )}

      {/* TAB: Vehicle Option Type Settings */}
      {activeTab === 'vehicle_options' && (
        <div className="card shadow-sm border-0 mb-4" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
          <div className="card-header border-0 py-3 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
            <div>
              <span className="fw-bold fs-6" style={{ color: 'var(--ink)' }}>🚚 Vehicle Option Type & Empty Completion Settings</span>
              <p className="text-muted mb-0 small">Configure how vehicles are displayed in selection dropdowns once an empty weighment or exit trip is completed.</p>
            </div>
            <span className="badge bg-primary-subtle text-primary border border-primary-subtle px-2 py-1" style={{ fontSize: '0.75rem' }}>
              Active Mode: {vehicleOptionMode}
            </span>
          </div>
          <div className="card-body p-4">
            <div className="row g-3">

              {/* Mode 1: Stay All */}
              <div className="col-12 col-md-4">
                <div 
                  className={`p-3 rounded-3 border transition-all h-100 ${vehicleOptionMode === VEHICLE_OPTION_MODES.STAY_ALL ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-light text-secondary'}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => handleSaveVehicleOptionMode(VEHICLE_OPTION_MODES.STAY_ALL)}
                >
                  <div className="d-flex align-items-center gap-2 mb-2">
                    <input 
                      type="radio" 
                      name="vehOptMode" 
                      id="opt_stay_all"
                      checked={vehicleOptionMode === VEHICLE_OPTION_MODES.STAY_ALL} 
                      onChange={() => handleSaveVehicleOptionMode(VEHICLE_OPTION_MODES.STAY_ALL)} 
                    />
                    <label htmlFor="opt_stay_all" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.92rem' }}>
                      📌 Show All (Stay)
                    </label>
                  </div>
                  <p className="mb-0 text-muted" style={{ fontSize: '0.8rem', lineHeight: '1.4' }}>
                    Completed empty vehicles remain in the vehicle selection dropdown at all times for repeated entry.
                  </p>
                </div>
              </div>

              {/* Mode 2: Hide Empty Completed */}
              <div className="col-12 col-md-4">
                <div 
                  className={`p-3 rounded-3 border transition-all h-100 ${vehicleOptionMode === VEHICLE_OPTION_MODES.HIDE_COMPLETED_EMPTY ? 'border-warning bg-warning-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-light text-secondary'}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => handleSaveVehicleOptionMode(VEHICLE_OPTION_MODES.HIDE_COMPLETED_EMPTY)}
                >
                  <div className="d-flex align-items-center gap-2 mb-2">
                    <input 
                      type="radio" 
                      name="vehOptMode" 
                      id="opt_hide_empty"
                      checked={vehicleOptionMode === VEHICLE_OPTION_MODES.HIDE_COMPLETED_EMPTY} 
                      onChange={() => handleSaveVehicleOptionMode(VEHICLE_OPTION_MODES.HIDE_COMPLETED_EMPTY)} 
                    />
                    <label htmlFor="opt_hide_empty" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.92rem' }}>
                      🚫 Hide &amp; Delete Completed
                    </label>
                  </div>
                  <p className="mb-0 text-muted" style={{ fontSize: '0.8rem', lineHeight: '1.4' }}>
                    Automatically delete &amp; remove vehicles from database tare records and selection dropdowns once weighment is completed.
                  </p>
                </div>
              </div>

              {/* Mode 3: Quarry/Own Stay, Others Hide */}
              <div className="col-12 col-md-4">
                <div 
                  className={`p-3 rounded-3 border transition-all h-100 ${vehicleOptionMode === VEHICLE_OPTION_MODES.QUARRY_STAY_OTHERS_HIDE ? 'border-success bg-success-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-light text-secondary'}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => handleSaveVehicleOptionMode(VEHICLE_OPTION_MODES.QUARRY_STAY_OTHERS_HIDE)}
                >
                  <div className="d-flex align-items-center gap-2 mb-2">
                    <input 
                      type="radio" 
                      name="vehOptMode" 
                      id="opt_quarry_stay"
                      checked={vehicleOptionMode === VEHICLE_OPTION_MODES.QUARRY_STAY_OTHERS_HIDE} 
                      onChange={() => handleSaveVehicleOptionMode(VEHICLE_OPTION_MODES.QUARRY_STAY_OTHERS_HIDE)} 
                    />
                    <label htmlFor="opt_quarry_stay" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.92rem' }}>
                      🏗️ Quarry Stay, Others Delete
                    </label>
                  </div>
                  <p className="mb-0 text-muted" style={{ fontSize: '0.8rem', lineHeight: '1.4' }}>
                    Quarry &amp; Own fleet vehicles stay in database; third-party/Other vehicles auto-delete after weighment completion.
                  </p>
                </div>
              </div>

            </div>

            {/* Loading Slip Workflow Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>📋 Loading Slip Workflow (Sales Pre-Registration)</h6>
                  <p className="text-muted mb-0 small">
                    When enabled, selecting a vehicle in Vehicles page opens Loading Slip for pre-order generation, and typing the vehicle in Sales Weighment Units automatically fills in the saved loading slip details.
                  </p>
                </div>
                <div className="form-check form-switch fs-5">
                  <input
                    className="form-check-input"
                    type="checkbox"
                    role="switch"
                    id="loadingSlipWorkflowSwitch"
                    checked={loadingSlipWorkflow}
                    onChange={(e) => handleSaveLoadingSlipWorkflow(e.target.checked)}
                    style={{ cursor: 'pointer' }}
                  />
                </div>
              </div>
              <div className="p-3 rounded-3 bg-light border d-flex flex-wrap justify-content-between align-items-center gap-3">
                <span className="small text-secondary">
                  <strong>Status:</strong> {loadingSlipMenuMode === 'both' ? (
                    <span className="text-success fw-bold ms-1">✓ Both Enabled — Vehicles & Loading Slip visible</span>
                  ) : loadingSlipMenuMode === 'loading_slip' ? (
                    <span className="text-success fw-bold ms-1">✓ Loading Slip Only — Replaces Vehicles in menu</span>
                  ) : (
                    <span className="text-muted ms-1">✗ Vehicles Only — Standard direct workflow</span>
                  )}
                </span>

                {loadingSlipMenuMode !== 'vehicles' && (
                  <div className="d-flex align-items-center gap-2">
                    <span className="small fw-bold text-dark">When Weighment Finished:</span>
                    <div className="btn-group btn-group-sm" role="group">
                      <button
                        type="button"
                        className={`btn ${loadingSlipCompletionMode === 'stay' ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                        onClick={() => handleSaveLoadingSlipCompletionMode('stay')}
                        style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                      >
                        📌 Stay (Keep)
                      </button>
                      <button
                        type="button"
                        className={`btn ${loadingSlipCompletionMode === 'delete' ? 'btn-danger active fw-bold' : 'btn-outline-secondary'}`}
                        onClick={() => handleSaveLoadingSlipCompletionMode('delete')}
                        style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                      >
                        🗑️ Delete Slip
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Navigation Menu Display Mode Cards: Vehicles / Loading Slip / Both */}
              <div className="mt-3">
                <label className="fw-semibold small text-dark mb-1.5 d-block">
                  Top Menu & Navigation Option:
                </label>
                <div className="row g-2">
                  <div className="col-12 col-md-4">
                    <div 
                      className={`p-3 rounded-3 border transition-all h-100 ${loadingSlipMenuMode === 'vehicles' ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                      style={{ cursor: 'pointer' }}
                      onClick={() => handleSaveLoadingSlipMenuMode('vehicles')}
                    >
                      <div className="d-flex align-items-center gap-2 mb-1">
                        <input 
                          type="radio" 
                          name="loadingSlipMenuMode" 
                          id="menu_mode_vehicles"
                          checked={loadingSlipMenuMode === 'vehicles'} 
                          onChange={() => handleSaveLoadingSlipMenuMode('vehicles')} 
                        />
                        <label htmlFor="menu_mode_vehicles" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.88rem' }}>
                          🚗 Vehicles Only
                        </label>
                      </div>
                      <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                        Shows only Vehicles in the top navigation. Directly routes to Sales Weighment.
                      </p>
                    </div>
                  </div>

                  <div className="col-12 col-md-4">
                    <div 
                      className={`p-3 rounded-3 border transition-all h-100 ${loadingSlipMenuMode === 'loading_slip' ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                      style={{ cursor: 'pointer' }}
                      onClick={() => handleSaveLoadingSlipMenuMode('loading_slip')}
                    >
                      <div className="d-flex align-items-center gap-2 mb-1">
                        <input 
                          type="radio" 
                          name="loadingSlipMenuMode" 
                          id="menu_mode_loading_slip"
                          checked={loadingSlipMenuMode === 'loading_slip'} 
                          onChange={() => handleSaveLoadingSlipMenuMode('loading_slip')} 
                        />
                        <label htmlFor="menu_mode_loading_slip" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.88rem' }}>
                          📋 Loading Slip Only
                        </label>
                      </div>
                      <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                        Shows only Loading Slip in top navigation for pre-order workflow.
                      </p>
                    </div>
                  </div>

                  <div className="col-12 col-md-4">
                    <div 
                      className={`p-3 rounded-3 border transition-all h-100 ${loadingSlipMenuMode === 'both' ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                      style={{ cursor: 'pointer' }}
                      onClick={() => handleSaveLoadingSlipMenuMode('both')}
                    >
                      <div className="d-flex align-items-center gap-2 mb-1">
                        <input 
                          type="radio" 
                          name="loadingSlipMenuMode" 
                          id="menu_mode_both"
                          checked={loadingSlipMenuMode === 'both'} 
                          onChange={() => handleSaveLoadingSlipMenuMode('both')} 
                        />
                        <label htmlFor="menu_mode_both" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.88rem' }}>
                          ✨ Both (Vehicles & Slip)
                        </label>
                      </div>
                      <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                        Shows <b>both</b> Vehicles and Loading Slip side-by-side in navigation!
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Loading Slip Completion Action Cards */}
              {loadingSlipMenuMode !== 'vehicles' && (
                <div className="mt-3">
                  <div className="row g-2">
                    <div className="col-12 col-md-6">
                      <div 
                        className={`p-3 rounded-3 border transition-all h-100 ${loadingSlipCompletionMode === 'stay' ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => handleSaveLoadingSlipCompletionMode('stay')}
                      >
                        <div className="d-flex align-items-center gap-2 mb-1">
                          <input 
                            type="radio" 
                            name="loadingSlipCompletionMode" 
                            id="slip_mode_stay"
                            checked={loadingSlipCompletionMode === 'stay'} 
                            onChange={() => handleSaveLoadingSlipCompletionMode('stay')} 
                          />
                          <label htmlFor="slip_mode_stay" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                            📌 Stay (Keep Slip)
                          </label>
                        </div>
                        <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                          Loading slip stays in the active table and history after weighment completion.
                        </p>
                      </div>
                    </div>
                    <div className="col-12 col-md-6">
                      <div 
                        className={`p-3 rounded-3 border transition-all h-100 ${loadingSlipCompletionMode === 'delete' ? 'border-danger bg-danger-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => handleSaveLoadingSlipCompletionMode('delete')}
                      >
                        <div className="d-flex align-items-center gap-2 mb-1">
                          <input 
                            type="radio" 
                            name="loadingSlipCompletionMode" 
                            id="slip_mode_delete"
                            checked={loadingSlipCompletionMode === 'delete'} 
                            onChange={() => handleSaveLoadingSlipCompletionMode('delete')} 
                          />
                          <label htmlFor="slip_mode_delete" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                            🗑️ Delete (Auto-Delete Slip)
                          </label>
                        </div>
                        <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                          Loading slip is automatically deleted from active orders/slips once sales weighment is complete.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Material edit when a loading slip is selected in Sales Weighment */}
              {loadingSlipMenuMode !== 'vehicles' && (
                <div className="mt-3 d-flex justify-content-between align-items-center">
                  <div>
                    <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>✏️ Material Edit (Loading Slip)</h6>
                    <p className="text-muted mb-0 small">
                      <strong>Edit</strong>: Material can be changed in Sales Weighment after a loading slip is selected. <strong>No Edit</strong>: Material stays locked to the slip.
                    </p>
                  </div>
                  <div className="btn-group btn-group-sm" role="group">
                    <button
                      type="button"
                      className={`btn ${slipMaterialEdit ? 'btn-primary' : 'btn-outline-secondary'}`}
                      onClick={() => handleSaveSlipMaterialEdit(true)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={`btn ${!slipMaterialEdit ? 'btn-primary' : 'btn-outline-secondary'}`}
                      onClick={() => handleSaveSlipMaterialEdit(false)}
                    >
                      No Edit
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Boulders Report Lock */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🔒 Boulders Report Lock (F1)</h6>
                  <p className="text-muted mb-0 small">
                    <strong>On</strong>: the normal report layout stays visible, but records and totals stay hidden until you set filters and press <strong>F1</strong>. Reset locks them again. <strong>Off</strong>: records show straight away (F1 still applies the filters).
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${bouldersReportLock ? 'btn-success active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveBouldersReportLock(true)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    🔒 On
                  </button>
                  <button
                    type="button"
                    className={`btn ${!bouldersReportLock ? 'btn-secondary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveBouldersReportLock(false)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    Off (Normal)
                  </button>
                </div>
              </div>
            </div>

            {/* Sales Cash Report: show / hide in the Reports menu */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>💵 Sales Cash Report (Reports Menu)</h6>
                  <p className="text-muted mb-0 small">
                    Show or hide the <strong>Sales Cash</strong> report in the Reports menu. Hiding it only removes the menu entry; no data is deleted.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${showSalesCashReport ? 'btn-success active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveShowSalesCashReport(true)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✔ Show
                  </button>
                  <button
                    type="button"
                    className={`btn ${!showSalesCashReport ? 'btn-secondary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveShowSalesCashReport(false)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✖ Hide
                  </button>
                </div>
              </div>
            </div>

            {/* Auto-select Royalty Type based on Stationary Number */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>📄 Auto-select Royalty Type based on Stationary Number</h6>
                  <p className="text-muted mb-0 small">
                    When enabled, entering a Stationary Number automatically sets the Royalty Type to <strong>Government</strong>. When disabled, Royalty Type is selected manually.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${autoRoyaltyStationary ? 'btn-success active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveAutoRoyaltyStationary(true)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✔ Enable
                  </button>
                  <button
                    type="button"
                    className={`btn ${!autoRoyaltyStationary ? 'btn-secondary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveAutoRoyaltyStationary(false)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✖ Disable
                  </button>
                </div>
              </div>
            </div>

            {/* Sales Summary Report Print Mode Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🖨️ Reports Print Output Mode (All Reports)</h6>
                  <p className="text-muted mb-0 small">
                    One setting for every report — Sales Summary, Sales Cash, Normal, Yard and Boulders: print in the standard A4 print window, or on the ESC/P continuous dot-matrix printer.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${salesSummaryPrintMode === SALES_SUMMARY_PRINT_MODES.NORMAL ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveSalesSummaryPrintMode(SALES_SUMMARY_PRINT_MODES.NORMAL)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    📄 Normal (A4 / Laser)
                  </button>
                  <button
                    type="button"
                    className={`btn ${salesSummaryPrintMode === SALES_SUMMARY_PRINT_MODES.DOT_MATRIX ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveSalesSummaryPrintMode(SALES_SUMMARY_PRINT_MODES.DOT_MATRIX)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    🖨️ Dot Matrix (Quarry ESC/P)
                  </button>
                </div>
              </div>

              <div className="row g-2 mt-2">
                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${salesSummaryPrintMode === SALES_SUMMARY_PRINT_MODES.NORMAL ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveSalesSummaryPrintMode(SALES_SUMMARY_PRINT_MODES.NORMAL)}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="salesSummaryPrintModeRadio"
                        id="summary_print_normal"
                        checked={salesSummaryPrintMode === SALES_SUMMARY_PRINT_MODES.NORMAL}
                        onChange={() => handleSaveSalesSummaryPrintMode(SALES_SUMMARY_PRINT_MODES.NORMAL)}
                      />
                      <label htmlFor="summary_print_normal" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        📄 Normal Report (Standard A4 Print Window)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Opens the classic popup print preview window for standard laser/inkjet A4 sheets with company masthead and clean tabular borders (previous layout).
                    </p>
                  </div>
                </div>

                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${salesSummaryPrintMode === SALES_SUMMARY_PRINT_MODES.DOT_MATRIX ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveSalesSummaryPrintMode(SALES_SUMMARY_PRINT_MODES.DOT_MATRIX)}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="salesSummaryPrintModeRadio"
                        id="summary_print_dot_matrix"
                        checked={salesSummaryPrintMode === SALES_SUMMARY_PRINT_MODES.DOT_MATRIX}
                        onChange={() => handleSaveSalesSummaryPrintMode(SALES_SUMMARY_PRINT_MODES.DOT_MATRIX)}
                      />
                      <label htmlFor="summary_print_dot_matrix" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        🖨️ Dot Matrix Printer (ESC/P 120-Column Quarry Report)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Directly sends high-speed ESC/P text format with horizontal tab stops to the dot matrix printer on continuous form paper (Quarry Report format with Contractor, Vehicle, Gross, Tare, Nett).
                    </p>
                  </div>
                </div>
              </div>

              {salesSummaryPrintMode === SALES_SUMMARY_PRINT_MODES.DOT_MATRIX && (
                <div className="mt-3 p-3 rounded-3 border bg-light">
                  <h6 className="fw-bold mb-2" style={{ fontSize: '0.88rem', color: 'var(--ink)' }}>📏 Continuous Paper Size</h6>
                  <div className="row g-2">
                    <div className="col-6 col-md-3">
                      <label className="form-label small fw-semibold mb-1">Paper Length (inches)</label>
                      <select
                        className="form-select form-select-sm"
                        value={salesDmPaper.paperLengthIn}
                        onChange={e => handleSalesDmPaperChange('paperLengthIn', Number(e.target.value))}
                      >
                        {[6, 8, 11, 12, 15].map(v => <option key={v} value={v}>{v}"</option>)}
                      </select>
                    </div>
                    <div className="col-6 col-md-3">
                      <label className="form-label small fw-semibold mb-1">Character Size</label>
                      <select
                        className="form-select form-select-sm"
                        value={salesDmPaper.cpi}
                        onChange={e => handleSalesDmPaperChange('cpi', Number(e.target.value))}
                      >
                        <option value={10}>10 CPI (Normal)</option>
                        <option value={12}>12 CPI (Elite)</option>
                        <option value={17}>17 CPI (Condensed)</option>
                      </select>
                    </div>
                    <div className="col-6 col-md-3">
                      <label className="form-label small fw-semibold mb-1">Top Margin (lines)</label>
                      <input
                        type="number" min={0} max={10}
                        className="form-control form-control-sm"
                        value={salesDmPaper.topLines}
                        onChange={e => handleSalesDmPaperChange('topLines', Number(e.target.value))}
                      />
                    </div>
                    <div className="col-6 col-md-3">
                      <label className="form-label small fw-semibold mb-1">Bottom Margin (lines)</label>
                      <input
                        type="number" min={0} max={10}
                        className="form-control form-control-sm"
                        value={salesDmPaper.bottomLines}
                        onChange={e => handleSalesDmPaperChange('bottomLines', Number(e.target.value))}
                      />
                    </div>
                    <div className="col-12 col-md-6">
                      <label className="form-label small fw-semibold mb-1">After the Last Page</label>
                      <select
                        className="form-select form-select-sm"
                        value={salesDmPaper.endMode}
                        onChange={e => handleSalesDmPaperChange('endMode', e.target.value)}
                      >
                        <option value="feed">Feed to next sheet (next print starts at the perforation)</option>
                        <option value="stop">Stop when records end (tear off below the totals)</option>
                      </select>
                    </div>
                  </div>
                  <p className="mb-0 mt-2 text-muted" style={{ fontSize: '0.75rem' }}>
                    Each page is exactly {salesDmPaper.paperLengthIn}" ({Math.round(salesDmPaper.paperLengthIn * 6)} lines at 6 lines/inch); {salesDmPaper.endMode === 'stop'
                      ? <> the paper stops automatically when the records end, {salesDmPaper.bottomLines} lines (bottom margin) below the totals — tear there, then roll the paper to the next perforation before the next print. </>
                      : ' the form feed stops on the next perforation. '}
                    Turn OFF the printer's <b>Auto Tear-Off</b> and load the paper with the print head on the first line of the sheet before printing.
                  </p>
                </div>
              )}
            </div>

            {/* GST / Non-GST Reports: F1 / F2 / F3 shortcuts */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center">
                <div>
                  <h6 className="fw-bold mb-0" style={{ color: 'var(--ink)' }}>⌨️ GST / Non-GST Keyboard Shortcuts (F1 / F2 / F3)</h6>
                  <p className="text-muted mb-0 small mt-1">
                    OFF (normal): reports show all GST &amp; Non-GST records together. ON: the report opens with GST only — F1 = Non-GST, F2 = both GST &amp; Non-GST, F3 = back to GST only. Printing (Normal or Dot Matrix) prints what is shown.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${!reportGstShortcuts ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveReportGstShortcuts(false)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    Off (Normal)
                  </button>
                  <button
                    type="button"
                    className={`btn ${reportGstShortcuts ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveReportGstShortcuts(true)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    On (F1 / F2 / F3)
                  </button>
                </div>
              </div>
            </div>

            {/* Sales Weighment Units Screen Layout Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🖥️ Sales Weighment (Units) Screen Layout</h6>
                  <p className="text-muted mb-0 small">
                    Choose between the new screen-fit compact layout (neat &amp; clean, no vertical scrollbar) or the original classic layout.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${salesLayoutDesign === 'compact' ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveSalesLayoutDesign('compact')}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✨ New (Screen-Fit)
                  </button>
                  <button
                    type="button"
                    className={`btn ${salesLayoutDesign === 'classic' ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveSalesLayoutDesign('classic')}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    🏛️ Old Design
                  </button>
                </div>
              </div>

              <div className="row g-2 mt-2">
                <div className="col-12 col-md-6">
                  <div 
                    className={`p-3 rounded-3 border transition-all h-100 ${salesLayoutDesign === 'compact' ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveSalesLayoutDesign('compact')}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input 
                        type="radio" 
                        name="salesLayoutDesign" 
                        id="layout_compact"
                        checked={salesLayoutDesign === 'compact'} 
                        onChange={() => handleSaveSalesLayoutDesign('compact')} 
                      />
                      <label htmlFor="layout_compact" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        ✨ New Design (Screen-Fit / No Scroll)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Clean 2-column input grid with balanced spacing so all input boxes fit exactly on screen without any vertical scrollbar.
                    </p>
                  </div>
                </div>

                <div className="col-12 col-md-6">
                  <div 
                    className={`p-3 rounded-3 border transition-all h-100 ${salesLayoutDesign === 'classic' ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveSalesLayoutDesign('classic')}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input 
                        type="radio" 
                        name="salesLayoutDesign" 
                        id="layout_classic"
                        checked={salesLayoutDesign === 'classic'} 
                        onChange={() => handleSaveSalesLayoutDesign('classic')} 
                      />
                      <label htmlFor="layout_classic" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        🏛️ Old Design (Original Stacked)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Original full-width stacked fields with standard spacing and vertical scroll.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Date & Time Display Settings */}
            <div className="mt-4 pt-3 border-top">
              <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🕒 Date &amp; Time Display Settings</h6>
              <p className="text-muted mb-3 small">
                Customize the clock shown in the top bar. Changes apply immediately and are saved automatically.
              </p>
              <div className="row g-3 align-items-end">
                <div className="col-12 col-md-4">
                  <label className="form-label small fw-bold mb-1">Time Format</label>
                  <div className="btn-group btn-group-sm w-100" role="group">
                    {[['12', '12-hour (AM/PM)'], ['24', '24-hour']].map(([v, l]) => (
                      <button key={v} type="button"
                        className={`btn ${clockCfg.timeFormat === v ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                        onClick={() => saveClockSettings({ timeFormat: v })}>{l}</button>
                    ))}
                  </div>
                </div>
                <div className="col-12 col-md-4">
                  <label className="form-label small fw-bold mb-1">Date Format</label>
                  <select className="form-select form-select-sm" value={clockCfg.dateFormat}
                    onChange={(e) => saveClockSettings({ dateFormat: e.target.value })}>
                    {DATE_FORMAT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
                <div className="col-12 col-md-4">
                  <label className="form-label small fw-bold mb-1">Date &amp; Time Size</label>
                  <div className="btn-group btn-group-sm w-100" role="group">
                    {[['normal', 'Normal'], ['large', 'Larger']].map(([v, l]) => (
                      <button key={v} type="button"
                        className={`btn ${clockCfg.size === v ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                        onClick={() => saveClockSettings({ size: v })}>{l}</button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Field Text Style (Boulders & Sales Weighment Units) */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🔲 Field Text Style (Input &amp; Dropdown Boxes)</h6>
                  <p className="text-muted mb-0 small">
                    Bold makes the field labels bold and the text typed or selected in input boxes and dropdowns a light bold in the Boulders and Sales Weighment (Units) screens. Normal keeps the current look.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button type="button"
                    className={`btn ${!boldFields ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => saveFieldDesign(false)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}>Normal</button>
                  <button type="button"
                    className={`btn ${boldFields ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => saveFieldDesign(true)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}>Bold</button>
                </div>
              </div>
            </div>

            {/* Cash Party & Cash Default Options Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>💵 Cash Party &amp; Cash Default Options (Sales Weighment)</h6>
                  <p className="text-muted mb-0 small">
                    Enable or disable <strong>CASH PARTY</strong> and <strong>CASH</strong> as visible default options in the Party dropdown for Sales Weighment (Units).
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${enableCashParties ? 'btn-success active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveEnableCashParties(true)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✔ Visible (Enabled)
                  </button>
                  <button
                    type="button"
                    className={`btn ${!enableCashParties ? 'btn-secondary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveEnableCashParties(false)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✖ Hidden (Local Sale Only)
                  </button>
                </div>
              </div>

              <div className="row g-2 mt-2">
                <div className="col-12 col-md-6">
                  <div 
                    className={`p-3 rounded-3 border transition-all h-100 ${enableCashParties ? 'border-success bg-success-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveEnableCashParties(true)}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input 
                        type="radio" 
                        name="enableCashPartiesRadio" 
                        id="cash_party_visible"
                        checked={enableCashParties} 
                        onChange={() => handleSaveEnableCashParties(true)} 
                      />
                      <label htmlFor="cash_party_visible" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        💵 Show CASH PARTY &amp; CASH
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Adds "CASH PARTY" and "CASH" to the Party selection dropdown in Sales Weighment (Units) alongside "LOCAL SALE", automatically opening Payment Calculation when chosen.
                    </p>
                  </div>
                </div>

                <div className="col-12 col-md-6">
                  <div 
                    className={`p-3 rounded-3 border transition-all h-100 ${!enableCashParties ? 'border-secondary bg-light text-secondary shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveEnableCashParties(false)}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input 
                        type="radio" 
                        name="enableCashPartiesRadio" 
                        id="cash_party_hidden"
                        checked={!enableCashParties} 
                        onChange={() => handleSaveEnableCashParties(false)} 
                      />
                      <label htmlFor="cash_party_hidden" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        🔒 Standard (LOCAL SALE Only)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Shows only "LOCAL SALE" and synced credit debitors in the Party dropdown.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Local Sale Rate Option */}
            <div className="mt-4 pt-3 border-top">
              <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>💰 Rate Checkbox (Sales Weighment)</h6>
              <p className="text-muted mb-2 small">
                Tick to show a checkbox beside <strong>Rate</strong> in Payment Calculation; the rate can then be entered only when that box is selected. Untick to remove the checkbox (rate is always editable).
              </p>
              <div className="form-check">
                <input
                  type="checkbox"
                  className="form-check-input"
                  id="local_sale_rate"
                  checked={localSaleRate}
                  onChange={(e) => handleSaveLocalSaleRate(e.target.checked)}
                />
                <label className="form-check-label fw-bold" htmlFor="local_sale_rate" style={{ fontSize: '0.9rem' }}>
                  Show Rate checkbox
                </label>
              </div>
            </div>

            {/* GST Party Highlight Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🟢 GST Party Highlight (Sales Weighment)</h6>
                  <p className="text-muted mb-0 small">
                    Shows the Party field in green when the selected party is billed as GST.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  {[
                    { id: 'all', label: '✔ All GST Parties' },
                    { id: 'cash', label: '💵 Cash / Cash Party Only' },
                    { id: 'off', label: '✖ Off' }
                  ].map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`btn ${gstHighlightMode === opt.id ? (opt.id === 'off' ? 'btn-secondary' : 'btn-success') + ' active fw-bold' : 'btn-outline-secondary'}`}
                      onClick={() => handleSaveGstHighlightMode(opt.id)}
                      style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Gross / Tare Times Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🕒 Gross &amp; Tare Times (Sales Weighment &amp; Boulders)</h6>
                  <p className="text-muted mb-0 small">
                  Shows the time each weight was taken under the Gross and Tare boxes in Sales Weighment and Boulders.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${showWeighTimes ? 'btn-success active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveShowWeighTimes(true)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✔ Show
                  </button>
                  <button
                    type="button"
                    className={`btn ${!showWeighTimes ? 'btn-secondary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveShowWeighTimes(false)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✖ Hide
                  </button>
                </div>
              </div>
            </div>

            {/* Relay / Signal (Arduino) Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🚦 Relay / Signal (Arduino)</h6>
                  <p className="text-muted mb-0 small">
                    Turn on if a relay box is connected for the green / red signal. The port choices then appear on the RFID and Unmanned Connection cards. Turn off to remove them.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${signalSettings.enabled ? 'btn-success active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleToggleRelay(true)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✔ Connected
                  </button>
                  <button
                    type="button"
                    className={`btn ${!signalSettings.enabled ? 'btn-secondary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleToggleRelay(false)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✖ Not used
                  </button>
                </div>
              </div>
            </div>

            {/* DC Number Display Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🔢 DC Number Display (Sales Weighment)</h6>
                  <p className="text-muted mb-0 small">
                    <strong>Always Show</strong>: the DC Num/RST box shows the next DC number while filling the form. <strong>Show After Save</strong>: the DC Num/RST field is hidden while filling the form and appears with the saved DC number after Save.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${dcDisplayMode === 'always' ? 'btn-success active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveDcDisplayMode('always')}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    👁 Always Show
                  </button>
                  <button
                    type="button"
                    className={`btn ${dcDisplayMode === 'after_save' ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveDcDisplayMode('after_save')}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    💾 Show After Save
                  </button>
                </div>
              </div>
            </div>

            {/* Boulders Weighment Screen Layout Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🪨 Boulders Weighment Screen Layout</h6>
                  <p className="text-muted mb-0 small">
                    Choose between the new screen-fit compact layout (neat &amp; clean, fits exactly on screen without vertical scrollbar) or the original classic layout.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${bouldersLayoutDesign === 'compact' ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveBouldersLayoutDesign('compact')}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✨ New (Screen-Fit)
                  </button>
                  <button
                    type="button"
                    className={`btn ${bouldersLayoutDesign === 'classic' ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveBouldersLayoutDesign('classic')}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    🏛️ Old Design
                  </button>
                </div>
              </div>

              <div className="row g-2 mt-2">
                <div className="col-12 col-md-6">
                  <div 
                    className={`p-3 rounded-3 border transition-all h-100 ${bouldersLayoutDesign === 'compact' ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveBouldersLayoutDesign('compact')}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input 
                        type="radio" 
                        name="bouldersLayoutDesign" 
                        id="boulders_layout_compact"
                        checked={bouldersLayoutDesign === 'compact'} 
                        onChange={() => handleSaveBouldersLayoutDesign('compact')} 
                      />
                      <label htmlFor="boulders_layout_compact" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        ✨ New Design (Screen-Fit / No Scroll)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Clean compact input grid with balanced spacing so all input boxes and weighment values fit exactly on screen without any vertical scrollbar.
                    </p>
                  </div>
                </div>

                <div className="col-12 col-md-6">
                  <div 
                    className={`p-3 rounded-3 border transition-all h-100 ${bouldersLayoutDesign === 'classic' ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveBouldersLayoutDesign('classic')}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input 
                        type="radio" 
                        name="bouldersLayoutDesign" 
                        id="boulders_layout_classic"
                        checked={bouldersLayoutDesign === 'classic'} 
                        onChange={() => handleSaveBouldersLayoutDesign('classic')} 
                      />
                      <label htmlFor="boulders_layout_classic" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        🏛️ Old Design (Original Stacked)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Original full-width stacked fields with standard spacing and vertical scroll.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Boulders Manual Weight Entry Setting (Password Protected: Noris@123) */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <div className="d-flex align-items-center gap-2">
                    <h6 className="fw-bold mb-0" style={{ color: 'var(--ink)' }}>🪨 Boulders Manual Weight Entry Mode</h6>
                    <span className={`badge ${bouldersManualEntry ? 'bg-warning text-dark' : 'bg-secondary-subtle text-secondary'} border px-2 py-0.5`} style={{ fontSize: '0.72rem' }}>
                      {bouldersManualEntry ? 'Manual Entry Active' : 'Automatic Scale Active'}
                    </span>
                  </div>
                  <p className="text-muted mb-0 small mt-1">
                    When enabled, operators can type Gross and Tare weights manually in the Boulders Weighment form instead of requiring live scale readings.
                  </p>
                </div>
                <button
                  type="button"
                  className={`btn btn-sm px-3 py-1.5 fw-semibold d-flex align-items-center gap-1.5 ${
                    bouldersManualEntry ? 'btn-outline-danger' : 'btn-primary'
                  }`}
                  style={{ borderRadius: '6px' }}
                  onClick={() => handleRequestBouldersManualToggle(!bouldersManualEntry)}
                >
                  {bouldersManualEntry ? '🔒 Disable Manual Entry' : '🔓 Enable Manual Entry'}
                </button>
              </div>

              <div className="row g-2 mt-1">
                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${!bouldersManualEntry ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      if (bouldersManualEntry) handleRequestBouldersManualToggle(false);
                    }}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="bouldersManualEntryRadio"
                        id="boulders_scale_auto"
                        checked={!bouldersManualEntry}
                        onChange={() => {
                          if (bouldersManualEntry) handleRequestBouldersManualToggle(false);
                        }}
                      />
                      <label htmlFor="boulders_scale_auto" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        ⚖️ Standard Automatic Scale (Recommended)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Weights are automatically captured from the live Netron scale and vehicle tare records. Manual typing is locked.
                    </p>
                  </div>
                </div>

                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${bouldersManualEntry ? 'border-warning bg-warning-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      if (!bouldersManualEntry) handleRequestBouldersManualToggle(true);
                    }}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="bouldersManualEntryRadio"
                        id="boulders_manual_active"
                        checked={bouldersManualEntry}
                        onChange={() => {
                          if (!bouldersManualEntry) handleRequestBouldersManualToggle(true);
                        }}
                      />
                      <label htmlFor="boulders_manual_active" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        ✍️ Manual Weight Entry Mode
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Allows operator to type Gross and Tare directly.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* DC Number Cycle / Loop Limit Workflow Setting (e.g. 50 -> then continue from 1) */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <div className="d-flex align-items-center gap-2">
                    <h6 className="fw-bold mb-0" style={{ color: 'var(--ink)' }}>🔢 DC Number Cycle Limit (Loop Sequence)</h6>
                    <span className={`badge ${dcCycleLimitEnabled ? 'bg-success-subtle text-success border border-success-subtle' : 'bg-secondary-subtle text-secondary border'} px-2 py-0.5`} style={{ fontSize: '0.72rem' }}>
                      {dcCycleLimitEnabled ? `Sales NON-GST Cycle Active (Max: ${dcCycleLimitMax} → 1)` : 'Continuous Sequence Active'}
                    </span>
                  </div>
                  <p className="text-muted mb-0 small mt-1">
                    For Sales Weighment NON-GST client operations using fixed slip booklets (e.g., 50 slips per book). When enabled, Sales NON-GST DC numbers count up to the limit (e.g. 50) and then restart automatically from 1. Boulders, Yard, and GST sequences are not affected.
                  </p>
                </div>
                <div className="form-check form-switch fs-5">
                  <input
                    className="form-check-input"
                    type="checkbox"
                    role="switch"
                    id="dcCycleLimitSwitch"
                    checked={dcCycleLimitEnabled}
                    onChange={(e) => handleSaveDcCycleLimit(e.target.checked, dcCycleLimitMax)}
                    style={{ cursor: 'pointer' }}
                  />
                </div>
              </div>

              <div className="row g-2 mt-2">
                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${!dcCycleLimitEnabled ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveDcCycleLimit(false, dcCycleLimitMax)}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="dcCycleLimitRadio"
                        id="dc_cycle_disabled"
                        checked={!dcCycleLimitEnabled}
                        onChange={() => handleSaveDcCycleLimit(false, dcCycleLimitMax)}
                      />
                      <label htmlFor="dc_cycle_disabled" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        ♾️ Standard Continuous Sequence (Default)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Normal uninterrupted sequence: 1, 2, 3... 50, 51, 52... without any cyclic reset.
                    </p>
                  </div>
                </div>

                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${dcCycleLimitEnabled ? 'border-success bg-success-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      if (!dcCycleLimitEnabled) handleSaveDcCycleLimit(true, dcCycleLimitMax);
                    }}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="dcCycleLimitRadio"
                        id="dc_cycle_enabled"
                        checked={dcCycleLimitEnabled}
                        onChange={() => handleSaveDcCycleLimit(true, dcCycleLimitMax)}
                      />
                      <label htmlFor="dc_cycle_enabled" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        🔄 Cyclic Sequence (End at Limit → Continue from 1)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Counts up to {dcCycleLimitMax || 50}, then loops back: <b>1 → {dcCycleLimitMax || 50} → 1 → {dcCycleLimitMax || 50}</b>.
                    </p>
                  </div>
                </div>
              </div>

              {dcCycleLimitEnabled && (
                <div className="p-3 mt-2 rounded-3 bg-light border animate-fade-in d-flex flex-wrap align-items-center justify-content-between gap-3">
                  <div className="d-flex align-items-center gap-2">
                    <label htmlFor="dcCycleMaxInput" className="fw-semibold small text-dark mb-0">
                      End Limit (Reset after DC number):
                    </label>
                    <input
                      type="number"
                      id="dcCycleMaxInput"
                      min="1"
                      max="99999"
                      className="form-control form-control-sm font-monospace fw-bold text-center border-secondary-subtle"
                      style={{ width: '90px' }}
                      value={dcCycleLimitMax}
                      onChange={(e) => setDcCycleLimitMax(e.target.value)}
                      onBlur={() => handleSaveDcCycleLimit(true, dcCycleLimitMax)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          handleSaveDcCycleLimit(true, dcCycleLimitMax);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-primary py-1 px-2.5 fw-semibold"
                      style={{ fontSize: '0.78rem' }}
                      onClick={() => handleSaveDcCycleLimit(true, dcCycleLimitMax)}
                    >
                      Save Limit
                    </button>
                  </div>
                  <div className="small text-muted font-monospace">
                    Loop pattern: <span className="text-primary fw-bold">1, 2, ... {dcCycleLimitMax || 50} → 1, 2, ... {dcCycleLimitMax || 50}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Duplicate Bills Feature & Visibility Setting */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>📑 Duplicate Bills Feature Option</h6>
                  <p className="text-muted mb-0 small">
                    Control whether Duplicate Bill options are displayed in the navigation menus (Sales, Boulders, Yard, Weighments) or completely hidden.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${duplicateBillsMode === DUPLICATE_BILL_MODES.SHOW ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveDuplicateBillsMode(DUPLICATE_BILL_MODES.SHOW)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    ✓ Show Duplicate Bills
                  </button>
                  <button
                    type="button"
                    className={`btn ${duplicateBillsMode === DUPLICATE_BILL_MODES.HIDE ? 'btn-danger active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSaveDuplicateBillsMode(DUPLICATE_BILL_MODES.HIDE)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    🚫 Hide Duplicate Bills
                  </button>
                </div>
              </div>

              <div className="row g-2 mt-2">
                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${duplicateBillsMode === DUPLICATE_BILL_MODES.SHOW ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveDuplicateBillsMode(DUPLICATE_BILL_MODES.SHOW)}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="dupBillsModeRadio"
                        id="dup_mode_show"
                        checked={duplicateBillsMode === DUPLICATE_BILL_MODES.SHOW}
                        onChange={() => handleSaveDuplicateBillsMode(DUPLICATE_BILL_MODES.SHOW)}
                      />
                      <label htmlFor="dup_mode_show" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        👁️ Show Duplicate Bills (Enabled)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Duplicate Bill options remain visible in top dropdown menus for Sales, Boulders, Yard, and Weighments so operators can search and re-print tickets.
                    </p>
                  </div>
                </div>

                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${duplicateBillsMode === DUPLICATE_BILL_MODES.HIDE ? 'border-danger bg-danger-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSaveDuplicateBillsMode(DUPLICATE_BILL_MODES.HIDE)}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="dupBillsModeRadio"
                        id="dup_mode_hide"
                        checked={duplicateBillsMode === DUPLICATE_BILL_MODES.HIDE}
                        onChange={() => handleSaveDuplicateBillsMode(DUPLICATE_BILL_MODES.HIDE)}
                      />
                      <label htmlFor="dup_mode_hide" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        🚫 Hide Duplicate Bills (Disabled)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Duplicate Bill options are completely hidden from all navigation menus to restrict operators from accessing duplicate ticket re-prints.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Print Once Auto-Hide Setting (Sales Weighment & Bills) */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>🖨️ Sales Weighment &amp; Bill Print Action (Hide Print on Click)</h6>
                  <p className="text-muted mb-0 small">
                    Configure what happens when an operator clicks the Print button in Sales Weighment (Units) and Duplicate Bills: choose to keep the button visible or hide it immediately after the first click.
                  </p>
                </div>
                <div className="btn-group btn-group-sm" role="group">
                  <button
                    type="button"
                    className={`btn ${printOnceHideMode === PRINT_ONCE_MODES.STAY ? 'btn-primary active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSavePrintOnceHideMode(PRINT_ONCE_MODES.STAY)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    📌 Stay Visible
                  </button>
                  <button
                    type="button"
                    className={`btn ${printOnceHideMode === PRINT_ONCE_MODES.HIDE ? 'btn-warning active fw-bold' : 'btn-outline-secondary'}`}
                    onClick={() => handleSavePrintOnceHideMode(PRINT_ONCE_MODES.HIDE)}
                    style={{ fontSize: '0.82rem', padding: '0.35rem 0.9rem' }}
                  >
                    🔒 Hide Once Clicked
                  </button>
                </div>
              </div>

              <div className="row g-2 mt-2">
                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${printOnceHideMode === PRINT_ONCE_MODES.STAY ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSavePrintOnceHideMode(PRINT_ONCE_MODES.STAY)}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="printOnceHideModeRadio"
                        id="print_once_stay"
                        checked={printOnceHideMode === PRINT_ONCE_MODES.STAY}
                        onChange={() => handleSavePrintOnceHideMode(PRINT_ONCE_MODES.STAY)}
                      />
                      <label htmlFor="print_once_stay" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        📌 Stay Visible (Allow Re-Print)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      The Print, DC Print, and Gate Pass buttons stay visible after being clicked, allowing the operator to print multiple copies if needed.
                    </p>
                  </div>
                </div>

                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${printOnceHideMode === PRINT_ONCE_MODES.HIDE ? 'border-warning bg-warning-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleSavePrintOnceHideMode(PRINT_ONCE_MODES.HIDE)}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="printOnceHideModeRadio"
                        id="print_once_hide"
                        checked={printOnceHideMode === PRINT_ONCE_MODES.HIDE}
                        onChange={() => handleSavePrintOnceHideMode(PRINT_ONCE_MODES.HIDE)}
                      />
                      <label htmlFor="print_once_hide" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        🔒 Hide Print Once Clicked (Single Print Enforcement)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Once the operator clicks Print, the button immediately hides to strictly prevent duplicate or accidental multiple printouts.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Card Scan Cooldown Timer Setting (Unmanned & RFID) */}
            <div className="mt-4 pt-3 border-top">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <div>
                  <div className="d-flex align-items-center gap-2">
                    <h6 className="fw-bold mb-0" style={{ color: 'var(--ink)' }}>💳 Card Scan Cooldown Timer (Unmanned &amp; RFID)</h6>
                    <span className={`badge ${cardCooldownEnabled ? 'bg-success-subtle text-success border border-success-subtle' : 'bg-secondary-subtle text-secondary border'} px-2 py-0.5`} style={{ fontSize: '0.72rem' }}>
                      {cardCooldownEnabled ? `⏱️ Active (${cardCooldownMinutes} min Cooldown)` : '🚫 Cooldown Disabled'}
                    </span>
                  </div>
                  <p className="text-muted mb-0 small mt-1">
                    When enabled, once a card is scanned on the <b>Unmanned Serial Port</b> or <b>RFID Scanner</b>, it cannot be scanned again until the timer expires (prevents accidental duplicate scans).
                  </p>
                </div>
                <div className="d-flex align-items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-danger py-1 px-2.5 fw-semibold d-flex align-items-center gap-1"
                    style={{ fontSize: '0.78rem' }}
                    onClick={handleClearCardCooldownCache}
                    title="Clear current scan memory to immediately allow re-scanning any card"
                  >
                    🧹 Reset / Clear Cache
                  </button>
                  <div className="form-check form-switch fs-5 mb-0">
                    <input
                      className="form-check-input"
                      type="checkbox"
                      role="switch"
                      id="cardCooldownSwitch"
                      checked={cardCooldownEnabled}
                      onChange={(e) => handleSaveCardCooldown(e.target.checked, cardCooldownMinutes)}
                      style={{ cursor: 'pointer' }}
                    />
                  </div>
                </div>
              </div>

              <div className="row g-2 mt-2">
                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${cardCooldownEnabled ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      if (!cardCooldownEnabled) handleSaveCardCooldown(true, cardCooldownMinutes);
                    }}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="cardCooldownRadio"
                        id="card_cooldown_active"
                        checked={cardCooldownEnabled}
                        onChange={() => handleSaveCardCooldown(true, cardCooldownMinutes)}
                      />
                      <label htmlFor="card_cooldown_active" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        ⏱️ Enable Cooldown Timer ({cardCooldownMinutes || 15} minutes)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      Cards can only be scanned once every {cardCooldownMinutes || 15} minutes. Immediate re-scans are safely blocked.
                    </p>
                  </div>
                </div>

                <div className="col-12 col-md-6">
                  <div
                    className={`p-3 rounded-3 border transition-all h-100 ${!cardCooldownEnabled ? 'border-warning bg-warning-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-white text-secondary'}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      if (cardCooldownEnabled) handleSaveCardCooldown(false, cardCooldownMinutes);
                    }}
                  >
                    <div className="d-flex align-items-center gap-2 mb-1">
                      <input
                        type="radio"
                        name="cardCooldownRadio"
                        id="card_cooldown_disabled"
                        checked={!cardCooldownEnabled}
                        onChange={() => handleSaveCardCooldown(false, cardCooldownMinutes)}
                      />
                      <label htmlFor="card_cooldown_disabled" className="fw-bold mb-0 cursor-pointer" style={{ fontSize: '0.9rem' }}>
                        ♾️ Disable Cooldown (Scan Anytime)
                      </label>
                    </div>
                    <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                      No waiting period. Cards can be scanned continuously without any delay.
                    </p>
                  </div>
                </div>
              </div>

              {cardCooldownEnabled && (
                <div className="p-3 mt-2 rounded-3 bg-light border animate-fade-in d-flex flex-wrap align-items-center justify-content-between gap-3">
                  <div className="d-flex align-items-center gap-2 flex-wrap">
                    <span className="fw-semibold small text-dark mb-0">
                      Quick Preset:
                    </span>
                    {['5', '10', '15', '30', '60'].map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        className={`btn btn-sm ${cardCooldownMinutes === mins ? 'btn-primary active fw-bold' : 'btn-outline-secondary bg-white'}`}
                        style={{ fontSize: '0.78rem', padding: '0.25rem 0.65rem' }}
                        onClick={() => handleSaveCardCooldown(true, mins)}
                      >
                        {mins} min{mins === '15' ? ' (Default)' : ''}
                      </button>
                    ))}
                  </div>

                  <div className="d-flex align-items-center gap-2">
                    <label htmlFor="cardCooldownInput" className="fw-semibold small text-dark mb-0">
                      Custom Timer (Minutes):
                    </label>
                    <input
                      type="number"
                      id="cardCooldownInput"
                      min="1"
                      max="1440"
                      className="form-control form-control-sm font-monospace fw-bold text-center border-secondary-subtle"
                      style={{ width: '80px' }}
                      value={cardCooldownMinutes}
                      onChange={(e) => setCardCooldownMinutes(e.target.value)}
                      onBlur={() => handleSaveCardCooldown(true, cardCooldownMinutes)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          handleSaveCardCooldown(true, cardCooldownMinutes);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-primary py-1 px-2.5 fw-semibold"
                      style={{ fontSize: '0.78rem' }}
                      onClick={() => handleSaveCardCooldown(true, cardCooldownMinutes)}
                    >
                      Save Timer
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* RFID Boulders auto-weigh minimum gross */}
            <div className="mt-4 pt-3 border-top">
              <h6 className="fw-bold mb-1" style={{ color: 'var(--ink)' }}>⚖️ RFID Auto-Weigh Minimum Gross</h6>
              <p className="text-muted mb-2 small">
                After an RFID scan the weight is checked again after 5 seconds. The Boulders record is submitted only when the stable gross is <b>above</b> this value.
              </p>
              <div className="d-flex flex-wrap align-items-center gap-3">
                <select
                  className="form-select form-select-sm fw-bold"
                  style={{ width: '170px' }}
                  value={autoGrossCustom || !AUTO_GROSS_PRESETS.includes(autoMinGross) ? 'custom' : autoMinGross}
                  onChange={(e) => {
                    if (e.target.value === 'custom') setAutoGrossCustom(true);
                    else { setAutoGrossCustom(false); saveAutoMinGross(e.target.value); }
                  }}
                >
                  {AUTO_GROSS_PRESETS.map((v) => (
                    <option key={v} value={v}>{Number(v).toLocaleString()} kg{v === '40000' ? ' (Default)' : ''}</option>
                  ))}
                  <option value="custom">Custom...</option>
                </select>
                {(autoGrossCustom || !AUTO_GROSS_PRESETS.includes(autoMinGross)) && (
                  <div className="d-flex align-items-center gap-2 animate-fade-in">
                    <input
                      type="number"
                      min="1"
                      className="form-control form-control-sm font-monospace fw-bold text-center"
                      style={{ width: '110px' }}
                      value={autoMinGross}
                      onChange={(e) => setAutoMinGross(e.target.value)}
                      onBlur={() => saveAutoMinGross(autoMinGross)}
                      onKeyDown={(e) => { if (e.key === 'Enter') saveAutoMinGross(autoMinGross); }}
                    />
                    <span className="small text-muted">kg</span>
                    <button type="button" className="btn btn-sm btn-primary py-1 px-2.5 fw-semibold" style={{ fontSize: '0.78rem' }} onClick={() => saveAutoMinGross(autoMinGross)}>
                      Save
                    </button>
                  </div>
                )}
              </div>
            </div>

          </div>
        </div>
      )}


      {/* TAB: DC Sequence Settings */}
      {activeTab === 'dc_sequence' && (
        <div className="row g-3">
          <div className="col-12 col-lg-8">
            <div className="card shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>🔢 Delivery Challan (DC) Sequence & Data Formatting</span>
                <span className="badge bg-primary-subtle text-primary border border-primary-subtle" style={{ fontSize: '0.68rem' }}>Host DB Configuration</span>
              </div>
              <div className="card-body p-4 d-flex flex-column gap-3">
                <p className="text-secondary mb-2" style={{ fontSize: '0.82rem' }}>
                  Configure your Delivery Challan starting numbers, prefix formats, and reset sequence rules across your weighbridge operations.
                </p>

                <div className="row g-3">
                  {/* Select Module */}
                  <div className="col-12 col-md-3">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Operational Module</label>
                    <select 
                      className="form-select form-select-sm border-secondary-subtle fw-semibold"
                      value={dcModule}
                      onChange={(e) => setDcModule(e.target.value)}
                    >
                      <option value="sales">🚚 Sales Weighment</option>
                      <option value="boulders">🪨 Boulders Weighment</option>
                      <option value="yard">🏗️ Yard Weighment</option>
                    </select>
                  </div>

                  {/* Select Reset Type */}
                  <div className="col-12 col-md-3">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Sequence Reset Type</label>
                    <select 
                      className="form-select form-select-sm border-secondary-subtle fw-semibold"
                      value={dcType}
                      onChange={(e) => setDcType(e.target.value)}
                    >
                      <option value="NON-GST">NON-GST (Daily Shift Reset)</option>
                      <option value="GST">GST (Financial Year - April 1)</option>
                    </select>
                  </div>

                  {/* Daily Reset Time Option */}
                  <div className="col-12 col-md-3">
                    <label className="form-label fw-semibold text-secondary mb-1 d-flex justify-content-between align-items-center" style={{ fontSize: '0.78rem' }}>
                      <span>Daily Reset Time</span>
                      <span className="badge bg-light text-primary border" style={{ fontSize: '0.65rem' }}>{formatTime12Hour(dcResetTime)}</span>
                    </label>
                    <input 
                      type="time" 
                      className="form-control form-control-sm border-secondary-subtle fw-bold"
                      value={dcResetTime}
                      onChange={(e) => setDcResetTime(e.target.value)}
                      title="Daily shift start time when NON-GST sequence resets to starting number"
                    />
                  </div>

                  {/* Prefix Format */}
                  <div className="col-12 col-md-3">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Custom Prefix / Format</label>
                    <input 
                      type="text" 
                      className="form-control form-control-sm border-secondary-subtle font-monospace fw-bold"
                      value={dcPrefix}
                      onChange={(e) => setDcPrefix(e.target.value)}
                      placeholder="e.g. DC- or GST-"
                    />
                  </div>
                </div>

                <div className="row g-3 align-items-center pt-2">
                  {/* Next Sequence Number */}
                  <div className="col-12 col-md-6">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Next DC Starting Number</label>
                    <div className="input-group input-group-sm">
                      <span className="input-group-text bg-light text-muted font-monospace">#</span>
                      <input 
                        type="number" 
                        className="form-control form-control-sm border-secondary-subtle font-monospace fw-bold text-primary"
                        value={dcStartingNumber}
                        onChange={(e) => setDcStartingNumber(Number(e.target.value) || 1)}
                        min="1"
                      />
                    </div>
                    <small className="text-muted" style={{ fontSize: '0.72rem' }}>
                      Set existing client continuation number (e.g. 450).
                    </small>
                  </div>

                  {/* Live Preview Badge */}
                  <div className="col-12 col-md-6">
                    <div className="p-3 bg-light rounded-3 border d-flex flex-column gap-1">
                      <span className="text-muted fw-semibold" style={{ fontSize: '0.75rem' }}>Live Format Preview</span>
                      <div className="d-flex align-items-center gap-2">
                        <span className="badge bg-success fs-6 font-monospace px-3 py-1.5 shadow-sm">
                          {isDcLoading ? '...' : (dcPreview || `${dcPrefix}${dcStartingNumber}`)}
                        </span>
                        <span className="text-secondary" style={{ fontSize: '0.75rem' }}>Next assigned ticket DC</span>
                      </div>
                    </div>
                  </div>
                </div>

                {dcCycleLimitEnabled && dcModule === 'sales' && dcType !== 'GST' && (
                  <div className="alert alert-info py-2 px-3 mb-0 d-flex align-items-center justify-content-between rounded-3 border" style={{ fontSize: '0.8rem' }}>
                    <div>
                      <strong>🔄 Cycle Limit Active:</strong> Numbers will count up to <strong>{dcCycleLimitMax}</strong> and then reset to 1.
                    </div>
                    <span className="badge bg-primary">Set in Vehicle & Workflow</span>
                  </div>
                )}

                <div className="pt-3 border-top d-flex gap-2">
                  <button 
                    type="button" 
                    className="btn btn-sm btn-success fw-bold px-4 py-2 shadow-sm"
                    onClick={handleSaveDcSequence}
                    disabled={isDcLoading}
                  >
                    💾 Save Sequence & Data Format
                  </button>
                  <button 
                    type="button" 
                    className="btn btn-sm btn-outline-secondary px-3 py-2"
                    onClick={loadDcSequenceInfo}
                    disabled={isDcLoading}
                  >
                    🔄 Refresh Sequence
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Telemetry / Info Card */}
          <div className="col-12 col-lg-4">
            <div className="card shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>ℹ️ Sequence Engine Rules</span>
              </div>
              <div className="card-body p-3 d-flex flex-column gap-2" style={{ fontSize: '0.8rem' }}>
                <div className="p-2.5 bg-light rounded border mb-1">
                  <div className="d-flex justify-content-between align-items-center mb-1">
                    <strong className="text-dark">🌅 NON-GST Sequence</strong>
                    <span className="badge bg-primary-subtle text-primary border border-primary-subtle font-monospace" style={{ fontSize: '0.72rem' }}>
                      {formatTime12Hour(dcResetTime)} Shift
                    </span>
                  </div>
                  <span className="text-secondary">
                    Resets daily at <b>{formatTime12Hour(dcResetTime)}</b> shift start. Ticket sequence will start from your configured starting number each operational day.
                  </span>
                </div>
                <div className="p-2.5 bg-light rounded border mb-1">
                  <strong className="d-block text-dark mb-1">💼 GST Sequence</strong>
                  <span className="text-secondary">Resets annually on April 1st (Financial Year). Preserves continuous invoice sequence required for GST compliance.</span>
                </div>
                <div className="p-2.5 bg-light rounded border">
                  <strong className="d-block text-dark mb-1">🔄 Multi-Module Isolation</strong>
                  <span className="text-secondary">Sales, Boulders, and Yard weighments maintain separate counter sequences so non-gst & gst numbers do not conflict.</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: Communication (Enterprise Side-by-Side Card Layout) */}
      {activeTab === 'comm' && (
        <div className="row g-3">
          {/* Which connections to use: any combination */}
          <div className="col-12">
            <div className="conn-picker">
              <div className="conn-picker-title">Connections to use</div>
              <div className="conn-picker-row">
                {[
                  ['serial', '🔌', 'Serial Port', 'Weighbridge scale', isConnected],
                  ['unmanned', '⚖️', 'Unmanned Serial Port', 'Auto weigh box', connStatus.unmanned],
                  ['rfid', '📇', 'RFID Serial Port', 'Card scanner', connStatus.rfid]
                ].map(([key, icon, label, sub, live]) => (
                  <button
                    key={key}
                    type="button"
                    role="checkbox"
                    aria-checked={enabledConns[key]}
                    className={`conn-chip ${enabledConns[key] ? 'is-on' : ''}`}
                    onClick={() => toggleConn(key)}
                  >
                    <span className="conn-chip-check">{enabledConns[key] ? '✓' : ''}</span>
                    <span className="conn-chip-icon">{icon}</span>
                    <span className="conn-chip-text">
                      <b>{label}</b>
                      <small>{sub}</small>
                    </span>
                    {enabledConns[key] && (
                      <span className={`conn-dot ${live ? 'is-live' : ''}`} title={live ? 'Connected' : 'Not connected'} />
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Card 1: Serial Port */}
          {enabledConns.serial && (
          <div className={connCol}>
            <div className="card h-100 shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>🔌 Serial Port</span>
                <span className="badge bg-primary-subtle text-primary border border-primary-subtle" style={{ fontSize: '0.68rem' }}>Primary</span>
              </div>
              <div className="card-body p-3 d-flex flex-column gap-3">
                <div>
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Connection Type</label>
                  <select className="form-select form-select-sm border-secondary-subtle" value={commSettings.scaleType} onChange={(e) => setCommSettings({ ...commSettings, scaleType: e.target.value })}>
                    <option value="serial">🔌 Serial Port</option>
                    <option value="network">🌐 Network IP Scale</option>
                  </select>
                </div>

                {commSettings.scaleType === 'network' ? (
                  <div>
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>IP Address / URL</label>
                    <input type="text" className="form-control form-control-sm border-secondary-subtle" value={commSettings.scaleIp} onChange={(e) => setCommSettings({ ...commSettings, scaleIp: e.target.value })} placeholder="192.168.0.50" />
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Port Name</label>
                      <select className="form-select form-select-sm border-secondary-subtle" value={commSettings.comPort} onChange={(e) => setCommSettings({ ...commSettings, comPort: e.target.value })}>
                        {availablePorts.length === 0 && !commSettings.comPort ? (
                          <option value="">No Ports Detected</option>
                        ) : (
                          <>
                            {commSettings.comPort && !availablePorts.includes(commSettings.comPort) && (
                              <option value={commSettings.comPort}>{commSettings.comPort} (Not Detected)</option>
                            )}
                            {availablePorts.map((port) => (
                              <option key={port} value={port}>{port}</option>
                            ))}
                          </>
                        )}
                      </select>
                    </div>
                    <div>
                      <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Baud Rate</label>
                      <select className="form-select form-select-sm border-secondary-subtle" value={commSettings.baudRate} onChange={(e) => setCommSettings({ ...commSettings, baudRate: e.target.value })}>
                        {BAUD_RATES.map((rate) => (
                          <option key={rate} value={rate}>{rate}</option>
                        ))}
                      </select>
                    </div>
                  </>
                )}

                <div>
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Indicator Brand / Protocol</label>
                  <select className="form-select form-select-sm border-secondary-subtle" value={commSettings.company || 'Weitex'} onChange={(e) => setCommSettings({ ...commSettings, company: e.target.value })}>
                    <option value="STX-ETX">Standard / None (STX-ETX ...♥ / 2400 baud)</option>
                    <option value="K-Stream">K-Stream (Continuous 'k' delimited / e.g. k 0k 0)</option>
                    <option value="Weitex">Weitex (z-delimited continuous stream / 2400 baud)</option>
                    <option value="Icom">Icom (: delimited, /10 scale)</option>
                    <option value="Eassey">Eassey / Essae (: delimited, deduplicated)</option>
                    <option value="Avery">Avery (Standard ASCII CR/LF)</option>
                    <option value="Generic">Generic ASCII (CR/LF / ETX)</option>
                  </select>
                </div>

                <div className="p-2 rounded bg-dark text-white font-monospace d-flex justify-content-between align-items-center" style={{ fontSize: '0.80rem' }}>
                  <span className="text-secondary small">Live Scale:</span>
                  <span className={`fw-bold ${isConnected ? 'text-warning' : 'text-danger'}`}>
                    {isConnected ? `${gross || '0'} kg` : 'Offline'}
                  </span>
                </div>

                <div className="mt-auto pt-2">
                  <button className="btn btn-sm btn-primary w-100 fw-semibold py-1.5" onClick={handleSaveSerialSettings}>
                    💾 Save Serial Port
                  </button>
                </div>
              </div>
            </div>
          </div>

          )}

          {/* Card 2: Unmanned Serial Port */}
          {enabledConns.unmanned && (
          <div className={connCol}>
            <div className="card h-100 shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>⚖️ Unmanned Serial Port</span>
                <span className="badge bg-info-subtle text-info-emphasis border border-info-subtle" style={{ fontSize: '0.68rem' }}>Auto Weigh</span>
              </div>
              <div className="card-body p-3 d-flex flex-column gap-3">
                <div>
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Connection Type</label>
                  <select className="form-select form-select-sm border-secondary-subtle" value={unmannedSettings.scaleType} onChange={(e) => setUnmannedSettings({ ...unmannedSettings, scaleType: e.target.value })}>
                    <option value="serial">🔌 Serial Port</option>
                    <option value="network">🌐 Network IP Scale</option>
                  </select>
                </div>

                {unmannedSettings.scaleType === 'network' ? (
                  <div>
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>IP Address / URL</label>
                    <input type="text" className="form-control form-control-sm border-secondary-subtle" value={unmannedSettings.scaleIp} onChange={(e) => setUnmannedSettings({ ...unmannedSettings, scaleIp: e.target.value })} placeholder="192.168.0.51" />
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Port Name</label>
                      <select className="form-select form-select-sm border-secondary-subtle" value={unmannedSettings.comPort} onChange={(e) => setUnmannedSettings({ ...unmannedSettings, comPort: e.target.value })}>
                        {availablePorts.length === 0 && !unmannedSettings.comPort ? (
                          <option value="">No Ports Detected</option>
                        ) : (
                          <>
                            {unmannedSettings.comPort && !availablePorts.includes(unmannedSettings.comPort) && (
                              <option value={unmannedSettings.comPort}>{unmannedSettings.comPort} (Not Detected)</option>
                            )}
                            {availablePorts.map((port) => (
                              <option key={port} value={port}>{port}</option>
                            ))}
                          </>
                        )}
                      </select>
                    </div>
                    <div>
                      <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Baud Rate</label>
                      <select className="form-select form-select-sm border-secondary-subtle" value={unmannedSettings.baudRate} onChange={(e) => setUnmannedSettings({ ...unmannedSettings, baudRate: e.target.value })}>
                        {BAUD_RATES.map((rate) => (
                          <option key={rate} value={rate}>{rate}</option>
                        ))}
                      </select>
                    </div>
                  </>
                )}

                <div>
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Indicator Brand / Protocol</label>
                  <select className="form-select form-select-sm border-secondary-subtle" value={unmannedSettings.company || 'Icom'} onChange={(e) => setUnmannedSettings({ ...unmannedSettings, company: e.target.value })}>
                    <option value="STX-ETX">Standard / None (STX-ETX ...♥ / 2400 baud)</option>
                    <option value="K-Stream">K-Stream (Continuous 'k' delimited / e.g. k 0k 0)</option>
                    <option value="Weitex">Weitex (z-delimited continuous stream / 2400 baud)</option>
                    <option value="Icom">Icom (: delimited, /10 scale)</option>
                    <option value="Eassey">Eassey / Essae (: delimited, deduplicated)</option>
                    <option value="Avery">Avery (Standard ASCII CR/LF)</option>
                    <option value="Generic">Generic ASCII (CR/LF / ETX)</option>
                  </select>
                </div>
                {signalSettings.enabled && (
                <div className="border-top pt-2">
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>🚦 Relay / Signal Port (Arduino)</label>
                  <select className="form-select form-select-sm border-secondary-subtle mb-2" value={signalSettings.comPort || '__RFID__'} onChange={(e) => setSignalSettings({ ...signalSettings, comPort: e.target.value })}>
                    <option value="__RFID__">🔁 Same port as the RFID reader (single port)</option>
                    {signalSettings.comPort && signalSettings.comPort !== '__RFID__' && !availablePorts.includes(signalSettings.comPort) && (
                      <option value={signalSettings.comPort}>{signalSettings.comPort} (Not Detected)</option>
                    )}
                    {availablePorts.map((port) => (
                      <option key={port} value={port}>{port}</option>
                    ))}
                  </select>
                  {signalSettings.comPort !== '__RFID__' && signalSettings.comPort !== '' && (
                    <select className="form-select form-select-sm border-secondary-subtle" value={signalSettings.baudRate} onChange={(e) => setSignalSettings({ ...signalSettings, baudRate: e.target.value })}>
                      {BAUD_RATES.map((rate) => (
                        <option key={rate} value={rate}>{rate} baud</option>
                      ))}
                    </select>
                  )}
                  <div className="text-muted mt-1" style={{ fontSize: '0.7rem' }}>
                    Off: signals go through the Unmanned port. On: pick the Arduino's COM port, or the same port as the RFID reader if one device does both. The same setting appears on the RFID card. Turn it on or off in Vehicle & Workflow.
                  </div>
                </div>
              )}

                <div className="mt-auto pt-2">
                  <button className="btn btn-sm btn-primary w-100 fw-semibold py-1.5" onClick={handleSaveUnmannedSettings}>
                    💾 Save Unmanned Port
                  </button>
                </div>
              </div>
            </div>
          </div>

          )}

          {/* Card 3: Unmanned RFID Serial Port */}
          {enabledConns.rfid && (
          <div className={connCol}>
            <div className="card h-100 shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>📇 RFID Serial Port</span>
                <span className="badge bg-secondary-subtle text-secondary border border-secondary-subtle" style={{ fontSize: '0.68rem' }}>Scanner</span>
              </div>
              <div className="card-body p-3 d-flex flex-column gap-3">
                <div>
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Connection Type</label>
                  <select className="form-select form-select-sm border-secondary-subtle" value={rfidSettings.scaleType} onChange={(e) => setRfidSettings({ ...rfidSettings, scaleType: e.target.value })}>
                    <option value="serial">🔌 Serial Port</option>
                    <option value="network">🌐 Network IP Scale</option>
                  </select>
                </div>

                <div>
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>RF ID No</label>
                  <select className="form-select form-select-sm border-secondary-subtle" value={rfidSettings.rfIdNo} onChange={(e) => setRfidSettings({ ...rfidSettings, rfIdNo: e.target.value })}>
                    <option value="RFID-01">RFID-01</option>
                    <option value="RFID-02">RFID-02</option>
                  </select>
                </div>

                {rfidSettings.scaleType === 'network' ? (
                  <div>
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>IP Address / URL</label>
                    <input type="text" className="form-control form-control-sm border-secondary-subtle" value={rfidSettings.scaleIp} onChange={(e) => setRfidSettings({ ...rfidSettings, scaleIp: e.target.value })} placeholder="192.168.0.52" />
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Port Name</label>
                      <select className="form-select form-select-sm border-secondary-subtle" value={rfidSettings.comPort} onChange={(e) => setRfidSettings({ ...rfidSettings, comPort: e.target.value })}>
                        {availablePorts.length === 0 && !rfidSettings.comPort ? (
                          <option value="">No Ports Detected</option>
                        ) : (
                          <>
                            {rfidSettings.comPort && !availablePorts.includes(rfidSettings.comPort) && (
                              <option value={rfidSettings.comPort}>{rfidSettings.comPort} (Not Detected)</option>
                            )}
                            {availablePorts.map((port) => (
                              <option key={port} value={port}>{port}</option>
                            ))}
                          </>
                        )}
                      </select>
                    </div>
                    <div>
                      <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Baud Rate</label>
                      <select className="form-select form-select-sm border-secondary-subtle" value={rfidSettings.baudRate} onChange={(e) => setRfidSettings({ ...rfidSettings, baudRate: e.target.value })}>
                        {BAUD_RATES.map((rate) => (
                          <option key={rate} value={rate}>{rate}</option>
                        ))}
                      </select>
                    </div>
                  </>
                )}

                {signalSettings.enabled && (
                <div className="border-top pt-2">
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>🚦 Relay / Signal Port (Arduino)</label>
                  <select className="form-select form-select-sm border-secondary-subtle mb-2" value={signalSettings.comPort || '__RFID__'} onChange={(e) => setSignalSettings({ ...signalSettings, comPort: e.target.value })}>
                    <option value="__RFID__">🔁 Same port as the RFID reader (single port)</option>
                    {signalSettings.comPort && signalSettings.comPort !== '__RFID__' && !availablePorts.includes(signalSettings.comPort) && (
                      <option value={signalSettings.comPort}>{signalSettings.comPort} (Not Detected)</option>
                    )}
                    {availablePorts.map((port) => (
                      <option key={port} value={port}>{port}</option>
                    ))}
                  </select>
                  {signalSettings.comPort !== '__RFID__' && signalSettings.comPort !== '' && (
                    <select className="form-select form-select-sm border-secondary-subtle" value={signalSettings.baudRate} onChange={(e) => setSignalSettings({ ...signalSettings, baudRate: e.target.value })}>
                      {BAUD_RATES.map((rate) => (
                        <option key={rate} value={rate}>{rate} baud</option>
                      ))}
                    </select>
                  )}
                  <div className="text-muted mt-1" style={{ fontSize: '0.7rem' }}>
                    Two separate ports: pick the Arduino's COM port. One port for both: pick "Same port as the RFID reader". Must not be the scale's port. Turn it on or off in Vehicle & Workflow.
                  </div>
                  <label className="form-label fw-semibold text-secondary mt-2 mb-1" style={{ fontSize: '0.78rem' }}>When a registered card is scanned</label>
                  <select className="form-select form-select-sm border-secondary-subtle" value={signalSettings.rfidMode} onChange={(e) => setSignalSettings({ ...signalSettings, rfidMode: e.target.value })}>
                    <option value="verify">Green after the weight check passes (default)</option>
                    <option value="immediate">Green immediately, like the Unmanned reader</option>
                  </select>
                  <div className="text-muted mt-1" style={{ fontSize: '0.7rem' }}>
                    Immediate: the gate opens as soon as a valid card is read. If the weight check then fails, the signal goes back to red.
                  </div>
                </div>
              )}

                <div className="mt-auto pt-2">
                  <button className="btn btn-sm btn-primary w-100 fw-semibold py-1.5" onClick={handleSaveRfidSettings}>
                    💾 Save RFID Settings
                  </button>
                </div>
              </div>
            </div>
          </div>

          )}

          {/* Card 4: Cloud Sync & Company ID Settings */}
          <div className="col-12 col-md-4">
            <div className="card h-100 shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>☁️ Cloud Sync & Endpoints</span>
                <span className="badge bg-success-subtle text-success border border-success-subtle" style={{ fontSize: '0.68rem' }}>Active Endpoints</span>
              </div>
              <div className="card-body p-3 d-flex flex-column gap-2" style={{ fontSize: '0.8rem' }}>
                {isCompanyIdSaved ? (
                  <div className="alert alert-success d-flex flex-column align-items-center text-center p-3 mb-2" style={{ borderRadius: '6px' }}>
                    <span style={{ fontSize: '2rem' }}>🔒</span>
                    <h6 className="fw-bold mt-2 mb-1">Configuration Locked</h6>
                    <p className="text-secondary mb-0" style={{ fontSize: '0.75rem' }}>
                      Company ID and sync endpoints have been configured and locked.
                    </p>
                    <div className="mt-3 p-2 bg-light border w-100 rounded text-start">
                      <strong>Company ID:</strong> {syncSettings.companyId}
                    </div>

                    {!showUnlock ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-secondary fw-semibold mt-3"
                        onClick={() => setShowUnlock(true)}
                      >
                        🔓 Unlock Configuration
                      </button>
                    ) : (
                      <div className="w-100 mt-3 text-start">
                        <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.75rem' }}>
                          Software Owner Password
                        </label>
                        <input
                          type="password"
                          className="form-control form-control-sm border-secondary-subtle"
                          value={unlockPassword}
                          onChange={(e) => setUnlockPassword(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') handleUnlockSyncSettings(); }}
                          placeholder="Owner password required"
                          autoComplete="off"
                          autoFocus
                        />
                        <div className="d-flex gap-2 mt-2">
                          <button
                            type="button"
                            className="btn btn-sm btn-warning fw-semibold flex-grow-1"
                            onClick={handleUnlockSyncSettings}
                          >
                            Confirm Unlock
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-secondary fw-semibold"
                            onClick={() => { setShowUnlock(false); setUnlockPassword(''); }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.75rem' }}>Company ID</label>
                    <input 
                      type="text" 
                      className="form-control form-control-sm border-secondary-subtle fw-bold" 
                      value={syncSettings.companyId} 
                      onChange={(e) => setSyncSettings({ ...syncSettings, companyId: e.target.value })} 
                      placeholder="e.g. CRUSHER-3080"
                    />
                  </div>
                )}
                <div className="mt-auto pt-2 d-flex flex-column gap-1.5">
                  {!isCompanyIdSaved && (
                    <button className="btn btn-sm btn-success w-100 fw-semibold py-1.5" onClick={handleSaveSyncSettings}>
                      💾 Save Cloud Sync Settings
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Card 4b: Pull Synced Data & Module Mode (Owner password protected) */}
          <div className="col-12 col-md-4">
            <div className="card h-100 shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>⬇️ Pull Synced Data</span>
                <span className={`badge ${pullUnlocked ? 'bg-success-subtle text-success border border-success-subtle' : 'bg-secondary-subtle text-secondary border border-secondary-subtle'}`} style={{ fontSize: '0.68rem' }}>
                  {pullUnlocked ? 'Unlocked' : '🔒 Locked'}
                </span>
              </div>
              <div className="card-body p-3 d-flex flex-column gap-2" style={{ fontSize: '0.8rem' }}>
                {!pullUnlocked ? (
                  <div>
                    <p className="text-secondary mb-2" style={{ fontSize: '0.75rem' }}>
                      Pull already-synced master data (parties, materials, destinations…) from the server into this system, and choose which modules show in the navbar.
                    </p>
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.75rem' }}>
                      Software Owner Password
                    </label>
                    <input
                      type="password"
                      className="form-control form-control-sm border-secondary-subtle"
                      value={pullPassword}
                      onChange={(e) => setPullPassword(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') handleUnlockPullCard(); }}
                      placeholder="Owner password required"
                      autoComplete="off"
                    />
                    <button type="button" className="btn btn-sm btn-warning fw-semibold w-100 mt-2" onClick={handleUnlockPullCard}>
                      🔓 Unlock
                    </button>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.75rem' }}>
                        Navbar Modules
                      </label>
                      <div className="d-flex gap-1">
                        {[
                          { id: 'boulders', label: 'Boulders' },
                          { id: 'sales', label: 'Sales' },
                          { id: 'both', label: 'Both' }
                        ].map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            className={`btn btn-sm fw-semibold flex-grow-1 ${moduleMode === opt.id ? 'btn-primary' : 'btn-outline-secondary'}`}
                            onClick={() => handleModuleModeChange(opt.id)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <button
                      type="button"
                      className="btn btn-sm btn-success w-100 fw-semibold py-1.5"
                      onClick={handlePullSyncedData}
                      disabled={pullBusy}
                    >
                      {pullBusy ? '⏳ Pulling…' : '⬇️ Pull Synced Data to Local'}
                    </button>

                    {pullResult && (
                      <div className="p-2 rounded bg-light border" style={{ fontSize: '0.75rem', lineHeight: 1.4 }}>
                        {pullResult}
                      </div>
                    )}

                    <div className="mt-auto pt-2">
                      <button type="button" className="btn btn-sm btn-outline-secondary w-100 fw-semibold" onClick={() => { setPullUnlocked(false); setPullResult(''); }}>
                        🔒 Lock
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Card 5: Footer Bar Display Settings */}
          <div className="col-12 col-md-4">
            <div className="card h-100 shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>📏 Footer Bar Visibility</span>
                <span className={`badge ${footerVisibility === 'show' ? 'bg-success-subtle text-success border border-success-subtle' : 'bg-secondary-subtle text-secondary border border-secondary-subtle'}`} style={{ fontSize: '0.68rem' }}>
                  {footerVisibility === 'show' ? 'Visible' : 'Hidden'}
                </span>
              </div>
              <div className="card-body p-3 d-flex flex-column gap-3">
                <div>
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>
                    Footer Bar Option (Show / Hide)
                  </label>
                  <select 
                    className="form-select form-select-sm border-secondary-subtle fw-semibold"
                    value={footerVisibility}
                    onChange={(e) => setFooterVisibility(e.target.value)}
                  >
                    <option value="show">👁️ Show Footer</option>
                    <option value="hide">🙈 Hide Footer</option>
                  </select>
                </div>

                <div className="p-2.5 rounded bg-light border" style={{ fontSize: '0.78rem' }}>
                  <div className="fw-semibold text-dark mb-1">Status & Behavior:</div>
                  <div className="text-secondary" style={{ lineHeight: 1.4 }}>
                    {footerVisibility === 'show' 
                      ? 'The bottom scale weight console (Card, Vehicle, Gross, Tare, Nett, Signals) is displayed across all pages.'
                      : 'The bottom footer bar is hidden to maximize workspace screen area.'}
                  </div>
                </div>

                <div className="mt-auto pt-2">
                  <button 
                    type="button"
                    className="btn btn-sm btn-primary w-100 fw-semibold py-1.5" 
                    onClick={handleSaveFooterSetting}
                  >
                    💾 Save Footer Setting
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Network & Multi-PC Setup (shown in the Communication tab) */}
      {activeTab === 'comm' && (
        <div className="row g-3">
          <div className="col-12 col-lg-9">
            <div className="card shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>🌐 LAN Multi-PC Network Architecture</span>
                <span className={`badge ${netConfig.mode === 'HOST' ? 'bg-success-subtle text-success border-success-subtle' : 'bg-primary-subtle text-primary border-primary-subtle'}`} style={{ fontSize: '0.72rem' }}>
                  Active Mode: {netConfig.mode}
                </span>
              </div>
              <div className="card-body p-4 d-flex flex-column gap-3">
                
                {/* Role Selector Cards */}
                <div>
                  <label className="form-label fw-bold text-dark mb-2" style={{ fontSize: '0.85rem' }}>Select This PC's Network Role:</label>
                  <div className="row g-3">
                    <div className="col-12 col-md-6">
                      <div 
                        className={`p-3 rounded-3 border cursor-pointer transition-all ${netConfig.mode === 'HOST' ? 'border-success bg-success-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-light text-secondary'}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setNetConfig({ ...netConfig, mode: 'HOST' })}
                      >
                        <div className="d-flex align-items-center gap-2 mb-1">
                          <input type="radio" name="netMode" checked={netConfig.mode === 'HOST'} onChange={() => setNetConfig({ ...netConfig, mode: 'HOST' })} />
                          <span className="fw-bold" style={{ fontSize: '0.9rem' }}>🖥️ HOST / SERVER PC</span>
                        </div>
                        <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                          This computer holds the central SQLite database (<code>weighbridge.db</code>) and hosts the LAN server for other PCs.
                        </p>
                      </div>
                    </div>

                    <div className="col-12 col-md-6">
                      <div 
                        className={`p-3 rounded-3 border cursor-pointer transition-all ${netConfig.mode === 'CLIENT' ? 'border-primary bg-primary-subtle text-dark shadow-sm' : 'border-secondary-subtle bg-light text-secondary'}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setNetConfig({ ...netConfig, mode: 'CLIENT' })}
                      >
                        <div className="d-flex align-items-center gap-2 mb-1">
                          <input type="radio" name="netMode" checked={netConfig.mode === 'CLIENT'} onChange={() => setNetConfig({ ...netConfig, mode: 'CLIENT' })} />
                          <span className="fw-bold" style={{ fontSize: '0.9rem' }}>💻 CLIENT PC</span>
                        </div>
                        <p className="mb-0 text-muted" style={{ fontSize: '0.78rem' }}>
                          This computer connects over the local network (LAN) to PC 1 (Host) to save and read weighbridge data.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Host IP Address Input (visible if CLIENT) */}
                {netConfig.mode === 'CLIENT' && (
                  <div className="p-3 bg-light rounded-3 border border-secondary-subtle">
                    <h6 className="fw-bold mb-2 text-dark" style={{ fontSize: '0.85rem' }}>🔗 Host PC Connection Details</h6>
                    <div className="row g-2 align-items-center">
                      <div className="col-12 col-md-7">
                        <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Host PC IP Address</label>
                        <input 
                          type="text" 
                          className="form-control form-control-sm border-secondary-subtle fw-bold" 
                          value={netConfig.hostIp} 
                          onChange={(e) => setNetConfig({ ...netConfig, hostIp: e.target.value })} 
                          placeholder="e.g. 192.168.1.100" 
                        />
                      </div>
                      <div className="col-12 col-md-5">
                        <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>LAN Port</label>
                        <input 
                          type="number" 
                          className="form-control form-control-sm border-secondary-subtle" 
                          value={netConfig.hostPort} 
                          onChange={(e) => setNetConfig({ ...netConfig, hostPort: Number(e.target.value) || 5000 })} 
                        />
                      </div>
                    </div>

                    <div className="mt-3 d-flex align-items-center gap-2">
                      <button 
                        type="button" 
                        className="btn btn-sm btn-outline-primary fw-semibold px-3" 
                        onClick={handleTestNetworkConnection}
                        disabled={netTestStatus?.testing}
                      >
                        {netTestStatus?.testing ? 'Testing...' : '⚡ Test Connection to Host'}
                      </button>
                    </div>

                    {netTestStatus && (
                      <div className={`mt-2 alert ${netTestStatus.success ? 'alert-success' : 'alert-danger'} py-1.5 px-2.5 mb-0`} style={{ fontSize: '0.78rem' }}>
                        {netTestStatus.msg}
                      </div>
                    )}
                  </div>
                )}

                {/* Local IPs Info for Host PC */}
                {netConfig.mode === 'HOST' && (
                  <div className="p-3 bg-success-subtle rounded-3 border border-success-subtle text-success-emphasis">
                    <h6 className="fw-bold mb-1" style={{ fontSize: '0.85rem' }}>📡 Local Network Addresses for this Host PC</h6>
                    <p className="mb-2 text-secondary" style={{ fontSize: '0.78rem' }}>
                      Share one of these IP addresses with Client PCs on your LAN so they can connect to this machine:
                    </p>
                    <div className="d-flex flex-wrap gap-2">
                      {netConfig.localIps && netConfig.localIps.length > 0 ? (
                        netConfig.localIps.map((ip, idx) => (
                          <span key={idx} className="badge bg-white text-dark border px-2.5 py-1.5 fs-7 font-monospace shadow-sm">
                            {ip.interface}: <strong>{ip.address}</strong> (Port {netConfig.hostPort})
                          </span>
                        ))
                      ) : (
                        <span className="badge bg-white text-dark border px-2">127.0.0.1 (Port {netConfig.hostPort})</span>
                      )}
                    </div>
                  </div>
                )}

                <div className="pt-2">
                  <button type="button" className="btn btn-sm btn-success fw-bold px-4 py-2 shadow-sm" onClick={handleSaveNetworkConfig}>
                    💾 Save Network Configuration
                  </button>
                </div>

              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Clearing (Enterprise Side-by-Side Card Layout) */}
      {activeTab === 'clearing' && (
        <div className="row g-3">
          {/* Card 1: Memory Clear */}
          <div className="col-12">
            <div className="card shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold text-danger" style={{ fontSize: '0.88rem' }}>🗑️ Memory Clear</span>
                <span className="badge bg-danger-subtle text-danger border border-danger-subtle fw-semibold" style={{ fontSize: '0.68rem' }}>Admin Only</span>
              </div>
              <form onSubmit={handleClearSelectedTable} className="card-body p-3 d-flex flex-wrap align-items-end gap-3">
                <div style={{ flex: '2 1 320px' }}>
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Select Table</label>
                  <select 
                    className="form-select form-select-sm border-secondary-subtle"
                    value={clearTableSelected}
                    onChange={(e) => setClearTableSelected(e.target.value)}
                  >
                    <option value="boulders">Boulders (boulders)</option>
                    <option value="sales_weighment_units">Sales Weighment Units (sales_weighment_units)</option>
                    <option value="yard_weighments">Yard Weighment (yard_weighments)</option>
                    <option value="first_weighments">First Weighment (first_weighments)</option>
                    <option value="second_weighments">Second Weighment (second_weighments)</option>
                    <option value="loading_slips">Loading Slips (loading_slips)</option>
                    <option value="transactions">All Transactions (transactions)</option>
                    <option value="all">Reset All Tables</option>
                  </select>
                </div>
                <div style={{ flex: '1.5 1 260px' }}>
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Admin Password</label>
                  <input 
                    type="password" 
                    className="form-control form-control-sm border-secondary-subtle" 
                    placeholder="Enter password to authorize"
                    value={clearAdminPassword}
                    onChange={(e) => setClearAdminPassword(e.target.value)}
                    required
                  />
                </div>
                <div style={{ flex: '0 0 220px' }}>
                  <button type="submit" className="btn btn-sm btn-danger w-100 fw-semibold py-1.5" disabled={isClearing}>
                    {isClearing ? 'Clearing, please wait...' : '⚠️ Clear Selected Table'}
                  </button>
                </div>
              </form>
            </div>
          </div>

          {/* Card 3: Auto Data Cleanup & Retention (Daily 1-Day Purge) */}
          <div className="col-12">
            <div className="card shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center flex-wrap gap-2" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <div className="d-flex align-items-center gap-2">
                  <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>⚡ Auto Data Cleanup &amp; Retention</span>
                  <span className={`badge ${autoCleanupEnabled ? 'bg-success-subtle text-success border border-success-subtle' : 'bg-secondary-subtle text-secondary border border-secondary-subtle'} fw-semibold`} style={{ fontSize: '0.68rem' }}>
                    {autoCleanupEnabled ? 'Active (Every 24 Hours)' : 'Disabled'}
                  </span>
                </div>
                <span className="badge bg-primary-subtle text-primary border border-primary-subtle fw-normal" style={{ fontSize: '0.70rem' }}>
                  🔒 Unsynced &amp; Today&apos;s Active Weighments are Never Deleted
                </span>
              </div>

              <div className="card-body p-3">
                <div className="row g-3">
                  {/* Left Form Controls */}
                  <div className="col-12 col-lg-7 d-flex flex-column gap-3 border-end-lg pe-lg-4">
                    <div className="d-flex justify-content-between align-items-center bg-light p-2.5 rounded-2 border">
                      <div>
                        <div className="fw-bold text-dark" style={{ fontSize: '0.82rem' }}>Automated Daily Data Cleanup</div>
                        <div className="text-secondary" style={{ fontSize: '0.72rem' }}>
                          Automatically purges fully synced records older than the retention threshold.
                        </div>
                      </div>
                      <div className="form-check form-switch m-0">
                        <input
                          className="form-check-input"
                          type="checkbox"
                          role="switch"
                          id="autoCleanupSwitch"
                          checked={autoCleanupEnabled}
                          onChange={(e) => setAutoCleanupEnabled(e.target.checked)}
                          style={{ cursor: 'pointer', transform: 'scale(1.2)' }}
                        />
                      </div>
                    </div>

                    <div className="row g-2">
                      <div className="col-12 col-sm-6">
                        <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Retention Period</label>
                        <select
                          className="form-select form-select-sm border-secondary-subtle fw-semibold"
                          value={autoCleanupDays}
                          onChange={(e) => setAutoCleanupDays(Number(e.target.value))}
                        >
                          <option value="1">1 Day (24 Hours) — Default</option>
                          <option value="2">2 Days</option>
                          <option value="7">7 Days</option>
                          <option value="30">30 Days</option>
                        </select>
                      </div>

                      <div className="col-12 col-sm-6">
                        <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Cleanup Scope</label>
                        <select
                          className="form-select form-select-sm border-secondary-subtle fw-semibold"
                          value={autoCleanupTables}
                          onChange={(e) => setAutoCleanupTables(e.target.value)}
                        >
                          <option value="all">All Transaction Tables (Default)</option>
                          <option value="boulders">Boulders (boulders)</option>
                          <option value="sales_weighment_units">Sales Units (sales_weighment_units)</option>
                          <option value="yard_weighments">Yard Weighments (yard_weighments)</option>
                          <option value="first_weighments">First Weighments (first_weighments)</option>
                          <option value="second_weighments">Second Weighments (second_weighments)</option>
                          <option value="loading_slips">Loading Slips (loading_slips)</option>
                          <option value="transactions">Transactions (transactions)</option>
                        </select>
                      </div>
                    </div>

                    <div className="d-flex gap-2 pt-1">
                      <button
                        type="button"
                        className="btn btn-sm btn-dark fw-bold px-3 py-1.5"
                        onClick={handleSaveAutoCleanupPolicy}
                      >
                        💾 Save Policy
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-danger fw-semibold px-3 py-1.5"
                        onClick={handleManualPurgeNow}
                        disabled={isPurgingManual}
                      >
                        {isPurgingManual ? 'Cleaning...' : '🗑️ Clean Records Older Than Retention Period Now'}
                      </button>
                    </div>
                  </div>

                  {/* Right Telemetry & Status Panel */}
                  <div className="col-12 col-lg-5 ps-lg-3">
                    <div className="border rounded-2 p-3 bg-light h-100 d-flex flex-column justify-content-between">
                      <div>
                        <div className="fw-bold text-secondary mb-2" style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                          Cleanup Telemetry &amp; Storage
                        </div>
                        <div className="d-flex justify-content-between align-items-center py-1 border-bottom" style={{ fontSize: '0.78rem' }}>
                          <span className="text-secondary">Last Execution:</span>
                          <span className="fw-semibold text-dark">
                            {lastCleanupInfo?.lastRun ? new Date(lastCleanupInfo.lastRun).toLocaleString() : 'Pending Next Schedule'}
                          </span>
                        </div>
                        <div className="d-flex justify-content-between align-items-center py-1 border-bottom" style={{ fontSize: '0.78rem' }}>
                          <span className="text-secondary">Records Removed:</span>
                          <span className="fw-bold text-danger">
                            {lastCleanupInfo?.lastResult?.totalDeleted ?? 0} records
                          </span>
                        </div>
                        <div className="d-flex justify-content-between align-items-center py-1 border-bottom" style={{ fontSize: '0.78rem' }}>
                          <span className="text-secondary">Storage Reclaimed:</span>
                          <span className="fw-bold text-success">
                            {lastCleanupInfo?.lastResult?.reclaimedFormatted || '0.0 MB'}
                          </span>
                        </div>
                        <div className="d-flex justify-content-between align-items-center py-1" style={{ fontSize: '0.78rem' }}>
                          <span className="text-secondary">Current Status:</span>
                          <span className="fw-semibold text-primary" style={{ fontSize: '0.74rem' }}>
                            {cleanupStatusText}
                          </span>
                        </div>
                      </div>

                      <div className="mt-3 p-2 bg-white border rounded text-secondary" style={{ fontSize: '0.70rem', lineHeight: '1.4' }}>
                        💡 <b>Safety Guarantee:</b> Records are only deleted if they have successfully synchronized with the cloud server (<code>sync_status = 1</code>) and are not pending in <code>sync_queue</code>.
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Card 4: Critical Database Protection & Automated Backups */}
          <div className="col-12">
            <div className="card shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <div className="d-flex align-items-center gap-2">
                  <span className="fw-bold text-success" style={{ fontSize: '0.88rem' }}>🛡️ Database Protection &amp; Automated Daily Backups</span>
                  <span className="badge bg-success-subtle text-success border border-success-subtle fw-semibold" style={{ fontSize: '0.68rem' }}>Active Protection</span>
                </div>
                <div className="d-flex align-items-center gap-2">
                  <span className="badge bg-light text-secondary border px-2 py-1" style={{ fontSize: '0.70rem' }}>
                    Rolling 10-Day Retention
                  </span>
                </div>
              </div>
              <div className="card-body p-3">
                <div className="row g-3">
                  {/* Left Column: Database Status & Integrity */}
                  <div className="col-12 col-lg-7 d-flex flex-column gap-2.5">
                    <div className="p-2.5 rounded bg-light border" style={{ fontSize: '0.80rem' }}>
                      <div className="d-flex justify-content-between align-items-center mb-1">
                        <span className="text-secondary fw-semibold">Database Integrity Health:</span>
                        <span className={`fw-bold ${backupStatus?.integrity === 'HEALTHY' ? 'text-success' : 'text-danger'}`}>
                          {backupStatus?.integrity === 'HEALTHY' ? '🟢 Verified Healthy (PRAGMA OK)' : backupStatus?.integrity ? `🔴 ${backupStatus.integrity}` : '⏳ Checking...'}
                        </span>
                      </div>
                      <div className="d-flex justify-content-between align-items-center mb-1">
                        <span className="text-secondary">Main Database Size:</span>
                        <span className="fw-bold text-dark">
                          {backupStatus?.databaseSize ? `${(backupStatus.databaseSize / 1024).toFixed(1)} KB` : 'N/A'}
                        </span>
                      </div>
                      <div className="d-flex justify-content-between align-items-center mb-1">
                        <span className="text-secondary">Hardware Crash Protection:</span>
                        <span className="fw-bold text-primary">
                          Atomic Temp-Write + Hardware fsync Flush
                        </span>
                      </div>
                      <div className="d-flex justify-content-between align-items-center">
                        <span className="text-secondary">Startup Auto-Recovery:</span>
                        <span className="fw-bold text-success">
                          Multi-Tier Fallback (Primary ➜ .bak ➜ Daily ➜ Slot)
                        </span>
                      </div>
                    </div>

                    <div className="d-flex gap-2 flex-wrap">
                      <button
                        type="button"
                        className="btn btn-sm btn-success fw-bold px-3 py-1.5"
                        onClick={handleCreateManualBackup}
                        disabled={isBackingUp}
                      >
                        {isBackingUp ? 'Creating Verified Backup...' : '💾 Create Verified Backup Now'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-dark fw-bold px-3 py-1.5"
                        onClick={handleOpenBackupFolder}
                      >
                        📁 Open Daily Backups Folder
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-primary fw-semibold px-3 py-1.5"
                        onClick={handleVerifyDatabaseIntegrity}
                        disabled={isVerifyingDb}
                      >
                        {isVerifyingDb ? 'Checking Integrity...' : '🔍 Deep Integrity Check'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-secondary fw-semibold px-2.5 py-1.5"
                        onClick={refreshBackupStatus}
                        title="Refresh backup status"
                      >
                        🔄 Refresh
                      </button>
                    </div>
                  </div>

                  {/* Right Column: Backup Telemetry */}
                  <div className="col-12 col-lg-5 ps-lg-3">
                    <div className="border rounded-2 p-3 bg-light h-100 d-flex flex-column justify-content-between">
                      <div>
                        <div className="fw-bold text-secondary mb-2" style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                          Verified Backup History
                        </div>
                        <div className="d-flex justify-content-between align-items-center py-1 border-bottom" style={{ fontSize: '0.78rem' }}>
                          <span className="text-secondary">Backup Folder:</span>
                          <span className="fw-semibold text-dark text-truncate ms-2" style={{ fontSize: '0.72rem', maxWidth: '200px' }} title={backupStatus?.mirrorDirectory || backupStatus?.backupDirectory}>
                            {backupStatus?.mirrorDirectory || backupStatus?.backupDirectory || 'D:\\Weighbridge_Daily_Backups'}
                          </span>
                        </div>
                        <div className="d-flex justify-content-between align-items-center py-1 border-bottom" style={{ fontSize: '0.78rem' }}>
                          <span className="text-secondary">Retained Daily Backups:</span>
                          <span className="fw-bold text-dark">
                            {backupStatus?.totalDailyBackups ?? 0} files (Up to 10 days)
                          </span>
                        </div>
                        <div className="d-flex justify-content-between align-items-center py-1 border-bottom" style={{ fontSize: '0.78rem' }}>
                          <span className="text-secondary">Latest Daily Backup:</span>
                          <span className="fw-semibold text-primary" style={{ fontSize: '0.74rem' }}>
                            {backupStatus?.latestDailyBackup?.name || 'None yet today'}
                          </span>
                        </div>
                        <div className="d-flex justify-content-between align-items-center py-1 border-bottom" style={{ fontSize: '0.78rem' }}>
                          <span className="text-secondary">Shielded Immediate (.bak):</span>
                          <span className="fw-semibold text-success">
                            {backupStatus?.immediateBak ? `${(backupStatus.immediateBak.size / 1024).toFixed(1)} KB` : 'Active'}
                          </span>
                        </div>
                        <div className="d-flex justify-content-between align-items-center py-1" style={{ fontSize: '0.78rem' }}>
                          <span className="text-secondary">Background Guardian:</span>
                          <span className="fw-bold text-success" style={{ fontSize: '0.74rem' }}>
                            Every 30 Mins (Auto-Integrity &amp; Sync)
                          </span>
                        </div>
                      </div>

                      <div className="mt-3 p-2 bg-white border rounded text-secondary" style={{ fontSize: '0.70rem', lineHeight: '1.4' }}>
                        🔒 <b>Corrupt-Proof Shield:</b> An existing healthy backup is NEVER overwritten by an empty or corrupted database file under any crash or shutdown event.
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Printer Setting (Hardware & Template Configuration) */}
      {activeTab === 'printer' && (
        <div className="d-flex flex-column gap-3">
          {/* Hardware Printer Setup Card (Collapsible) */}
          <div className="card p-3 border-0 shadow-sm" style={{ backgroundColor: '#ffffff', borderRadius: '8px', border: '1px solid var(--line)' }}>
            <div className="d-flex justify-content-between align-items-center flex-wrap gap-2">
              <div className="d-flex align-items-center gap-2 flex-wrap">
                <h6 className="fw-bold text-dark m-0 d-flex align-items-center gap-2">
                  <span>🖨️</span> Hardware Printer Setup
                </h6>
                <span className="badge bg-dark text-white px-2 py-1" style={{ fontSize: '0.72rem' }}>
                  {activeCategoryPrinter}
                </span>
                <span className="badge bg-secondary-subtle text-secondary border border-secondary-subtle px-2 py-1" style={{ fontSize: '0.72rem' }}>
                  {activeCategoryMode === 'RAW_TEXT' ? '⚡ Raw ESC/P' : activeCategoryMode === 'HTML_DRIVER' ? '📄 HTML Driver' : '🖨️ Ask Each Time'}
                </span>
                <span className="badge bg-light text-dark border px-2 py-1" style={{ fontSize: '0.72rem' }}>
                  {hardwarePrinterConfig.copies} {hardwarePrinterConfig.copies > 1 ? 'Copies' : 'Copy'}
                </span>
              </div>
              <div className="d-flex align-items-center gap-2">
                <button 
                  type="button" 
                  className="btn btn-sm btn-outline-secondary fw-semibold py-1 px-2.5" 
                  style={{ fontSize: '0.75rem' }}
                  onClick={() => {
                    if (window.electronAPI && window.electronAPI.getPrinters) {
                      window.electronAPI.getPrinters().then(setPrintersList);
                    }
                  }}
                >
                  🔄 Refresh Printers
                </button>
                <button
                  type="button"
                  className={`btn btn-sm fw-bold py-1 px-3 ${isPrinterSetupOpen ? 'btn-secondary' : 'btn-primary'}`}
                  style={{ fontSize: '0.75rem' }}
                  onClick={() => setIsPrinterSetupOpen(!isPrinterSetupOpen)}
                >
                  {isPrinterSetupOpen ? '▲ Close Setup' : '⚙️ Configure Printer'}
                </button>
              </div>
            </div>

            {/* Collapsible Config Form */}
            {isPrinterSetupOpen && (
              <div className="border-top mt-3 pt-3">
                <div className="row g-3 align-items-end">
                  {/* Dedicated Printers Selection */}
                  <div className="col-12 col-md-4">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>🖨️ Standard Ticket Printer</label>
                    <select 
                      className="form-select form-select-sm border-secondary-subtle fw-semibold"
                      value={hardwarePrinterConfig.printerName}
                      onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, printerName: e.target.value })}
                    >
                      <option value="">-- Windows System Default Printer --</option>
                      {printersList.map((p, idx) => (
                        <option key={idx} value={p.name}>
                          {p.name} {p.isDefault ? '(Default Printer)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="col-12 col-md-4">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>📄 Delivery Challan (DC) Printer</label>
                    <select 
                      className="form-select form-select-sm border-secondary-subtle fw-semibold"
                      value={hardwarePrinterConfig.dcPrinterName}
                      onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, dcPrinterName: e.target.value })}
                    >
                      <option value="">-- Same as Ticket Printer --</option>
                      {printersList.map((p, idx) => (
                        <option key={idx} value={p.name}>
                          {p.name} {p.isDefault ? '(Default Printer)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="col-12 col-md-4">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>🎟️ Gate Pass Printer</label>
                    <select 
                      className="form-select form-select-sm border-secondary-subtle fw-semibold"
                      value={hardwarePrinterConfig.gatePassPrinterName}
                      onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, gatePassPrinterName: e.target.value })}
                    >
                      <option value="">-- Same as Ticket Printer --</option>
                      {printersList.map((p, idx) => (
                        <option key={idx} value={p.name}>
                          {p.name} {p.isDefault ? '(Default Printer)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="col-12 col-md-4">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>🧾 Loading Slip Printer (Thermal 80mm)</label>
                    <select
                      className="form-select form-select-sm border-secondary-subtle fw-semibold"
                      value={hardwarePrinterConfig.loadingSlipPrinterName || ''}
                      onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, loadingSlipPrinterName: e.target.value })}
                    >
                      <option value="">-- Auto-detect thermal printer (RP3200) --</option>
                      <option value="__PDF__">📄 Save as PDF (test, no printer needed)</option>
                      {printersList.map((p, idx) => (
                        <option key={idx} value={p.name}>
                          {p.name} {p.isDefault ? '(Default Printer)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Printing Mode */}
                  <div className="col-12 col-md-4">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Print Output Mode</label>
                    <select 
                      className="form-select form-select-sm border-secondary-subtle fw-bold"
                      value={hardwarePrinterConfig.mode}
                      onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, mode: e.target.value })}
                    >
                      <option value="RAW_TEXT">⚡ Raw Text (ESC/P - DOT Matrix High Speed)</option>
                      <option value="HTML_DRIVER">📄 Silent HTML Driver Mode (Visual Graphics)</option>
                      <option value="DIALOG">🖨️ Ask Every Time (choose printer, paper &amp; copies)</option>
                    </select>
                  </div>

                  {/* Number of Copies */}
                  <div className="col-6 col-md-2">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>Copies</label>
                    <select 
                      className="form-select form-select-sm border-secondary-subtle"
                      value={hardwarePrinterConfig.copies}
                      onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, copies: Number(e.target.value) })}
                    >
                      <option value="1">1 Copy</option>
                      <option value="2">2 Copies (NCR Carbon)</option>
                      <option value="3">3 Copies (Triplicate)</option>
                    </select>
                  </div>

                  {/* Save Button */}
                  <div className="col-6 col-md-2 d-flex gap-1">
                    <button
                      type="button"
                      className="btn btn-sm btn-dark w-100 fw-bold py-1.5"
                      onClick={handleSaveHardwarePrinter}
                    >
                      💾 Save &amp; Close
                    </button>
                  </div>

                  {/* Dot-Matrix Form Height & Feed Control (Visible in RAW_TEXT mode) */}
                  {hardwarePrinterConfig.mode === 'RAW_TEXT' && (
                    <>
                      <div className="col-12 col-md-6">
                        <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>
                          Dot-Matrix Slip Height (Form Length)
                        </label>
                        <select
                          className="form-select form-select-sm border-secondary-subtle fw-bold"
                          value={hardwarePrinterConfig.formLines || 24}
                          onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, formLines: Number(e.target.value) })}
                        >
                          <option value="24">📏 4.0 Inches / 24 Lines (Standard 8-Hole Continuous Slip - Recommended)</option>
                          <option value="27">📏 4.5 Inches / 27 Lines (9-Hole Continuous Slip)</option>
                          <option value="30">📏 5.0 Inches / 30 Lines (10-Hole Continuous Slip)</option>
                          <option value="36">📏 6.0 Inches / 36 Lines (12-Hole / Half A4 Slip)</option>
                          <option value="72">📏 12.0 Inches / 72 Lines (Full A4 Continuous Sheet)</option>
                        </select>
                        <div className="text-secondary mt-1" style={{ fontSize: '0.72rem' }}>
                          Select your physical paper height. <b>4.0 Inches (24 Lines)</b> matches standard 8-hole pre-printed continuous forms.
                        </div>
                      </div>

                      <div className="col-12 col-md-6">
                        <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>
                          Paper Tear-off / Advance Mode
                        </label>
                        <select
                          className="form-select form-select-sm border-secondary-subtle fw-bold"
                          value={hardwarePrinterConfig.feedMode || 'EXACT_LINES'}
                          onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, feedMode: e.target.value })}
                        >
                          <option value="EXACT_LINES">✂️ Exact Line Feeds (Stops precisely at tear perforation — No Extra Feed)</option>
                          <option value="FORM_FEED">📄 Hardware Form Feed (ESC/P FF \x0C Command)</option>
                          <option value="NONE">🛑 Stop immediately after last line (No padding)</option>
                        </select>
                        <div className="text-secondary mt-1" style={{ fontSize: '0.72rem' }}>
                          <b>Exact Line Feeds</b> ensures the paper stops exactly at the perforation line so zero extra paper is wasted.
                        </div>
                      </div>

                      <div className="col-12 col-md-12">
                        <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>
                          Dot-Matrix Print Quality / Font Style (Draft vs Roman)
                        </label>
                        <select
                          className="form-select form-select-sm border-secondary-subtle fw-bold"
                          value={hardwarePrinterConfig.fontStyle || 'DRAFT'}
                          onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, fontStyle: e.target.value })}
                        >
                          <option value="DRAFT">⚡ High-Speed Draft (ESC/P Draft Mode — Fast &amp; Crisp — Recommended)</option>
                          <option value="HSDRAFT">🚀 High-Speed Draft (Maximum Speed Mode)</option>
                          <option value="ROMAN">🔤 Roman (Near Letter Quality / NLQ — Slower)</option>
                        </select>
                        <div className="text-secondary mt-1" style={{ fontSize: '0.72rem' }}>
                          <b>High-Speed Draft</b> sends <code>ESC x 0</code> to keep TVS MSP 245 Star in Draft mode and prevents it from switching to Roman.
                        </div>
                      </div>
                    </>
                  )}

                  {/* A5 Paper Printer Tray Feeding Mode (Image 1 vs Image 2 Format) */}
                  <div className="col-12 col-md-12">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>
                      A5 Paper Printer Tray Feed Mode (Paper Insertion Format)
                    </label>
                    <select
                      className="form-select form-select-sm border-secondary-subtle fw-bold"
                      value={hardwarePrinterConfig.a5FeedMode || 'IMAGE_1_WIDE'}
                      onChange={(e) => setHardwarePrinterConfig({ ...hardwarePrinterConfig, a5FeedMode: e.target.value })}
                    >
                      <option value="IMAGE_1_WIDE">🖼️ Image 1 Format: Wide / Horizontal Feed (Load paper sideways into printer tray - Default)</option>
                      <option value="IMAGE_2_NARROW">🖼️ Image 2 Format: Narrow / Vertical Feed (Load paper portrait into printer tray)</option>
                    </select>
                    <div className="text-secondary mt-1" style={{ fontSize: '0.72rem' }}>
                      <b>Image 1 Format (Recommended):</b> Insert paper horizontally with the wide edge entering the printer tray (210mm wide slot).
                    </div>
                  </div>

                  {/* Paper — set by the slip template, never picked by hand */}
                  <div className="col-12">
                    <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>
                      Paper Size &amp; Orientation
                    </label>
                    <div
                      className="d-flex align-items-center justify-content-between gap-2 border rounded-2 px-2 py-1"
                      style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--line)', minHeight: '31px' }}
                    >
                      <div className="d-flex align-items-center gap-2 flex-wrap">
                        <span className="badge bg-dark" style={{ fontSize: '0.72rem' }}>{selectedPaper.label}</span>
                        <span className="text-secondary" style={{ fontSize: '0.75rem' }}>{selectedPaper.dimensions}</span>
                        <span className="text-secondary" style={{ fontSize: '0.72rem' }}>
                          · {selectedPaper.marginMm}mm margin
                        </span>
                      </div>
                      <span className="text-success fw-semibold" style={{ fontSize: '0.72rem' }}>
                        ✓ Automatic
                      </span>
                    </div>
                    <div className="text-secondary mt-1" style={{ fontSize: '0.72rem' }}>
                      Taken from the <b>{(TEMPLATE_CATALOGUE.find(t => t.id === selectedTemplate) || {}).name || selectedTemplate}</b> template
                      and sent to Windows with the job.
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="row g-3">
            {/* Left Column: visual template picker — each card shows the real slip */}
            <div className="col-12 col-lg-5">
              <div className="card border-0 shadow-sm h-100" style={{ backgroundColor: '#ffffff', borderRadius: '8px', border: '1px solid var(--line)', overflow: 'hidden' }}>
                <div className="border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                  <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>📄 Slip Template Setup</span>
                  <span className="badge bg-secondary-subtle text-secondary border border-secondary-subtle" style={{ fontSize: '0.68rem' }}>
                    {TEMPLATE_CATALOGUE.length} designs
                  </span>
                </div>

                <div className="p-3">
                  {/* Category Buttons: Print, DC Print, Gate Pass */}
                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>
                    Select Document Type to Configure:
                  </label>
                  <div className="d-flex gap-2 mb-3">
                    <button
                      type="button"
                      onClick={() => setPrintCategory('PRINT')}
                      className="btn btn-sm fw-bold flex-fill py-1.5"
                      style={{
                        backgroundColor: printCategory === 'PRINT' ? '#865518' : '#f1f5f9',
                        borderColor: '#865518',
                        color: printCategory === 'PRINT' ? '#ffffff' : '#475569',
                        borderRadius: '6px',
                        fontSize: '0.8rem'
                      }}
                    >
                      Print (Bill)
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrintCategory('DC')}
                      className="btn btn-sm fw-bold flex-fill py-1.5"
                      style={{
                        backgroundColor: printCategory === 'DC' ? '#865518' : '#f1f5f9',
                        borderColor: '#865518',
                        color: printCategory === 'DC' ? '#ffffff' : '#475569',
                        borderRadius: '6px',
                        fontSize: '0.8rem'
                      }}
                    >
                      DC Print
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrintCategory('GATE_PASS')}
                      className="btn btn-sm fw-bold flex-fill py-1.5"
                      style={{
                        backgroundColor: printCategory === 'GATE_PASS' ? '#865518' : '#f1f5f9',
                        borderColor: '#865518',
                        color: printCategory === 'GATE_PASS' ? '#ffffff' : '#475569',
                        borderRadius: '6px',
                        fontSize: '0.8rem'
                      }}
                    >
                      Gate Pass
                    </button>
                  </div>

                  <label className="form-label fw-semibold text-secondary mb-1" style={{ fontSize: '0.78rem' }}>
                    {printCategory === 'DC' ? 'DC Print Format' : printCategory === 'GATE_PASS' ? 'Gate Pass Format' : 'Standard Print Format'}
                  </label>
                  <select
                    className="form-select form-select-sm fw-semibold"
                    value={activeCategoryTemplate}
                    onChange={(e) => handleTemplateChange(e.target.value)}
                  >
                    <optgroup label="Crystal Reports designs">
                      {rptTemplates.map((tpl, idx) => (
                        <option key={`${tpl.id}-${idx}`} value={tpl.id}>{tpl.name} — {getPaperForTemplate(tpl.id).label}</option>
                      ))}
                    </optgroup>
                    <optgroup label="App designs">
                      {appTemplates.map((tpl, idx) => (
                        <option key={`${tpl.id}-${idx}`} value={tpl.id}>{tpl.name} — {getPaperForTemplate(tpl.id).label}</option>
                      ))}
                    </optgroup>
                  </select>

                  {selectedTemplateInfo && (
                    <div className="border rounded-2 mt-3 px-2 py-2" style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--line)' }}>
                      <div className="d-flex justify-content-between align-items-center gap-1">
                        <span className="fw-bold text-truncate" style={{ fontSize: '0.8rem', color: 'var(--ink)' }}>
                          {selectedTemplateInfo.name}
                        </span>
                        <span className="badge bg-light text-secondary border" style={{ fontSize: '0.62rem' }}>
                          {selectedPaper.label}
                        </span>
                      </div>
                      <div className="text-secondary" style={{ fontSize: '0.7rem' }}>{selectedTemplateInfo.detail}</div>
                      <div className="text-primary fw-bold mt-1" style={{ fontSize: '0.68rem' }}>
                        ✓ Selected for {printCategory === 'DC' ? 'DC Print' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Standard Print'} · {selectedPaper.label} ({selectedPaper.dimensions})
                      </div>
                    </div>
                  )}

                  {/* Connected Printer Selection for active category */}
                  <label className="form-label fw-semibold text-secondary mb-1 mt-3" style={{ fontSize: '0.78rem' }}>
                    🖨️ Connected Printer for {printCategory === 'DC' ? 'DC Print' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Standard Print (Bill)'}
                  </label>
                  <select
                    className="form-select form-select-sm fw-semibold"
                    value={
                      printCategory === 'DC' ? (hardwarePrinterConfig.dcPrinterName || '') :
                      printCategory === 'GATE_PASS' ? (hardwarePrinterConfig.gatePassPrinterName || '') :
                      (hardwarePrinterConfig.printerName || '')
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      let updated;
                      const isStandardPrinter = /samsung|hp|canon|brother|epson\s*l|deskjet|laserjet|pixma|pdf|onenote/i.test(val);
                      
                      if (printCategory === 'DC') {
                        updated = {
                          ...hardwarePrinterConfig,
                          dcPrinterName: val,
                          ...(isStandardPrinter && hardwarePrinterConfig.dcMode === 'RAW_TEXT' ? { dcMode: 'HTML_DRIVER' } : {})
                        };
                      } else if (printCategory === 'GATE_PASS') {
                        updated = {
                          ...hardwarePrinterConfig,
                          gatePassPrinterName: val,
                          ...(isStandardPrinter && hardwarePrinterConfig.gatePassMode === 'RAW_TEXT' ? { gatePassMode: 'HTML_DRIVER' } : {})
                        };
                      } else {
                        updated = {
                          ...hardwarePrinterConfig,
                          printerName: val,
                          ...(isStandardPrinter && hardwarePrinterConfig.mode === 'RAW_TEXT' ? { mode: 'HTML_DRIVER' } : {})
                        };
                      }
                      setHardwarePrinterConfig(updated);
                      setPrinterConfig(updated);
                      setMsg(`${printCategory === 'DC' ? 'DC' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Print'} printer updated to "${val || 'Default Printer'}"`);
                      setTimeout(() => setMsg(''), 3000);
                    }}
                  >
                    <option value="">-- Windows System Default Printer --</option>
                    {printersList.map((p, idx) => (
                      <option key={idx} value={p.name}>
                        {p.name} {p.isDefault ? '(Default Printer)' : ''}
                      </option>
                    ))}
                  </select>

                  {/* Print Output Mode for active category */}
                  <label className="form-label fw-semibold text-secondary mb-1 mt-3" style={{ fontSize: '0.78rem' }}>
                    ⚡ Print Output Mode for {printCategory === 'DC' ? 'DC Print' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Standard Print (Bill)'}
                  </label>
                  <select
                    className="form-select form-select-sm fw-bold border-secondary-subtle"
                    value={
                      printCategory === 'DC' ? (hardwarePrinterConfig.dcMode || 'HTML_DRIVER') :
                      printCategory === 'GATE_PASS' ? (hardwarePrinterConfig.gatePassMode || 'HTML_DRIVER') :
                      (hardwarePrinterConfig.mode || 'HTML_DRIVER')
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      let updated;
                      if (printCategory === 'DC') {
                        updated = { ...hardwarePrinterConfig, dcMode: val };
                      } else if (printCategory === 'GATE_PASS') {
                        updated = { ...hardwarePrinterConfig, gatePassMode: val };
                      } else {
                        updated = { ...hardwarePrinterConfig, mode: val };
                      }
                      setHardwarePrinterConfig(updated);
                      setPrinterConfig(updated);
                      setMsg(`${printCategory === 'DC' ? 'DC' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Print'} mode set to "${val === 'RAW_TEXT' ? 'Raw ESC/P' : val === 'HTML_DRIVER' ? 'HTML Driver' : 'Ask Each Time'}"`);
                      setTimeout(() => setMsg(''), 3000);
                    }}
                  >
                    <option value="HTML_DRIVER">📄 Silent HTML Driver Mode (Visual Graphics - Recommended for Samsung/HP/Laser/Inkjet)</option>
                    <option value="RAW_TEXT">⚡ Raw Text (ESC/P - DOT Matrix High Speed)</option>
                    <option value="DIALOG">🖨️ Ask Every Time (choose printer, paper &amp; copies)</option>
                  </select>

                  {/* How landscape slips reach this PC's printer */}
                  <label className="form-label fw-semibold text-secondary mb-1 mt-3" style={{ fontSize: '0.78rem' }}>
                    Landscape print method (this PC's printer)
                  </label>
                  <select
                    className="form-select form-select-sm fw-semibold"
                    value={landscapeMode}
                    onChange={(e) => { setLandscapeMode(e.target.value); setLandscapeModeState(e.target.value); }}
                  >
                    {LANDSCAPE_MODES.map((m) => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                  </select>

                  {/* Page header printed above the slip */}
                  <label className="form-label fw-semibold text-secondary mb-1 mt-3" style={{ fontSize: '0.78rem' }}>
                    Page header for {printCategory === 'DC' ? 'DC Print' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Standard Print (Bill)'}
                  </label>
                  <select
                    className="form-select form-select-sm fw-semibold"
                    value={activeHeaderMode}
                    onChange={(e) => handleRptHeaderModeChange(e.target.value)}
                  >
                    {RPT_HEADER_MODES.map((m) => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                  </select>

                  {activeHeaderMode === 'AUTO_GST' && (
                    <div className="text-primary mt-2 p-2 rounded border border-primary-subtle" style={{ backgroundColor: '#eff6ff', fontSize: '0.73rem', lineHeight: '1.4' }}>
                      <b>🌟 Smart Header Active:</b> When printing for a <b>GST Party</b>, the <b>Company Header</b> will print. For a <b>Non-GST Party</b>, a <b>blank space ({rptHeaderGap}px)</b> is reserved for pre-printed paper.
                    </div>
                  )}

                  {(activeHeaderMode === 'EMPTY' || activeHeaderMode === 'AUTO_GST') && (
                    <div className="d-flex align-items-center gap-2 mt-2">
                      <span className="text-secondary" style={{ fontSize: '0.72rem' }}>Blank space height</span>
                      <input
                        type="number"
                        min="0"
                        step="5"
                        className="form-control form-control-sm"
                        style={{ width: '90px', fontSize: '0.78rem' }}
                        value={rptHeaderGap}
                        onChange={(e) => handleRptHeaderGapChange(e.target.value)}
                      />
                      <span className="text-secondary" style={{ fontSize: '0.72rem' }}>px</span>
                    </div>
                  )}

                  {(activeHeaderMode === 'COMPANY' || activeHeaderMode === 'AUTO_GST') && getCompanyHeaderLines().length === 0 && (
                    <div className="text-warning-emphasis mt-2" style={{ fontSize: '0.71rem' }}>
                      No address saved yet — fill in the <b>Address Setting</b> tab and press Save, or nothing will print here.
                    </div>
                  )}

                  {/* Scaled-down render of the actual slip: what you see is what prints */}
                  <div
                    className="border rounded-2 mt-2 overflow-hidden"
                    style={{ height: '150px', backgroundColor: '#ffffff', borderColor: 'var(--line)' }}
                  >
                    <div
                      style={{ width: '700px', transform: 'scale(0.30)', transformOrigin: 'top left', pointerEvents: 'none' }}
                      dangerouslySetInnerHTML={{
                        __html: generateSlipHtml(
                          { ...PREVIEW_TICKET, category: printCategory, headerOverride: activeHeaderMode },
                          activeCategoryTemplate,
                          printCategory
                        )
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column: full-size preview of the selected slip */}
            <div className="col-12 col-lg-7">
              <div className="card border-0 shadow-sm h-100" style={{ backgroundColor: '#ffffff', borderRadius: '8px', border: '1px solid var(--line)', overflow: 'hidden' }}>
                <div className="border-0 py-2.5 px-3 d-flex justify-content-between align-items-center flex-wrap gap-2" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                  <div className="d-flex align-items-center gap-2">
                    <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>🔍 Preview ({printCategory === 'DC' ? 'DC Print' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Standard Print'})</span>
                    <span className="badge bg-success-subtle text-success border border-success-subtle" style={{ fontSize: '0.68rem' }}>
                      {(TEMPLATE_CATALOGUE.find(t => t.id === activeCategoryTemplate) || {}).name || activeCategoryTemplate}
                    </span>
                  </div>
                  <div className="d-flex gap-2">
                    <button
                      className="btn btn-sm btn-outline-secondary fw-semibold py-0 px-2"
                      style={{ fontSize: '0.75rem' }}
                      onClick={() => setShowFullPreviewModal(true)}
                    >
                      Full Screen
                    </button>
                    <button
                      className="btn btn-sm btn-primary fw-semibold py-0 px-2"
                      style={{ fontSize: '0.75rem' }}
                      onClick={() => printTicket(PREVIEW_TICKET, activeCategoryTemplate, printCategory)}
                    >
                      🖨️ Test {printCategory === 'DC' ? 'DC Print' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Print'}
                    </button>
                  </div>
                </div>

                <div className="p-3 overflow-auto" style={{ backgroundColor: 'var(--surface-2)', maxHeight: '520px' }}>
                  <div className="border bg-white p-3 shadow-sm rounded-2 mx-auto w-100" style={{ maxWidth: '680px', minHeight: '420px', borderColor: 'var(--line)' }}>
                    <div dangerouslySetInnerHTML={{
                      __html: generateSlipHtml(
                        { ...PREVIEW_TICKET, category: printCategory, headerOverride: activeHeaderMode },
                        activeCategoryTemplate,
                        printCategory
                      )
                    }} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* FULL SCREEN TEMPLATE PREVIEW MODAL */}
      {showFullPreviewModal && (
        <div 
          className="position-fixed top-0 start-0 w-100 h-100 bg-dark bg-opacity-75 d-flex align-items-center justify-content-center p-3" 
          style={{ zIndex: 1050 }}
        >
          <div className="card shadow-lg w-100 h-100 max-vw-100 max-vh-100 d-flex flex-column" style={{ maxWidth: '900px', maxHeight: '90vh' }}>
            <div className="card-header bg-dark text-white d-flex justify-content-between align-items-center py-2 px-3">
              <span className="fw-bold">
                🔍 Full View ({printCategory === 'DC' ? 'DC Print' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Standard Print'}) — {(TEMPLATE_CATALOGUE.find(t => t.id === activeCategoryTemplate) || {}).name || activeCategoryTemplate}
              </span>
              <div className="d-flex gap-2">
                <button
                  className="btn btn-sm btn-success fw-bold px-3"
                  onClick={() => printTicket(PREVIEW_TICKET, activeCategoryTemplate, printCategory)}
                >
                  🖨️ Test {printCategory === 'DC' ? 'DC Print' : printCategory === 'GATE_PASS' ? 'Gate Pass' : 'Print'}
                </button>
                <button 
                  className="btn btn-sm btn-light fw-bold"
                  onClick={() => setShowFullPreviewModal(false)}
                >
                  ✕ Close
                </button>
              </div>
            </div>
            <div className="card-body overflow-auto p-4 bg-light d-flex justify-content-center align-items-start">
              <div className="bg-white p-4 shadow-sm border rounded-3 w-100" style={{ maxWidth: '720px' }}>
                <div dangerouslySetInnerHTML={{
                  __html: generateSlipHtml(
                    { ...PREVIEW_TICKET, category: printCategory, headerOverride: activeHeaderMode },
                    activeCategoryTemplate,
                    printCategory
                  )
                }} />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Address Setting (Matching Screenshot 1) */}
      {activeTab === 'address' && (
        <div className="card p-4" style={{ backgroundColor: '#D8E2DC', borderColor: '#5B8C5A', borderRadius: '4px' }}>
          <div className="d-flex flex-column gap-3 max-w-100">
            <div className="d-flex align-items-center gap-3">
              <label className="fw-bold text-dark text-nowrap" style={{ width: '150px', fontSize: '0.88rem' }}>Company Name</label>
              <input 
                className="form-control bg-white border border-secondary" 
                value={addressSettings.companyName} 
                onChange={(e) => setAddressSettings({ ...addressSettings, companyName: e.target.value })} 
              />
            </div>
            <div className="d-flex align-items-center gap-3">
              <label className="fw-bold text-dark text-nowrap" style={{ width: '150px', fontSize: '0.88rem' }}>Address Line 1 :</label>
              <input 
                className="form-control bg-white border border-secondary" 
                value={addressSettings.address1} 
                onChange={(e) => setAddressSettings({ ...addressSettings, address1: e.target.value })} 
              />
            </div>
            <div className="d-flex align-items-center gap-3">
              <label className="fw-bold text-dark text-nowrap" style={{ width: '150px', fontSize: '0.88rem' }}>Address Line 2 :</label>
              <input 
                className="form-control bg-white border border-secondary" 
                value={addressSettings.address2} 
                onChange={(e) => setAddressSettings({ ...addressSettings, address2: e.target.value })} 
              />
            </div>
            <div className="d-flex align-items-center gap-3">
              <label className="fw-bold text-dark text-nowrap" style={{ width: '150px', fontSize: '0.88rem' }}>Page A5 Landscape</label>
              <input 
                className="form-control bg-white border border-secondary" 
                placeholder="A5 Landscape Print Setting" 
                value={addressSettings.pageFormat ?? ''} 
                onChange={(e) => setAddressSettings({ ...addressSettings, pageFormat: e.target.value })} 
              />
            </div>

            <div className="d-flex justify-content-end align-items-center gap-3 mt-2">
              {addressSaved && (
                <span className="fw-bold text-success" style={{ fontSize: '0.82rem' }}>
                  ✔ Saved — reports will use this heading
                </span>
              )}
              <button
                className="btn fw-bold px-4 py-1 text-white shadow-sm"
                style={{ backgroundColor: '#C9A227', border: '1px solid #b38f20', minWidth: '100px' }}
                onClick={handleSaveAddress}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: Camera IP Settings */}
      {activeTab === 'camera' && (
        <div className="fluent-card p-3">
          <h6 className="fw-bold mb-3 border-bottom pb-2">Camera IP Settings</h6>
          <CameraManagement />
        </div>
      )}

      {/* TAB 6: RF IDs Adding (Matching Screenshot 2 1:1) */}
      {activeTab === 'rfid' && (
        <div className="row g-3 align-items-stretch">
          {/* Left Form Box */}
          <div className="col-12 col-md-4">
            <div className="card p-3 d-flex flex-column h-100" style={{ backgroundColor: '#D8E2DC', border: '2px solid #5B8C5A', borderRadius: '4px' }}>
              <form onSubmit={handleSaveRfid} className="d-flex flex-column h-100">
                <div className="mb-2">
                  <label className="form-label text-dark fw-bold mb-1" style={{ fontSize: '0.8rem' }}>CARD NUMBER</label>
                  <input 
                    className="form-control form-control-sm bg-white border border-secondary" 
                    value={rfidForm.cardNumber} 
                    onChange={(e) => setRfidForm({ ...rfidForm, cardNumber: e.target.value })} 
                  />
                </div>

                <div className="mb-2">
                  <label className="form-label text-dark fw-bold mb-1" style={{ fontSize: '0.8rem' }}>VEHICLE</label>
                  <input 
                    className="form-control form-control-sm bg-white border border-secondary" 
                    value={rfidForm.vehicle} 
                    onChange={(e) => setRfidForm({ ...rfidForm, vehicle: e.target.value })} 
                  />
                </div>

                <div className="mb-2">
                  <label className="form-label text-dark fw-bold mb-1" style={{ fontSize: '0.8rem' }}>MATERIAL</label>
                  <input 
                    className="form-control form-control-sm bg-white border border-secondary" 
                    value={rfidForm.material} 
                    onChange={(e) => setRfidForm({ ...rfidForm, material: e.target.value })} 
                  />
                </div>

                <div className="mb-3">
                  <label className="form-label text-dark fw-bold mb-1" style={{ fontSize: '0.8rem' }}>CONTRACTOR</label>
                  <select 
                    className="form-select form-select-sm bg-white border border-secondary" 
                    value={rfidForm.contractor} 
                    onChange={(e) => setRfidForm({ ...rfidForm, contractor: e.target.value })}
                  >
                    <option value="">Select Contractor</option>
                    {(() => {
                      const list = [...contractorsList];
                      if (rfidForm.contractor && !list.includes(rfidForm.contractor)) {
                        list.unshift(rfidForm.contractor);
                      }
                      return list.map((cName, idx) => (
                        <option key={idx} value={cName}>{cName}</option>
                      ));
                    })()}
                  </select>
                </div>

                <div className="d-flex gap-2 justify-content-center mt-auto">
                  <button type="submit" className="btn btn-sm fw-bold px-4 text-white shadow-sm" style={{ backgroundColor: '#C9A227', border: '1px solid #b38f20', minWidth: '80px' }}>Save</button>
                  <button type="button" className="btn btn-sm fw-bold px-4 text-white shadow-sm" style={{ backgroundColor: '#C84B4B', border: '1px solid #a83838', minWidth: '80px' }} onClick={() => setRfidForm({ cardNumber: '', vehicle: '', material: 'BOULDERS', contractor: '' })}>Delete</button>
                </div>
              </form>
            </div>
          </div>

          {/* Right Display Panel */}
          <div className="col-12 col-md-8">
            <div className="card p-3 d-flex flex-column h-100" style={{ backgroundColor: '#D8E2DC', border: '2px solid #5B8C5A', borderRadius: '4px' }}>
              <div className="table-responsive bg-white border border-secondary flex-grow-1 overflow-auto rounded-1" style={{ minHeight: '260px', maxHeight: '420px' }}>
                <table className="table table-bordered table-sm align-middle mb-0" style={{ fontSize: '0.82rem' }}>
                  <thead className="table-light text-secondary text-uppercase" style={{ fontSize: '0.75rem', backgroundColor: '#e9ecef' }}>
                    <tr>
                      <th style={{ width: '22%' }}>CARD NUMBER</th>
                      <th style={{ width: '25%' }}>VEHICLE</th>
                      <th style={{ width: '25%' }}>MATERIAL</th>
                      <th style={{ width: '20%' }}>CONTRACTOR</th>
                      <th style={{ width: '8%' }} className="text-center">ACTION</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rfidList.map((item) => (
                      <tr key={item.id}>
                        <td className="fw-bold">{item.cardNumber}</td>
                        <td>{item.vehicle}</td>
                        <td>{item.material}</td>
                        <td>{item.contractor || '—'}</td>
                        <td className="text-center">
                          <button className="btn btn-sm text-danger border-danger py-0 px-2" style={{ fontSize: '0.75rem', borderRadius: '10px' }} onClick={() => handleDeleteRfid(item.id)}>Del</button>
                        </td>
                      </tr>
                    ))}
                    {rfidList.length === 0 && (
                      <tr><td colSpan="5" className="text-center text-muted py-5">No registered RFID cards found.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 7: Transporter Vehicles (Matching Screenshot 3 1:1) */}
      {activeTab === 'transporter' && (
        <div className="row g-3 align-items-stretch">
          {/* Left Panel */}
          <div className="col-12 col-md-4">
            <div className="card p-3 d-flex flex-column h-100" style={{ backgroundColor: '#D8E2DC', border: '2px solid #5B8C5A', borderRadius: '4px' }}>
              <div className="mb-2">
                <label className="form-label text-dark fw-bold mb-1" style={{ fontSize: '0.8rem' }}>TRANSPORTER</label>
                <SearchableSelect
                  className="form-select-sm bg-white border border-secondary"
                  value={transporterForm.transporter}
                  onChange={(val) => setTransporterForm({ ...transporterForm, transporter: val })}
                  options={transportersMasterList}
                  placeholder="Select or enter Transporter..."
                  allowCustom={true}
                />
              </div>

              <div className="mb-3">
                <label className="form-label text-dark fw-bold mb-1" style={{ fontSize: '0.8rem' }}>VEHICLE</label>
                <SearchableSelect
                  className="form-select-sm bg-white border border-secondary"
                  value={transporterForm.vehicleNo}
                  onChange={(val) => setTransporterForm({ ...transporterForm, vehicleNo: (val || '').toUpperCase() })}
                  options={vehiclesMasterList}
                  placeholder="Select or enter Vehicle..."
                  allowCustom={true}
                />
              </div>

              <div className="d-flex gap-2 justify-content-center mt-auto">
                <button 
                  type="button" 
                  className="btn btn-sm fw-bold px-4 text-white shadow-sm" 
                  style={{ backgroundColor: '#C9A227', border: '1px solid #b38f20', minWidth: '80px' }}
                  onClick={async () => {
                    const trans = (transporterForm.transporter || '').trim();
                    const veh = (transporterForm.vehicleNo || '').trim().toUpperCase();
                    if (!trans || !veh) return;

                    if (api.saveTransporterVehicle) {
                      await api.saveTransporterVehicle({ transporter: trans, vehicleNo: veh });
                      const fresh = await api.getTransporterVehicles().catch(() => []);
                      if (Array.isArray(fresh) && fresh.length > 0) {
                        setTransporterList(fresh);
                        localStorage.setItem('noris_transporter_vehicles', JSON.stringify(fresh));
                      }
                    } else {
                      const existingIdx = transporterList.findIndex(
                        item => (item.vehicleNo || '').trim().toUpperCase() === veh
                      );
                      let updated;
                      if (existingIdx >= 0) {
                        updated = [...transporterList];
                        updated[existingIdx] = {
                          ...updated[existingIdx],
                          transporter: trans,
                          vehicleNo: veh,
                          updatedAt: new Date().toISOString()
                        };
                      } else {
                        const newEntry = {
                          id: Date.now(),
                          transporter: trans,
                          vehicleNo: veh,
                          createdAt: new Date().toISOString()
                        };
                        updated = [newEntry, ...transporterList];
                      }
                      setTransporterList(updated);
                      localStorage.setItem('noris_transporter_vehicles', JSON.stringify(updated));
                    }

                    window.dispatchEvent(new CustomEvent('noris-transporter-vehicles-changed'));
                    window.dispatchEvent(new Event('storage'));

                    setTransportersMasterList(prev => prev.includes(trans) ? prev : [...prev, trans]);
                    setVehiclesMasterList(prev => prev.includes(veh) ? prev : [...prev, veh].sort());
                    setTransporterForm({ transporter: '', vehicleNo: '', capacity: '' });
                  }}
                >
                  Save
                </button>
                <button 
                  type="button" 
                  className="btn btn-sm fw-bold px-4 text-white shadow-sm" 
                  style={{ backgroundColor: '#C84B4B', border: '1px solid #a83838', minWidth: '80px' }}
                  onClick={() => setTransporterForm({ transporter: '', vehicleNo: '', capacity: '' })}
                >
                  Delete
                </button>
              </div>
            </div>
          </div>

          {/* Right Panel */}
          <div className="col-12 col-md-8">
            <div className="card p-3 d-flex flex-column h-100" style={{ backgroundColor: '#D8E2DC', border: '2px solid #5B8C5A', borderRadius: '4px' }}>
              <div className="table-responsive bg-white border border-secondary flex-grow-1 overflow-auto rounded-1" style={{ minHeight: '260px', maxHeight: '420px' }}>
                <table className="table table-bordered table-sm align-middle mb-0" style={{ fontSize: '0.82rem' }}>
                  <thead className="table-light text-secondary text-uppercase" style={{ fontSize: '0.75rem', backgroundColor: '#e9ecef' }}>
                    <tr>
                      <th style={{ width: '45%' }}>TRANSPORTER</th>
                      <th style={{ width: '45%' }}>VEHICLE</th>
                      <th style={{ width: '10%' }} className="text-center">ACTION</th>
                    </tr>
                  </thead>
                  <tbody>
                    {transporterList.map(t => (
                      <tr key={t.id}>
                        <td className="fw-bold">{t.transporter}</td>
                        <td>{t.vehicleNo}</td>
                        <td className="text-center">
                          <button 
                            className="btn btn-sm text-danger border-danger py-0 px-2" 
                            style={{ fontSize: '0.75rem', borderRadius: '10px' }} 
                            onClick={async () => {
                              if (api.deleteTransporterVehicle) {
                                await api.deleteTransporterVehicle(t.id);
                                const fresh = await api.getTransporterVehicles().catch(() => []);
                                setTransporterList(fresh || []);
                                localStorage.setItem('noris_transporter_vehicles', JSON.stringify(fresh || []));
                              } else {
                                const updated = transporterList.filter(x => x.id !== t.id);
                                setTransporterList(updated);
                                localStorage.setItem('noris_transporter_vehicles', JSON.stringify(updated));
                              }
                              window.dispatchEvent(new CustomEvent('noris-transporter-vehicles-changed'));
                              window.dispatchEvent(new Event('storage'));
                            }}
                          >
                            Del
                          </button>
                        </td>
                      </tr>
                    ))}
                    {transporterList.length === 0 && (
                      <tr><td colSpan="3" className="text-center text-muted py-5">No transporter records registered.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 8: Get Old DC (Matching Screenshot 4 1:1) */}
      {activeTab === 'olddc' && (
        <div className="row g-3 align-items-stretch">
          {/* Left Box */}
          <div className="col-12 col-md-4">
            <div className="card p-3 d-flex flex-column h-100" style={{ backgroundColor: '#D8E2DC', border: '2px solid #5B8C5A', borderRadius: '4px' }}>
              <form onSubmit={handleSearchOldDc} className="d-flex flex-column h-100">
                <div className="d-flex align-items-center gap-2 mb-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '90px', fontSize: '0.82rem' }}>DC Number :</label>
                  <input 
                    className="form-control form-control-sm bg-white border border-secondary" 
                    value={searchDc} 
                    onChange={(e) => setSearchDc(e.target.value)} 
                  />
                </div>

                <div className="d-flex align-items-center gap-2 mb-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '90px', fontSize: '0.82rem' }}>Date</label>
                  <input 
                    type="text" 
                    className="form-control form-control-sm bg-white border border-secondary" 
                    defaultValue="21-07-2026" 
                  />
                </div>

                <div className="d-flex align-items-center gap-2 mb-3">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '90px', fontSize: '0.82rem' }}>Type :</label>
                  <select className="form-select form-select-sm bg-white border border-secondary">
                    <option value="All">All Transactions</option>
                    <option value="Sales">Sales Weighment</option>
                    <option value="Boulders">Boulders</option>
                  </select>
                </div>

                <div className="d-flex justify-content-end mt-auto">
                  <button 
                    type="submit" 
                    className="btn btn-sm fw-bold px-4 text-white" 
                    style={{ backgroundColor: '#C84B4B', border: '1px solid #666', minWidth: '70px' }}
                  >
                    Get
                  </button>
                </div>
              </form>
            </div>
          </div>

          {/* Right Display Box */}
          <div className="col-12 col-md-8">
            <div className="card p-3 d-flex flex-column h-100" style={{ backgroundColor: '#D8E2DC', border: '2px solid #5B8C5A', borderRadius: '4px' }}>
              <div className="d-flex flex-column gap-2 mb-3">
                <div className="d-flex align-items-center gap-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '100px', fontSize: '0.82rem' }}>Vehicle :</label>
                  <input className="form-control form-control-sm bg-white border border-secondary" value={oldDcResult?.vehicle || ''} readOnly />
                </div>

                <div className="d-flex align-items-center gap-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '100px', fontSize: '0.82rem' }}>Party :</label>
                  <input className="form-control form-control-sm bg-white border border-secondary" value={oldDcResult?.contractor || oldDcResult?.party || ''} readOnly />
                </div>

                <div className="d-flex align-items-center gap-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '100px', fontSize: '0.82rem' }}>Material :</label>
                  <input className="form-control form-control-sm bg-white border border-secondary" value={oldDcResult?.material || ''} readOnly />
                </div>

                <div className="d-flex align-items-center gap-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '100px', fontSize: '0.82rem' }}>Source :</label>
                  <input className="form-control form-control-sm bg-white border border-secondary" value="BMW Quarry" readOnly />
                </div>

                <div className="d-flex align-items-center gap-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '100px', fontSize: '0.82rem' }}>Destination :</label>
                  <input className="form-control form-control-sm bg-white border border-secondary" value="Stock Yard" readOnly />
                </div>

                <div className="d-flex align-items-center gap-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '100px', fontSize: '0.82rem' }}>Gross :</label>
                  <input className="form-control form-control-sm bg-white border border-secondary" value={oldDcResult?.gross || ''} readOnly />
                </div>

                <div className="d-flex align-items-center gap-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '100px', fontSize: '0.82rem' }}>Tare :</label>
                  <input className="form-control form-control-sm bg-white border border-secondary" value={oldDcResult?.tare || ''} readOnly />
                </div>

                <div className="d-flex align-items-center gap-2">
                  <label className="fw-bold text-dark text-nowrap" style={{ width: '100px', fontSize: '0.82rem' }}>Nett :</label>
                  <input className="form-control form-control-sm bg-white border border-secondary fw-bold" value={oldDcResult?.net || ''} readOnly />
                </div>
              </div>

              <div className="d-flex gap-2 justify-content-center mt-auto">
                <button 
                  type="button" 
                  className="btn btn-sm fw-bold px-3 text-white" 
                  style={{ backgroundColor: '#C84B4B', border: '1px solid #666' }}
                  onClick={() => printTicket({ dcNum: searchDc || '1', vehicle: oldDcResult?.vehicle || 'TEST', material: oldDcResult?.material || 'Gravel', party: oldDcResult?.party || 'BMW', gross: oldDcResult?.gross || '56750', tare: oldDcResult?.tare || '16500', net: oldDcResult?.net || '40250' })}
                >
                  Print Bill
                </button>
                <button 
                  type="button" 
                  className="btn btn-sm fw-bold px-3 text-white" 
                  style={{ backgroundColor: '#C84B4B', border: '1px solid #666' }}
                  onClick={() => printTicket({ dcNum: searchDc || '1', vehicle: oldDcResult?.vehicle || 'TEST', material: oldDcResult?.material || 'Gravel', party: oldDcResult?.party || 'BMW', gross: oldDcResult?.gross || '56750', tare: oldDcResult?.tare || '16500', net: oldDcResult?.net || '40250' })}
                >
                  DC Print
                </button>
                <button 
                  type="button" 
                  className="btn btn-sm fw-bold px-3 text-white" 
                  style={{ backgroundColor: '#C84B4B', border: '1px solid #666' }}
                  onClick={() => alert('Printing Gate Pass...')}
                >
                  Gate Pass
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB: Royalty Settings */}
      {activeTab === 'royalty' && (
        <div className="row g-3">
          <div className="col-12 col-md-8 col-lg-6">
            <div className="card shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden', background: '#ffffff', border: '1px solid var(--line)' }}>
              <div className="card-header border-0 py-2.5 px-3 d-flex justify-content-between align-items-center" style={{ backgroundColor: 'var(--surface-2)', borderBottom: '1.5px solid var(--line-soft)' }}>
                <span className="fw-bold" style={{ color: 'var(--ink)', fontSize: '0.88rem' }}>👑 Royalty Rates Configuration</span>
              </div>
              <div className="card-body p-4">
                <div className="mb-3">
                  <label className="form-label fw-bold" style={{ fontSize: '0.85rem' }}>Government Royalty Rate (₹ / Tonne or Unit)</label>
                  <input
                    type="number"
                    step="any"
                    className="form-control"
                    value={govRoyaltyRate}
                    onChange={(e) => setGovRoyaltyRate(e.target.value)}
                    placeholder="Enter Government Royalty Rate"
                  />
                  <div className="form-text text-muted" style={{ fontSize: '0.75rem' }}>Applied automatically when 'Government' royalty type is selected in Sales.</div>
                </div>
                <div className="mb-3">
                  <label className="form-label fw-bold" style={{ fontSize: '0.85rem' }}>General Royalty Rate (₹ / Tonne or Unit)</label>
                  <input
                    type="number"
                    step="any"
                    className="form-control"
                    value={genRoyaltyRate}
                    onChange={(e) => setGenRoyaltyRate(e.target.value)}
                    placeholder="Enter General Royalty Rate"
                  />
                  <div className="form-text text-muted" style={{ fontSize: '0.75rem' }}>Applied automatically when 'General' royalty type is selected in Sales.</div>
                </div>
                <button
                  type="button"
                  className="btn btn-dark fw-bold px-4"
                  onClick={handleSaveRoyaltySettings}
                >
                  Save Royalty Rates
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* BOULDERS MANUAL ENTRY PASSWORD VERIFICATION MODAL (NORIS@123) */}
      {showBouldersPasswordModal && (
        <div
          className="position-fixed top-0 start-0 w-100 h-100 bg-dark bg-opacity-75 d-flex align-items-center justify-content-center p-3 animate-fade-in"
          style={{ zIndex: 1100 }}
        >
          <div className="card shadow-lg border-0 w-100" style={{ maxWidth: '440px', borderRadius: '10px', overflow: 'hidden' }}>
            <div className="card-header bg-dark text-white d-flex justify-content-between align-items-center py-2.5 px-3">
              <span className="fw-bold d-flex align-items-center gap-2" style={{ fontSize: '0.92rem' }}>
                🔐 Security Verification
              </span>
              <button
                type="button"
                className="btn-close btn-close-white"
                onClick={() => {
                  setShowBouldersPasswordModal(false);
                  setBouldersPasswordInput('');
                  setBouldersPasswordError('');
                }}
              ></button>
            </div>
            <div className="card-body p-4">
              <p className="text-secondary small mb-3">
                Please enter the administrative password to <strong>{bouldersTargetState ? 'ENABLE' : 'DISABLE'}</strong> manual weight entry for Boulders.
              </p>

              <div className="mb-3">
                <label className="form-label fw-semibold text-dark small mb-1">
                  Password
                </label>
                <div className="input-group">
                  <input
                    type={showBouldersPasswordText ? 'text' : 'password'}
                    className={`form-control form-control-sm ${bouldersPasswordError ? 'is-invalid' : ''}`}
                    placeholder="Enter password..."
                    value={bouldersPasswordInput}
                    onChange={(e) => {
                      setBouldersPasswordInput(e.target.value);
                      if (bouldersPasswordError) setBouldersPasswordError('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleConfirmBouldersPassword();
                    }}
                    autoFocus
                  />
                  <button
                    type="button"
                    className="btn btn-outline-secondary btn-sm"
                    onClick={() => setShowBouldersPasswordText(!showBouldersPasswordText)}
                    title={showBouldersPasswordText ? "Hide Password" : "Show Password"}
                  >
                    {showBouldersPasswordText ? '👁️' : '🔒'}
                  </button>
                </div>
                {bouldersPasswordError && (
                  <div className="text-danger small mt-1.5 fw-semibold d-flex align-items-center gap-1">
                    ⚠️ {bouldersPasswordError}
                  </div>
                )}
              </div>

              <div className="d-flex justify-content-end gap-2 mt-4">
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary px-3"
                  onClick={() => {
                    setShowBouldersPasswordModal(false);
                    setBouldersPasswordInput('');
                    setBouldersPasswordError('');
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary px-4 fw-semibold"
                  style={{ backgroundColor: '#C9A227', borderColor: '#C9A227', color: '#1a1a1a' }}
                  onClick={handleConfirmBouldersPassword}
                >
                  Confirm &amp; Apply
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
