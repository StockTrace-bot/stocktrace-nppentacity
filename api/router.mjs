// StockTrace Compact — source V4.3.2 + Navigation & Reporting Final
// Runtime bundle: server modules are isolated in lexical scopes; no credentials embedded.
// Section 1: built-in dependencies and shared libraries.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

// ===== Shared library: stocktrace-config =====

/**
 * StockTrace single source of truth for external integration targets.
 *
 * Preferred Vercel setting (one value for all four destinations):
 * STOCKTRACE_INTEGRATION_TARGETS_JSON={
 *   "drive":{"r1FolderId":"...","intakeFolderId":"..."},
 *   "sheets":{"r1SpreadsheetId":"...","intakeSpreadsheetId":"..."}
 * }
 *
 * Existing credential variables remain server-side and are intentionally not
 * duplicated into this JSON. Legacy target variables remain supported only as
 * a backward-compatible fallback when the JSON variable is absent.
 */
const ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;

function configError(message, code = 'INTEGRATION_CONFIG_INVALID') {
  return Object.assign(new Error(message), { status: 503, code });
}

function readTargets() {
  const raw = String(process.env.STOCKTRACE_INTEGRATION_TARGETS_JSON || '').trim();
  if (raw) {
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { throw configError('STOCKTRACE_INTEGRATION_TARGETS_JSON bukan JSON valid.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw configError('STOCKTRACE_INTEGRATION_TARGETS_JSON harus berupa objek JSON.');
    }
    return {
      source: 'STOCKTRACE_INTEGRATION_TARGETS_JSON',
      drive: {
        r1FolderId: String(parsed.drive?.r1FolderId || '').trim(),
        intakeFolderId: String(parsed.drive?.intakeFolderId || '').trim()
      },
      sheets: {
        r1SpreadsheetId: String(parsed.sheets?.r1SpreadsheetId || '').trim(),
        intakeSpreadsheetId: String(parsed.sheets?.intakeSpreadsheetId || '').trim()
      }
    };
  }
  return {
    source: 'legacy_environment_variables',
    drive: {
      r1FolderId: String(process.env.GOOGLE_DRIVE_FOLDER_ID || '').trim(),
      intakeFolderId: String(process.env.GOOGLE_DRIVE_INTAKE_FOLDER_ID || '').trim()
    },
    sheets: {
      r1SpreadsheetId: String(process.env.GOOGLE_SHEETS_SPREADSHEET_ID || '').trim(),
      intakeSpreadsheetId: String(process.env.GOOGLE_SHEETS_PENERIMAAN_SPREADSHEET_ID || '').trim()
    }
  };
}

function validateId(value, label) {
  if (!ID_PATTERN.test(value || '')) {
    throw configError(`${label} belum valid. Masukkan ID saja, bukan URL lengkap.`, 'INTEGRATION_TARGET_MISSING');
  }
  return value;
}

// Explicit one-workbook opt-in. Leaving this unset preserves the old routing.
export function getUnifiedSheetsId() {
  const id=String(process.env.STOCKTRACE_OPERATIONS_SPREADSHEET_ID||'').trim();
  return id?validateId(id,'Spreadsheet operasional'):null;
}

export function getIntegrationTargets() {
  const targets = readTargets();
  const unified=getUnifiedSheetsId();
  if(unified)targets.sheets={r1SpreadsheetId:unified,intakeSpreadsheetId:unified};
  for (const [key, label] of [
    ['r1FolderId', 'Folder Drive bukti kasus R1'],
    ['intakeFolderId', 'Folder Drive bukti penerimaan'],
    ['r1SpreadsheetId', 'Spreadsheet R1'],
    ['intakeSpreadsheetId', 'Spreadsheet penerimaan']
  ]) {
    const group = key.toLowerCase().includes('folder') ? targets.drive : targets.sheets;
    validateId(group[key], label);
  }
  if (targets.drive.r1FolderId === targets.drive.intakeFolderId) {
    throw configError('Folder Drive bukti kasus dan bukti penerimaan harus berbeda.', 'DRIVE_FOLDER_COLLISION');
  }
  if (!unified && targets.sheets.r1SpreadsheetId === targets.sheets.intakeSpreadsheetId) {
    throw configError('Spreadsheet R1 dan penerimaan harus berbeda sesuai pemetaan StockTrace V2.1.', 'SHEETS_TARGET_COLLISION');
  }
  return targets;
}

export function getDriveFolderId(kind) {
  const targets = readTargets();
  const value = kind === 'intake' ? targets.drive.intakeFolderId : kind === 'r1' ? targets.drive.r1FolderId : '';
  const label = kind === 'intake' ? 'Folder Drive bukti penerimaan' : 'Folder Drive bukti kasus R1';
  validateId(value, label);
  if (targets.drive.r1FolderId && targets.drive.intakeFolderId && targets.drive.r1FolderId === targets.drive.intakeFolderId) {
    throw configError('Folder Drive bukti kasus dan bukti penerimaan harus berbeda.', 'DRIVE_FOLDER_COLLISION');
  }
  return value;
}

export function getSheetsSpreadsheetId(kind) {
  const unified=getUnifiedSheetsId();
  if(unified&&['r1','intake','sales'].includes(kind))return unified;
  const targets = readTargets();
  const value = kind === 'intake' ? targets.sheets.intakeSpreadsheetId : kind === 'r1' ? targets.sheets.r1SpreadsheetId : '';
  const label = kind === 'intake' ? 'Spreadsheet penerimaan' : 'Spreadsheet R1';
  validateId(value, label);
  if (targets.sheets.r1SpreadsheetId && targets.sheets.intakeSpreadsheetId && targets.sheets.r1SpreadsheetId === targets.sheets.intakeSpreadsheetId) {
    throw configError('Spreadsheet R1 dan penerimaan harus berbeda sesuai pemetaan StockTrace V2.1.', 'SHEETS_TARGET_COLLISION');
  }
  return value;
}

export function getSupabaseConfig() {
  return {
    url: String(process.env.SUPABASE_URL || '').replace(/\/+$/, ''),
    publishableKey: String(process.env.SUPABASE_PUBLISHABLE_KEY || ''),
    serviceRoleKey: String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
  };
}

export function getGoogleOAuthConfig() {
  return {
    clientId: String(process.env.GOOGLE_CLIENT_ID || ''),
    clientSecret: String(process.env.GOOGLE_CLIENT_SECRET || ''),
    refreshToken: String(process.env.GOOGLE_REFRESH_TOKEN || '')
  };
}

export function getGoogleSheetsServiceAccount() {
  let credentials;
  try { credentials = JSON.parse(process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON || ''); }
  catch { throw configError('GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON bukan JSON valid.', 'GOOGLE_CREDENTIALS_BAD_JSON'); }
  if (credentials?.type !== 'service_account' || !credentials.private_key || !credentials.client_email) {
    throw configError('JSON Service Account tidak memuat type, private_key, atau client_email.', 'GOOGLE_CREDENTIALS_INCOMPLETE');
  }
  return credentials;
}

export function getWebhookSecret() {
  return String(process.env.STOCKTRACE_SHEETS_WEBHOOK_SECRET || '');
}

export function integrationHealth() {
  const targets = readTargets();
  const unifiedRequested=!!String(process.env.STOCKTRACE_OPERATIONS_SPREADSHEET_ID||'').trim();
  let unified=null;try{unified=getUnifiedSheetsId();}catch{}
  if(unified)targets.sheets={r1SpreadsheetId:unified,intakeSpreadsheetId:unified};
  const supabase = getSupabaseConfig();
  const oauth = getGoogleOAuthConfig();
  let serviceAccountReady = false;
  try { getGoogleSheetsServiceAccount(); serviceAccountReady = true; } catch { /* redacted health only */ }
  const valid = value => ID_PATTERN.test(value || '');
  const fingerprint = value => value ? `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 12)}` : null;
  const projectRef = (() => {
    try { return new URL(supabase.url).hostname.split('.')[0] || null; } catch { return null; }
  })();
  const driveDistinct = !!targets.drive.r1FolderId && !!targets.drive.intakeFolderId && targets.drive.r1FolderId !== targets.drive.intakeFolderId;
  const sheetsDistinct = !!targets.sheets.r1SpreadsheetId && !!targets.sheets.intakeSpreadsheetId && targets.sheets.r1SpreadsheetId !== targets.sheets.intakeSpreadsheetId;
  const checks = {
    supabase: !!supabase.url && !!supabase.publishableKey,
    supabaseServiceRole: !!supabase.serviceRoleKey,
    googleOAuth: !!oauth.clientId && !!oauth.clientSecret && !!oauth.refreshToken,
    googleSheetsServiceAccount: serviceAccountReady,
    webhookSecret: !!getWebhookSecret(),
    driveR1: valid(targets.drive.r1FolderId),
    driveIntake: valid(targets.drive.intakeFolderId),
    driveFoldersDistinct: driveDistinct,
    sheetsR1: valid(targets.sheets.r1SpreadsheetId),
    sheetsIntake: valid(targets.sheets.intakeSpreadsheetId),
    sheetsRouting: unifiedRequested?!!unified:sheetsDistinct
  };
  return {
    ok: Object.values(checks).every(Boolean),
    environment: process.env.VERCEL_ENV || 'local',
    targetConfigSource: targets.source,
    sheetsMode: unifiedRequested?'unified':'legacy',
    supabaseProjectRef: projectRef,
    checks,
    fingerprints: {
      driveR1: fingerprint(targets.drive.r1FolderId),
      driveIntake: fingerprint(targets.drive.intakeFolderId),
      sheetsR1: fingerprint(targets.sheets.r1SpreadsheetId),
      sheetsIntake: fingerprint(targets.sheets.intakeSpreadsheetId)
    }
  };
}


// ===== Shared library: report-docx =====

const xml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
}[ch]));

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(value, 'utf8');
    const compressed = deflateRawSync(data);
    const checksum = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0x21, 12);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    header.writeUInt16LE(0, 28);
    local.push(header, nameBytes, compressed);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0, 12);
    c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(checksum, 16);
    c.writeUInt32LE(compressed.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBytes.length, 28);
    c.writeUInt16LE(0, 30);
    c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34);
    c.writeUInt16LE(0, 36);
    c.writeUInt32LE(0, 38);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBytes);
    offset += header.length + nameBytes.length + compressed.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
  const count = Object.keys(entries).length;
  end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...local, centralBytes, end]);
}

function run(text, { bold = false, italic = false, size = 22 } = {}) {
  const parts=String(text ?? '').split('\n');
  const content=parts.map((part,index)=>`${index?'<w:br/>':''}<w:t xml:space="preserve">${xml(part)}</w:t>`).join('');
  return `<w:r><w:rPr>${bold ? '<w:b/>' : ''}${italic ? '<w:i/>' : ''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>${content}</w:r>`;
}
function paragraph(text = '', options = {}) {
  const { align = 'left', bold = false, italic = false, size = 22, before = 0, after = 80, bottomBorder = false } = options;
  const pPr = `<w:pPr><w:spacing w:before="${before}" w:after="${after}" w:line="276" w:lineRule="auto"/>${align !== 'left' ? `<w:jc w:val="${align}"/>` : ''}${bottomBorder ? '<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="3" w:color="000000"/></w:pBdr>' : ''}</w:pPr>`;
  return `<w:p>${pPr}${text === '' ? '<w:r><w:t></w:t></w:r>' : run(text, { bold, italic, size })}</w:p>`;
}
function table(rows, widths, { header = true } = {}) {
  const borders = '<w:tblBorders><w:top w:val="single" w:sz="6" w:color="000000"/><w:left w:val="single" w:sz="6" w:color="000000"/><w:bottom w:val="single" w:sz="6" w:color="000000"/><w:right w:val="single" w:sz="6" w:color="000000"/><w:insideH w:val="single" w:sz="4" w:color="000000"/><w:insideV w:val="single" w:sz="4" w:color="000000"/></w:tblBorders>';
  const grid = widths.map(w => `<w:gridCol w:w="${w}"/>`).join('');
  const trs = rows.map((row, ri) => `<w:tr><w:trPr><w:cantSplit/>${ri === 0 && header ? '<w:tblHeader/>' : ''}</w:trPr>${row.map((cell, ci) => {
    const text = typeof cell === 'object' && cell !== null ? cell.text : cell;
    const align = typeof cell === 'object' && cell !== null ? cell.align || 'left' : 'left';
    const bold = ri === 0 && header || Boolean(typeof cell === 'object' && cell?.bold);
    return `<w:tc><w:tcPr><w:tcW w:w="${widths[ci]}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${paragraph(text, { bold, align, size: 18, after: 20 })}</w:tc>`;
  }).join('')}</w:tr>`).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="9600" w:type="dxa"/><w:tblLayout w:type="fixed"/>${borders}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${trs}</w:tbl>`;
}
function section(title) { return paragraph(title, { bold: true, size: 22, before: 140, after: 50 }); }
function value(value, fallback = '—') { const s = String(value ?? '').trim(); return s || fallback; }
function wita(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Makassar', dateStyle: 'long', timeStyle: 'short' }).format(d) + ' WITA';
}

export function buildReportDocx({ report, reporterName, evidence = [], history = [], version = 1 }) {
  const caseId = value(report?.id_kasus);
  const diff = Number(report?.selisih || 0);
  const status = value(report?.status_kasus, 'Baru Dilaporkan');
  const evidenceRows = evidence.length
    ? evidence.map((f, i) => [`${i + 1}`, value(f.nama_file_asli), value(f.drive_view_url || (f.drive_file_id ? `https://drive.google.com/file/d/${f.drive_file_id}/view` : 'Tautan tidak tersedia'))])
    : [['—', 'Belum ada bukti yang dilampirkan', '—']];
  const historyText = history.length
    ? history.map(h => `${wita(h.waktu_aksi)} — ${value(h.aksi)}: ${value(h.catatan)}`).join('\n')
    : 'Belum ada tindakan lanjutan yang dicatat.';
  const body = [
    paragraph('NADA PUSPITA', { align: 'center', bold: true, size: 26, after: 20 }),
    paragraph('PENTACITY BALIKPAPAN', { align: 'center', bold: true, size: 22, after: 90, bottomBorder: true }),
    paragraph('LAPORAN SELISIH STOK BARANG', { align: 'center', bold: true, size: 30, after: 30 }),
    paragraph(`Nomor Laporan: ${caseId}  |  Versi Dokumen: ${version}`, { align: 'center', size: 18, after: 120 }),
    section('A. IDENTITAS LAPORAN'),
    table([
      [{text:'Tanggal laporan',bold:true}, wita(report?.created_at), {text:'Lokasi toko',bold:true}, 'Pentacity Balikpapan'],
      [{text:'Pelapor',bold:true}, value(reporterName), {text:'PIC penanganan',bold:true}, value(report?.pic_nama, 'Belum ditugaskan')],
      [{text:'Status laporan',bold:true}, status, {text:'Tanggal dokumen',bold:true}, wita(new Date().toISOString())],
      [{text:'Referensi penerimaan',bold:true}, value(report?.source_intake_id, 'Tidak terkait'), {text:'ID laporan',bold:true}, caseId]
    ], [1750, 3050, 1750, 3050], { header: false }),
    section('B. RINCIAN SELISIH STOK'),
    table([
      ['No.', 'SKU', 'Nama Produk', 'Stok Menurut Sistem', 'Stok Fisik', 'Selisih', 'Satuan'],
      ['1', value(report?.sku_produk), value(report?.nama_produk), String(report?.stok_sistem ?? 0), String(report?.stok_fisik ?? 0), `${diff > 0 ? '+' : ''}${diff}`, 'pcs']
    ], [500, 1350, 2450, 1500, 1200, 1200, 1400]),
    paragraph('Selisih dihitung dari stok fisik dikurangi stok menurut sistem. Nilai negatif menunjukkan kekurangan dan nilai positif menunjukkan kelebihan.', { italic: true, size: 18, before: 35, after: 60 }),
    section('C. DUGAAN PENYEBAB'),
    paragraph(value(report?.dugaan_penyebab), { size: 20, after: 80 }),
    section('D. KRONOLOGI PEMERIKSAAN'),
    paragraph(value(report?.kronologi), { size: 20, after: 80 }),
    section('E. TINDAKAN DAN TINDAK LANJUT'),
    paragraph(historyText, { size: 19, after: 80 }),
    paragraph(`Status penanganan: ${status}`, { size: 20, after: 80 }),
    section('F. BUKTI PENDUKUNG'),
    table([['No.', 'Nama berkas / jenis bukti', 'Tautan Google Drive'], ...evidenceRows], [500, 3600, 5500]),
    paragraph('Dokumen ini dibuat dari data pemeriksaan yang tercatat pada StockTrace untuk keperluan pemeriksaan dan tindak lanjut selisih stok.', { italic: true, size: 18, before: 100, after: 120 }),
    section('G. PEMERIKSAAN DAN PENGESAHAN'),
    table([
      [{text:'Dibuat oleh,\nPelapor',bold:true}, {text:'Diperiksa oleh,\nLeader',bold:true}, {text:'Disetujui oleh,\n(Jika diperlukan)',bold:true}],
      ['\n\n\n' + value(reporterName) + '\nTanggal: __________________', '\n\n\n' + value(report?.reviewerName, 'Belum diperiksa') + '\nTanggal: __________________', '\n\n\n__________________\nTanggal: __________________']
    ], [3200, 3200, 3200], { header: false })
  ].join('');

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="900" w:right="900" w:bottom="900" w:left="900" w:header="400" w:footer="400" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/><w:color w:val="000000"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`;
  const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="16"/></w:rPr><w:t>StockTrace | Laporan Selisih Stok | Halaman </w:t></w:r><w:fldSimple w:instr="PAGE"/></w:p></w:ftr>`;
  return zip({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>`,
    'word/document.xml': documentXml,
    'word/styles.xml': stylesXml,
    'word/footer1.xml': footerXml,
    'docProps/core.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Laporan Selisih Stok ${xml(caseId)}</dc:title><dc:creator>StockTrace</dc:creator></cp:coreProperties>`,
    'docProps/app.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>StockTrace</Application></Properties>`
  });
}


// ===== API module: account-password =====
const handler_account_password = (() => {
// StockTrace V2 Account Security. Only self-change, no public administrative reset.

// Server controls old-password proof and flags; service-role key stays in Vercel.
const NO_STORE={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const reply=(data,status=200)=>Response.json(data,{status,headers:NO_STORE});
const denied=(status=401)=>reply({error:status===429?'Terlalu banyak percobaan, coba nanti.':'Akses ditolak atau kata sandi tidak sesuai.'},status);
const emailPattern=/^[^\s@]+@[^\s@]+$/;
return {async fetch(req){
 if(!['GET','POST'].includes(req.method))return reply({error:'Method tidak didukung.'},405);
 const supabase=getSupabaseConfig();if(!supabase.url||!supabase.serviceRoleKey||!supabase.publishableKey)return reply({error:'Keamanan akun belum dikonfigurasi.'},503);
 if(req.method==='POST'){
  const origin=req.headers.get('origin');if(origin&&origin!==new URL(req.url).origin)return denied(403);
  if(Number(req.headers.get('content-length')||'0')>2048)return denied(413);
  if(!(req.headers.get('content-type')||'').includes('application/json'))return denied(415);
 }
 const token=(req.headers.get('authorization')||'').match(/^Bearer\s+(.+)$/i)?.[1];if(!token)return denied();
 const root=supabase.url;
 const sk=supabase.serviceRoleKey;
 const adm=sk.startsWith('sb_secret_')?{apikey:sk}:{apikey:sk,Authorization:`Bearer ${sk}`};
 try{
  const r=await fetch(root+'/auth/v1/user',{headers:{apikey:supabase.publishableKey,Authorization:`Bearer ${token}`}});
  if(!r.ok)return denied();const user=await r.json();if(!/^[0-9a-f-]{36}$/i.test(user?.id||''))return denied();
  const secUrl=root+'/rest/v1/stocktrace_account_security?id_user=eq.'+encodeURIComponent(user.id);
  const stateRes=await fetch(secUrl+'&select=must_change_password,last_password_change_at',{headers:adm});
  if(!stateRes.ok)return reply({error:'Migrasi Keamanan Akun belum siap.'},503);
  const rows=await stateRes.json();if(!Array.isArray(rows)||rows.length!==1)return reply({error:'Status akun belum disiapkan oleh administrator.'},503);
  if(req.method==='GET')return reply({must_change_password:rows[0].must_change_password,last_password_change_at:rows[0].last_password_change_at});
  const body=await req.json();const current=body.current_password,next=body.new_password;
  if(typeof current!=='string'||current.length<1||current.length>256||typeof next!=='string'||next.length<12||next.length>128||current===next)return reply({error:'Kata sandi baru harus berbeda dan terdiri dari 12–128 karakter.'},400);
  const limit=await fetch(root+'/rest/v1/rpc/stocktrace_password_gate',{method:'POST',headers:{...adm,'Content-Type':'application/json'},body:JSON.stringify({p_user_id:user.id})});
  if(!limit.ok)return reply({error:'Pembatas percobaan password belum tersedia.'},503);
  if(await limit.json()!==true)return denied(429);
  // Admin user lookup is server-side only. No email sent to the client.
  const u=await fetch(root+'/auth/v1/admin/users/'+encodeURIComponent(user.id),{headers:adm});
  if(!u.ok)return denied();const data=await u.json();const email=data?.email;
  if(!emailPattern.test(email||''))return reply({error:'Identitas internal belum siap.'},503);
  const check=await fetch(root+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:supabase.publishableKey,'Content-Type':'application/json'},body:JSON.stringify({email,password:current})});
  if(!check.ok)return denied();const signed=await check.json().catch(()=>({}));if(signed.user?.id!==user.id)return denied();
  // Only after successfully authenticating the current password may the server update it.
  const update=await fetch(root+'/auth/v1/admin/users/'+encodeURIComponent(user.id),{method:'PUT',headers:{...adm,'Content-Type':'application/json'},body:JSON.stringify({password:next})});
  if(!update.ok)return reply({error:'Penggantian kata sandi gagal. Hubungi administrator.'},502);
  const release=await fetch(secUrl,{method:'PATCH',headers:{...adm,'Content-Type':'application/json','Prefer':'return=representation'},body:JSON.stringify({must_change_password:false,last_password_change_at:new Date().toISOString(),updated_at:new Date().toISOString()})});
  if(!release.ok)return reply({error:'Kata sandi sudah diganti, tetapi status keamanan belum sinkron. Hubungi administrator tanpa membagikan password.'},502);
  return reply({ok:true});
 }catch(err){console.error('StockTrace account security',err?.message||'error');return reply({error:'Layanan keamanan akun belum tersedia.'},503);}
}};

})();


// ===== API module: drive-delete =====
const handler_drive_delete = (() => {
// StockTrace V2.2.1 — reversible Drive archive-folder move/restore plus verified DELETE-to-Trash.
// Archived evidence is moved out of the active upload folder into a managed subfolder:
// "ARSIP STOCKTRACE". Restore moves the same file back; no file bytes are copied or deleted.


const MAX_BODY_BYTES = 64 * 1024;
const ARCHIVE_FOLDER_NAME = 'ARSIP STOCKTRACE';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const TABLES = {
  evidence_files: {
    idField: 'id_kasus',
    folderKind: 'r1',
    appProperty: 'stocktrace_case',
    archiveKind: 'case_evidence',
    idPattern: /^ST-[A-Za-z0-9_-]{5,45}$/,
    label: 'bukti kasus R1'
  },
  stocktrace_intake_evidence: {
    idField: 'id_intake',
    folderKind: 'intake',
    appProperty: 'stocktrace_intake',
    archiveKind: 'intake_evidence',
    idPattern: /^IN-[0-9]{8}-[A-Z0-9]{12}$/,
    label: 'bukti penerimaan'
  }
};
const FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;

const json = (payload, status = 200) => Response.json(payload, {
  status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
});
const fail = (code, message, status) => json({ ok: false, code, message }, status);

function secretMatches(received, expected) {
  if (typeof received !== 'string' || typeof expected !== 'string' || !received || !expected) return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function folderFor(tableConfig) {
  try { return getDriveFolderId(tableConfig.folderKind); }
  catch (error) { throw Object.assign(new Error(error.message), { status: error.status || 503, code: error.code || 'DRIVE_FOLDER_CONFIG' }); }
}

function driveFailure(code, message, status = 502) {
  return Object.assign(new Error(message), { status, code });
}

async function googleAccessToken() {
  const oauth = getGoogleOAuthConfig();
  const form = new URLSearchParams({
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
    refresh_token: oauth.refreshToken,
    grant_type: 'refresh_token'
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    const reason = String(payload.error || `HTTP ${response.status}`).slice(0, 160);
    throw driveFailure('GOOGLE_OAUTH_FAILED', `Google OAuth gagal: ${reason}`, 502);
  }
  return payload.access_token;
}

async function driveRequest(url, token, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {})
    }
  });
}

async function readDriveJson(response, code, label) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const status = response.status === 403 ? 403 : response.status === 404 ? 404 : 502;
    throw driveFailure(code, `${label} gagal (HTTP ${response.status}).`, status);
  }
  return payload;
}

// Create the archive subfolder on first use. The folder is kept inside its matching
// active evidence folder, so R1 and Penerimaan remain separate. A same-name folder
// that was not created/marked by StockTrace is never adopted automatically.
async function findOrCreateArchiveFolder(parentId, token, archiveKind) {
  const listUrl = new URL('https://www.googleapis.com/drive/v3/files');
  listUrl.searchParams.set('q', `'${parentId}' in parents and name = '${ARCHIVE_FOLDER_NAME}' and mimeType = '${DRIVE_FOLDER_MIME}' and trashed = false`);
  listUrl.searchParams.set('pageSize', '100');
  listUrl.searchParams.set('fields', 'files(id,name,mimeType,parents,appProperties)');
  listUrl.searchParams.set('supportsAllDrives', 'true');
  listUrl.searchParams.set('includeItemsFromAllDrives', 'true');
  const listResponse = await driveRequest(listUrl.toString(), token);
  const listing = await readDriveJson(listResponse, 'DRIVE_ARCHIVE_FOLDER_LOOKUP_FAILED', 'Pemeriksaan folder arsip');
  const matches = (Array.isArray(listing.files) ? listing.files : []).filter(file =>
    file.name === ARCHIVE_FOLDER_NAME && file.mimeType === DRIVE_FOLDER_MIME &&
    Array.isArray(file.parents) && file.parents.includes(parentId)
  );

  if (matches.length > 1) {
    throw driveFailure('DRIVE_ARCHIVE_FOLDER_DUPLICATE', `Ditemukan lebih dari satu folder ${ARCHIVE_FOLDER_NAME}. Rapikan folder duplikat sebelum melanjutkan.`, 409);
  }
  if (matches.length === 1) {
    const folder = matches[0];
    const props = folder.appProperties || {};
    if (props.stocktrace_archive_folder !== 'true' ||
        props.stocktrace_archive_parent !== parentId ||
        props.stocktrace_archive_kind !== archiveKind) {
      throw driveFailure('DRIVE_ARCHIVE_FOLDER_CONFLICT', `Folder bernama ${ARCHIVE_FOLDER_NAME} sudah ada tetapi bukan folder arsip yang dibuat StockTrace. Ubah nama folder tersebut agar tidak tercampur dengan arsip aplikasi.`, 409);
    }
    if (!FILE_ID_PATTERN.test(String(folder.id || ''))) {
      throw driveFailure('DRIVE_ARCHIVE_FOLDER_INVALID', 'ID folder arsip Google Drive tidak valid.', 502);
    }
    return folder.id;
  }

  const createUrl = new URL('https://www.googleapis.com/drive/v3/files');
  createUrl.searchParams.set('supportsAllDrives', 'true');
  createUrl.searchParams.set('fields', 'id,name,mimeType,parents,appProperties');
  const createResponse = await driveRequest(createUrl.toString(), token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: ARCHIVE_FOLDER_NAME,
      mimeType: DRIVE_FOLDER_MIME,
      parents: [parentId],
      appProperties: {
        stocktrace_archive_folder: 'true',
        stocktrace_archive_parent: parentId,
        stocktrace_archive_kind: archiveKind
      }
    })
  });
  const created = await readDriveJson(createResponse, 'DRIVE_ARCHIVE_FOLDER_CREATE_FAILED', 'Pembuatan folder arsip');
  if (!FILE_ID_PATTERN.test(String(created.id || '')) ||
      created.mimeType !== DRIVE_FOLDER_MIME ||
      !Array.isArray(created.parents) || !created.parents.includes(parentId)) {
    throw driveFailure('DRIVE_ARCHIVE_FOLDER_CREATE_INVALID', 'Google Drive tidak mengembalikan folder arsip yang valid; file bukti tidak dipindahkan.', 502);
  }
  return created.id;
}

return {
  async fetch(request) {
    if (request.method !== 'POST') return fail('METHOD_NOT_ALLOWED', 'Gunakan POST.', 405);

    const oauth = getGoogleOAuthConfig();
    const missing = [
      ...(!getWebhookSecret() ? ['STOCKTRACE_SHEETS_WEBHOOK_SECRET'] : []),
      ...(!oauth.clientId ? ['GOOGLE_CLIENT_ID'] : []),
      ...(!oauth.clientSecret ? ['GOOGLE_CLIENT_SECRET'] : []),
      ...(!oauth.refreshToken ? ['GOOGLE_REFRESH_TOKEN'] : [])
    ];
    try { getDriveFolderId('r1'); getDriveFolderId('intake'); }
    catch (error) { missing.push(error.code || 'STOCKTRACE_INTEGRATION_TARGETS_JSON'); }
    if (missing.length) return fail('CONFIG_MISSING', `Konfigurasi integrasi belum lengkap: ${[...new Set(missing)].join(', ')}.`, 503);

    const length = Number(request.headers.get('content-length') || 0);
    if (length > MAX_BODY_BYTES) return fail('BODY_TOO_LARGE', 'Payload webhook terlalu besar.', 413);
    if (!(request.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
      return fail('INVALID_CONTENT_TYPE', 'Webhook harus mengirim application/json.', 415);
    }

    if (!secretMatches(
      request.headers.get('x-stocktrace-sync-secret') || '',
      getWebhookSecret()
    )) return fail('UNAUTHORIZED', 'Webhook tidak terautentikasi.', 401);

    try {
      let body;
      try { body = await request.json(); }
      catch { return fail('BAD_JSON', 'Payload webhook bukan JSON valid.', 400); }

      if (body?.schema !== 'public' || !['DELETE', 'UPDATE'].includes(body?.type) || !TABLES[body?.table]) {
        return fail('EVENT_NOT_SUPPORTED', 'Hanya event DELETE atau perubahan status arsip pada tabel bukti StockTrace yang diterima.', 400);
      }

      const config = TABLES[body.table];
      let action = 'delete';
      let record = body.old_record;

      if (body.type === 'UPDATE') {
        const oldRecord = body.old_record;
        const newRecord = body.record;
        if (!oldRecord || typeof oldRecord !== 'object' || !newRecord || typeof newRecord !== 'object') {
          return fail('UPDATE_RECORD_MISSING', 'Payload UPDATE harus memuat record dan old_record.', 400);
        }
        const wasArchived = Boolean(oldRecord.deleted_at);
        const isArchived = Boolean(newRecord.deleted_at);
        // A repeated UPDATE where both values are archived is also used by SQL 13
        // to reconcile evidence that was archived before Drive folder moves existed.
        if (!wasArchived && !isArchived) {
          return json({ ok: true, kind: 'drive_archive', table: body.table, action: 'no_status_change' });
        }
        action = isArchived ? 'archive' : 'restore';
        record = newRecord;
      }

      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        return fail('OLD_RECORD_MISSING', 'Payload webhook tidak memuat record yang valid.', 400);
      }

      const recordId = String(record[config.idField] || '').trim();
      if (!config.idPattern.test(recordId)) return fail('RECORD_ID_INVALID', 'ID kasus/penerimaan pada record tidak valid.', 400);

      const fileId = String(record.drive_file_id || '').trim();
      if (!fileId) return json({ ok: true, kind: action === 'delete' ? 'drive_delete' : 'drive_archive', table: body.table, action: 'no_drive_file_id' });
      if (!FILE_ID_PATTERN.test(fileId)) return fail('FILE_ID_INVALID', 'ID file Google Drive tidak valid.', 400);

      const rootFolderId = folderFor(config);
      const token = await googleAccessToken();
      const metadataUrl = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
      metadataUrl.searchParams.set('fields', 'id,name,description,parents,trashed,appProperties,mimeType');
      metadataUrl.searchParams.set('supportsAllDrives', 'true');
      const metadataResponse = await driveRequest(metadataUrl.toString(), token);

      if (metadataResponse.status === 404 || metadataResponse.status === 410) {
        return json({ ok: true, kind: action === 'delete' ? 'drive_delete' : 'drive_archive', table: body.table, action: 'already_missing' });
      }
      const metadata = await readDriveJson(metadataResponse, 'DRIVE_METADATA_FAILED', 'Pemeriksaan metadata file');

      if (metadata.trashed && action !== 'restore') {
        return json({ ok: true, kind: action === 'delete' ? 'drive_delete' : 'drive_archive', table: body.table, action: 'already_trashed' });
      }

      const props = metadata.appProperties || {};
      const expectedProperty = props[config.appProperty];
      const expectedPrefix = `${recordId}__`;
      const validStockTraceName = String(metadata.name || '').startsWith(expectedPrefix);
      const validDescription = String(metadata.description || '').includes('StockTrace');
      const validProperty = expectedProperty === undefined || expectedProperty === recordId;
      const storedOriginalParent = String(props.stocktrace_original_parent || '');
      const storedArchiveFolder = String(props.stocktrace_archive_folder || '');
      const parents = Array.isArray(metadata.parents) ? metadata.parents : [];
      const validRootParent = parents.includes(rootFolderId);
      const validStoredArchiveParent = storedOriginalParent === rootFolderId &&
        FILE_ID_PATTERN.test(storedArchiveFolder) && parents.includes(storedArchiveFolder);
      const restoreFromTrash = action === 'restore' && metadata.trashed === true;
      const restoreCanUseStoredParent = action === 'restore' && restoreFromTrash && storedOriginalParent === rootFolderId;

      if (!validStockTraceName || !validDescription || !validProperty) {
        console.error('StockTrace Drive operation refused: ownership metadata mismatch', {
          table: body.table, fileId, recordId, action,
          nameMatches: validStockTraceName,
          descriptionMatches: validDescription,
          appPropertyMatches: validProperty
        });
        return fail('DRIVE_FILE_NOT_OWNED', 'File tidak cocok dengan metadata StockTrace; tindakan dibatalkan.', 403);
      }

      if (action === 'delete') {
        if (!validRootParent && !validStoredArchiveParent) {
          return fail('DRIVE_FILE_NOT_OWNED', 'File tidak berada di folder aktif atau folder arsip StockTrace; tindakan dibatalkan.', 403);
        }
        const deleteUrl = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
        deleteUrl.searchParams.set('supportsAllDrives', 'true');
        deleteUrl.searchParams.set('fields', 'id,trashed,parents');
        const response = await driveRequest(deleteUrl.toString(), token, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trashed: true })
        });
        const result = await readDriveJson(response, 'DRIVE_TRASH_FAILED', 'Pemindahan file ke Bin');
        if (result.trashed !== true) {
          throw driveFailure('DRIVE_TRASH_FAILED', 'Google Drive tidak mengonfirmasi pemindahan file ke Bin.', 502);
        }
        return json({ ok: true, kind: 'drive_delete', table: body.table, action: 'moved_to_trash' });
      }

      const updateUrl = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
      updateUrl.searchParams.set('supportsAllDrives', 'true');
      updateUrl.searchParams.set('fields', 'id,trashed,appProperties,parents');

      let nextProperties = { ...props };
      let patchBody;
      let movedFolder = false;

      if (action === 'archive') {
        let archiveFolderId = '';
        if (validStoredArchiveParent) {
          archiveFolderId = storedArchiveFolder;
        } else if (validRootParent) {
          archiveFolderId = await findOrCreateArchiveFolder(rootFolderId, token, config.archiveKind);
        } else {
          return fail('DRIVE_FILE_NOT_OWNED', 'File tidak berada di folder bukti aktif atau folder arsip StockTrace; tindakan dibatalkan.', 403);
        }

        if (parents.includes(archiveFolderId)) {
          nextProperties.stocktrace_status = 'archived';
          patchBody = { appProperties: nextProperties };
        } else {
          updateUrl.searchParams.set('addParents', archiveFolderId);
          updateUrl.searchParams.set('removeParents', rootFolderId);
          nextProperties.stocktrace_status = 'archived';
          nextProperties.stocktrace_original_parent = rootFolderId;
          nextProperties.stocktrace_archive_folder = archiveFolderId;
          patchBody = { appProperties: nextProperties };
          movedFolder = true;
        }
      } else {
        // New archives are moved back from the managed subfolder. Older V2.2 archives
        // that were only marked in appProperties remain in the root and are activated there.
        const canRestoreFromArchive = validStoredArchiveParent;
        if (!validRootParent && !canRestoreFromArchive && !restoreCanUseStoredParent) {
          return fail('DRIVE_FILE_NOT_OWNED', 'File tidak berada di folder aktif atau folder arsip StockTrace; pemulihan dibatalkan.', 403);
        }
        if (canRestoreFromArchive) {
          updateUrl.searchParams.set('addParents', rootFolderId);
          updateUrl.searchParams.set('removeParents', storedArchiveFolder);
          movedFolder = true;
        } else if (restoreFromTrash && !validRootParent) {
          updateUrl.searchParams.set('addParents', rootFolderId);
        }
        nextProperties.stocktrace_status = 'active';
        patchBody = {
          ...(restoreFromTrash ? { trashed: false } : {}),
          appProperties: nextProperties
        };
      }

      const response = await driveRequest(updateUrl.toString(), token, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patchBody)
      });
      const result = await readDriveJson(response, 'DRIVE_ARCHIVE_UPDATE_FAILED', 'Pemindahan status/folder arsip');
      const resultingParents = Array.isArray(result.parents) ? result.parents : null;
      if (action === 'archive' && movedFolder && resultingParents && !resultingParents.includes(String(patchBody.appProperties.stocktrace_archive_folder))) {
        throw driveFailure('DRIVE_ARCHIVE_MOVE_UNCONFIRMED', 'Google Drive belum mengonfirmasi bahwa file masuk ke folder arsip.', 502);
      }
      if (action === 'restore' && (result.trashed === true || (movedFolder && resultingParents && !resultingParents.includes(rootFolderId)))) {
        throw driveFailure('DRIVE_ARCHIVE_RESTORE_UNCONFIRMED', 'Google Drive belum mengonfirmasi bahwa file kembali ke folder aktif.', 502);
      }

      return json({
        ok: true,
        kind: 'drive_archive',
        table: body.table,
        action: action === 'archive'
          ? (movedFolder ? 'moved_to_archive_folder' : 'already_in_archive_folder')
          : (movedFolder ? 'restored_to_active_folder' : 'restored_active')
      });
    } catch (error) {
      const status = Number(error.status) || 502;
      console.error('StockTrace Drive archive/delete operation failed:', error.code || 'UNEXPECTED', error.message);
      return fail(error.code || 'DRIVE_DELETE_FAILED',
        status === 500 ? 'Server gagal memproses penghapusan Drive. Periksa Vercel Logs.' : error.message,
        status);
    }
  }
};

})();


// ===== API module: drive-upload =====
const handler_drive_upload = (() => {
// StockTrace V2.1 — shared production/staging integration configuration.

// Google Drive upload uses the OAuth account that owns/has access to My Drive folders.
// Google Sheets may continue using GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON separately.
// JSON control messages only; file bytes travel directly from browser to Google Drive.

const MAX_BYTES = 100 * 1024 * 1024;
const ALLOWED = new Set([
  'jpg', 'jpeg', 'png', 'pdf', 'mp4', 'webm',
  'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt'
]);
const ROLES = new Set(['staff', 'leader', 'admin', 'store leader', 'store_leader']);

// Warm Vercel instances reuse short-lived Google OAuth tokens across uploads.
let googleTokenCache = null;
let googleTokenExpiresAt = 0;
let googleTokenCacheKey = '';
let googleTokenPending = null;
const folderAccessCache = new Map();

const json = (data, status = 200) => Response.json(data, {
  status,
  headers: {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }
});
const fail = (code, error, status) => json({ success: false, code, error }, status);
const driveError = (message, status = 502) => Object.assign(new Error(message), { status });

const validCase = id => /^ST-[A-Za-z0-9_-]{5,45}$/.test(id);
const validIntake = id => /^IN-[0-9]{8}-[A-Z0-9]{12}$/.test(id);
const cleanName = name => String(name || '')
  .replace(/[\\/\x00-\x1f<>:"|?*]/g, '_')
  .trim()
  .slice(0, 120);
const validFileId = id => /^[A-Za-z0-9_-]{10,128}$/.test(id);
const validSize = n => Number.isSafeInteger(n) && n > 0 && n <= MAX_BYTES;

function folderFor(isIntake) {
  try { return getDriveFolderId(isIntake ? 'intake' : 'r1'); }
  catch (error) { throw driveError(error.message, error.status || 503); }
}

async function googleToken() {
  const oauth = getGoogleOAuthConfig();
  const cacheKey = [oauth.clientId, oauth.clientSecret, oauth.refreshToken].join('\u0000');
  if (googleTokenCache && googleTokenCacheKey === cacheKey && Date.now() < googleTokenExpiresAt - 60000) {
    return googleTokenCache;
  }
  if (googleTokenPending?.key === cacheKey) return googleTokenPending.promise;

  const promise = (async () => {
    const body = new URLSearchParams({
      client_id: oauth.clientId,
      client_secret: oauth.clientSecret,
      refresh_token: oauth.refreshToken,
      grant_type: 'refresh_token'
    });
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.access_token) {
      const reason = String(result.error_description || result.error || `HTTP ${response.status}`).slice(0, 220);
      console.error('StockTrace OAuth token refresh failed:', response.status, reason);
      throw driveError(`OAuth Google gagal: ${reason}. Pastikan refresh token berasal dari akun pemilik folder dan memiliki scope Google Drive.`, 502);
    }
    googleTokenCache = result.access_token;
    googleTokenCacheKey = cacheKey;
    googleTokenExpiresAt = Date.now() + Math.max(60, Number(result.expires_in) || 3600) * 1000;
    return googleTokenCache;
  })();
  googleTokenPending = { key: cacheKey, promise };
  try {
    return await promise;
  } finally {
    if (googleTokenPending?.promise === promise) googleTokenPending = null;
  }
}

async function googleDriveRequest(url, token, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {})
    }
  });
}

async function checkFolderAccess(folderId, token, label) {
  const cached = folderAccessCache.get(folderId);
  if (cached?.expiresAt > Date.now()) return cached.data;
  if (cached?.promise) return cached.promise;

  const promise = (async () => {
    const fields = 'id,name,mimeType,trashed,capabilities(canAddChildren)';
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=${encodeURIComponent(fields)}&supportsAllDrives=true`;
    const response = await googleDriveRequest(url, token);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = String(data?.error?.message || `HTTP ${response.status}`).slice(0, 220);
      console.error('StockTrace OAuth Drive folder check:', { label, status: response.status, folderId, detail });
      if (response.status === 404) {
        throw driveError(`Akun OAuth tidak dapat menemukan folder ${label}. Periksa ID folder dan izin akun Google Drive. Detail Google: ${detail}`, 404);
      }
      throw driveError(`Google Drive gagal memeriksa folder ${label}: ${detail}`, response.status);
    }
    if (data.trashed) throw driveError(`Folder ${label} berada di Trash.`, 409);
    if (data.mimeType !== 'application/vnd.google-apps.folder') {
      throw driveError(`ID tujuan ${label} bukan folder Google Drive.`, 400);
    }
    if (data.capabilities?.canAddChildren === false) {
      throw driveError(`Akun OAuth tidak memiliki izin untuk menambahkan file ke folder ${label}.`, 403);
    }
    folderAccessCache.set(folderId, { data, expiresAt: Date.now() + 120000 });
    return data;
  })();
  folderAccessCache.set(folderId, { promise, expiresAt: 0 });
  try {
    return await promise;
  } catch (error) {
    folderAccessCache.delete(folderId);
    throw error;
  }
}

async function authAndCase(req, caseId) {
  const token = (req.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw driveError('Login diperlukan.', 401);

  const isIntake = validIntake(caseId);
  if (!validCase(caseId) && !isIntake) throw driveError('Format ID kasus/penerimaan tidak valid.', 400);

  const supabase = getSupabaseConfig();
  const supabaseOrigin = supabase.url;
  const headers = {
    apikey: supabase.publishableKey,
    Authorization: `Bearer ${token}`
  };
  const table = isIntake ? 'stocktrace_intakes' : 'cases';
  const field = isIntake ? 'id_intake' : 'id_kasus';

  // Record lookup can start while Supabase validates the access token.
  const recordPromise = fetch(
    `${supabaseOrigin}/rest/v1/${table}?select=${field}&${field}=eq.${encodeURIComponent(caseId)}&limit=1`,
    { headers }
  ).then(response => ({ response }), error => ({ error }));
  const userResponse = await fetch(`${supabaseOrigin}/auth/v1/user`, { headers });
  if (!userResponse.ok) throw driveError('Sesi login tidak valid.', 401);
  const user = await userResponse.json();
  if (!user.id) throw driveError('Akun tidak dikenal.', 401);

  // Role and record access are independent once the authenticated user is known.
  const [profileResponse, recordResult] = await Promise.all([
    fetch(`${supabaseOrigin}/rest/v1/users?select=role&id_user=eq.${encodeURIComponent(user.id)}&limit=1`, { headers }),
    recordPromise
  ]);
  if (!profileResponse.ok) throw driveError('Profil tidak bisa diperiksa.', 403);
  const profiles = await profileResponse.json();
  const role = String(profiles?.[0]?.role || '').toLowerCase().trim();
  if (!ROLES.has(role)) throw driveError('Role tidak memiliki akses upload.', 403);
  if (recordResult.error) throw driveError('Koneksi untuk memeriksa dokumen gagal.', 502);
  const recordResponse = recordResult.response;
  if (!recordResponse.ok) throw driveError('Hak akses dokumen ditolak.', 403);
  const rows = await recordResponse.json();
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw driveError('Dokumen tidak ditemukan atau tidak boleh diakses.', 403);
  }
  return { user, isIntake };
}

function fileInput(body) {
  const filename = cleanName(body.filename);
  const size = Number(body.size);
  const type = String(body.type || 'application/octet-stream').slice(0, 120);
  const ext = filename.split('.').pop().toLowerCase();

  if (!filename || !ALLOWED.has(ext)) throw driveError('Ekstensi berkas tidak diizinkan.', 415);
  if (!validSize(size)) throw driveError('Ukuran berkas harus 1 byte sampai 100 MiB.', 413);
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(type)) throw driveError('MIME type tidak valid.', 415);

  return { filename, size, type };
}

return {
  async fetch(req) {
    if (req.method !== 'POST') return fail('METHOD_NOT_ALLOWED', 'Gunakan POST.', 405);

    const supabase = getSupabaseConfig();
    const oauth = getGoogleOAuthConfig();
    const missing = [
      ...(!supabase.url ? ['SUPABASE_URL'] : []),
      ...(!supabase.publishableKey ? ['SUPABASE_PUBLISHABLE_KEY'] : []),
      ...(!oauth.clientId ? ['GOOGLE_CLIENT_ID'] : []),
      ...(!oauth.clientSecret ? ['GOOGLE_CLIENT_SECRET'] : []),
      ...(!oauth.refreshToken ? ['GOOGLE_REFRESH_TOKEN'] : [])
    ];
    try { getDriveFolderId('r1'); getDriveFolderId('intake'); }
    catch (error) { missing.push(error.code || 'STOCKTRACE_INTEGRATION_TARGETS_JSON'); }
    if (missing.length) {
      return fail('CONFIG_MISSING', `Konfigurasi integrasi belum lengkap: ${[...new Set(missing)].join(', ')}`, 503);
    }

    const contentLength = Number(req.headers.get('content-length') || '0');
    if (contentLength > 8192) return fail('REQUEST_TOO_LARGE', 'Request kontrol terlalu besar.', 413);
    if (!(req.headers.get('content-type') || '').includes('application/json')) {
      return fail('INVALID_CONTENT_TYPE', 'Hanya JSON tanpa file.', 415);
    }

    try {
      const body = await req.json();
      const action = String(body.action || '');
      const caseId = String(body.case_id || '');
      if (!['start', 'verify'].includes(action)) return fail('INVALID_ACTION', 'Gunakan action start atau verify.', 400);
      if (!validCase(caseId) && !validIntake(caseId)) return fail('INVALID_CASE_ID', 'Format ID kasus/penerimaan tidak valid.', 400);
      // Validate file metadata before network/auth calls; reject oversized or invalid uploads early.
      const expectedFile = fileInput(body);
      const { user, isIntake } = await authAndCase(req, caseId);
      const google = await googleToken();

      const targetFolder = folderFor(isIntake);
      const folderLabel = isIntake ? 'penerimaan barang' : 'laporan R1';

      if (action === 'start') {
        // Folder permission is checked once per warm instance and reused briefly.
        await checkFolderAccess(targetFolder, google, folderLabel);
        const { filename, size, type } = expectedFile;
        const metadata = {
          name: `${caseId}__${filename}`,
          mimeType: type,
          parents: [targetFolder],
          description: `StockTrace — bukti ${isIntake ? 'penerimaan' : 'kasus'} ${caseId}`,
          appProperties: {
            [isIntake ? 'stocktrace_intake' : 'stocktrace_case']: caseId,
            stocktrace_user: user.id,
            stocktrace_status: 'active'
          }
        };

        const api = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,parents,appProperties,webViewLink';
        const appOrigin = new URL(req.url).origin;
        const response = await googleDriveRequest(api, google, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': type,
            'X-Upload-Content-Length': String(size),
            Origin: appOrigin
          },
          body: JSON.stringify(metadata)
        });

        if (!response.ok) {
          const detail = await response.json().catch(() => ({}));
          const reason = String(detail?.error?.message || `HTTP ${response.status}`).slice(0, 220);
          console.error('StockTrace OAuth Drive session start:', response.status, reason);
          throw driveError(`Google Drive gagal membuka sesi upload: ${reason}. Periksa izin akun OAuth dan folder tujuan.`, response.status);
        }

        const sessionUrl = response.headers.get('location');
        if (!sessionUrl || !sessionUrl.startsWith('https://www.googleapis.com/upload/drive/')) {
          throw driveError('Google tidak mengembalikan URL sesi upload yang valid.');
        }

        return json({
          success: true,
          session_url: sessionUrl,
          max_file_bytes: MAX_BYTES,
        });
      }

      if (action === 'verify') {
        const fileId = String(body.file_id || '');
        if (!validFileId(fileId)) throw driveError('ID file tidak valid.', 400);

        const expected = expectedFile;
        const fields = 'id,name,size,mimeType,parents,appProperties,trashed,webViewLink';
        const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(fields)}&supportsAllDrives=true`;
        const response = await googleDriveRequest(url, google);
        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
          const reason = String(data?.error?.message || `HTTP ${response.status}`).slice(0, 220);
          throw driveError(`Google Drive belum mengonfirmasi file: ${reason}. Jangan upload ulang sebelum mengecek Drive.`, response.status);
        }

        if (
          data.trashed ||
          !data.parents?.includes(targetFolder) ||
          data.appProperties?.[isIntake ? 'stocktrace_intake' : 'stocktrace_case'] !== caseId ||
          data.appProperties?.stocktrace_user !== user.id ||
          data.name !== `${caseId}__${expected.filename}` ||
          Number(data.size) !== expected.size
        ) {
          throw driveError('Metadata bukti tidak cocok dengan sesi upload yang diizinkan.', 403);
        }

        return json({
          success: true,
          drive_file_id: data.id,
          drive_link: data.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(data.id)}/view`,
        });
      }

      return fail('INVALID_ACTION', 'Gunakan action start atau verify.', 400);
    } catch (error) {
      const status = Number(error.status) || 500;
      console.error('StockTrace drive-upload', status, error.message);
      return fail(
        'DRIVE_UPLOAD_ERROR',
        status === 500 ? 'Server gagal memproses upload. Periksa Vercel Logs.' : error.message,
        status
      );
    }
  }
};

})();


// ===== API module: evidence =====
const handler_evidence = (() => {
// Download file by authenticated user; Supabase RLS enforces case visibility.

const fail=(message,status)=>Response.json({error:message},{status,headers:{'Cache-Control':'no-store'}});
function requiredConfigMissing(){const s=getSupabaseConfig(),g=getGoogleOAuthConfig();return [...(!s.url?['SUPABASE_URL']:[]),...(!s.publishableKey?['SUPABASE_PUBLISHABLE_KEY']:[]),...(!g.clientId?['GOOGLE_CLIENT_ID']:[]),...(!g.clientSecret?['GOOGLE_CLIENT_SECRET']:[]),...(!g.refreshToken?['GOOGLE_REFRESH_TOKEN']:[])];}
async function googleAccessToken(){
 const g=getGoogleOAuthConfig();const body=new URLSearchParams({client_id:g.clientId,client_secret:g.clientSecret,refresh_token:g.refreshToken,grant_type:'refresh_token'});
 const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body});
 const data=await r.json().catch(()=>({}));
 if(!r.ok||!data.access_token)throw Error('Google OAuth gagal (cek refresh token).');
 return data.access_token;
}
return {async fetch(request){
 if(request.method!=='GET')return fail('Gunakan GET.',405);
 const missing=requiredConfigMissing();if(missing.length)return fail('Konfigurasi server tidak lengkap: '+missing.join(', '),503);
 const url=new URL(request.url),caseId=url.searchParams.get('case_id')||'',fileId=url.searchParams.get('file_id')||'';
 const isIntake=/^IN-[0-9]{8}-[A-Z0-9]{12}$/.test(caseId);
 if(!(/^ST-[A-Za-z0-9_-]{5,45}$/.test(caseId)||isIntake)||!/^[A-Za-z0-9_-]{10,128}$/.test(fileId))return fail('ID tidak valid.',400);
 const token=(request.headers.get('authorization')||'').match(/^Bearer\s+(.+)$/i)?.[1];
 if(!token)return fail('Login diperlukan.',401);
 try{
  const supabase=getSupabaseConfig();const origin=supabase.url;
  const headers={apikey:supabase.publishableKey,Authorization:`Bearer ${token}`};
  const userRes=await fetch(origin+'/auth/v1/user',{headers});
  if(!userRes.ok)return fail('Sesi tidak valid.',401);
  const user=await userRes.json().catch(()=>({}));if(!user.id)return fail('Pengguna tidak dikenal.',401);
  const table=isIntake?'stocktrace_intake_evidence':'evidence_files';
  const fk=isIntake?'id_intake':'id_kasus';
  const q=origin+'/rest/v1/'+table+'?select=nama_file_asli,drive_file_id&'+fk+'=eq.'+encodeURIComponent(caseId)+'&drive_file_id=eq.'+encodeURIComponent(fileId)+'&limit=1';
  const metaRes=await fetch(q,{headers});if(!metaRes.ok)return fail('Hak akses metadata ditolak.',403);
  const rows=await metaRes.json().catch(()=>[]);if(!Array.isArray(rows)||rows.length!==1)return fail('Bukti tidak ditemukan atau tidak diizinkan.',404);
  const t=await googleAccessToken();
  const response=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId)+'?alt=media',{headers:{Authorization:`Bearer ${t}`}});
  if(!response.ok)return fail('Google Drive tidak dapat mengembalikan berkas.',502);
  // Stream the authorized Drive response; do not buffer large videos in Vercel memory.
  // If Vercel streaming is disabled/incompatible, test large downloads in staging.
  const name=String(rows[0].nama_file_asli||'bukti').replace(/[\\/\x00-\x1f<>:"|?*]/g,'_').slice(0,110);
  return new Response(response.body,{status:200,headers:{
    'Content-Type':response.headers.get('content-type')||'application/octet-stream',
    'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name),
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'
  }});
 }catch(error){console.error('StockTrace evidence download:',error.message);return fail('Pengunduhan gagal. Periksa Vercel Logs.',502);}
}};

})();


// ===== API module: id-login =====
const handler_id_login = (() => {
// ID-only UI authentication through Supabase email/password behind server boundary.

// Email address is never accepted as user input or sent to unauthenticated browsers.
// Requires SUPABASE_SERVICE_ROLE_KEY and SQL 05 migration/rate gate.
const json=(obj,status=200)=>Response.json(obj,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const deny=(status=401)=>json({error:status===429?'Terlalu banyak percobaan. Coba kembali nanti.':'ID Pengguna atau kata sandi tidak cocok.'},status);
const ID_RE=/^NP-(?:STF|LDR)-\d{3}$/;
return {async fetch(req){
 if(req.method!=='POST')return json({error:'Gunakan POST.'},405);
 const supabase=getSupabaseConfig();if(!supabase.url||!supabase.publishableKey||!supabase.serviceRoleKey)return json({error:'Login ID belum diaktifkan oleh administrator.'},503);
 // Reject cross-site requests; sessions are obtained only by the first-party login form.
 const origin=req.headers.get('origin');
 if(origin&&origin!==new URL(req.url).origin)return deny(403);
 if(Number(req.headers.get('content-length')||'0')>1024)return deny(413);
 try{
  if(!(req.headers.get('content-type')||'').includes('application/json'))return deny(415);
  const body=await req.json();const id=String(body.login_id||'').trim().toUpperCase();const password=body.password;
  if(!ID_RE.test(id)||typeof password!=='string'||password.length<1||password.length>256)return deny();
  const base=supabase.url;
  const secret=supabase.serviceRoleKey;
  const admin=secret.startsWith('sb_secret_')?{apikey:secret}:{apikey:secret,Authorization:`Bearer ${secret}`};
  // Rate gate tetap wajib; lookup ID dijalankan paralel agar satu round-trip jaringan terpangkas.
  // Hasil lookup tidak pernah dikirim ke browser dan tidak melewati pemeriksaan rate gate.
  const [gate,map]=await Promise.all([
   fetch(base+'/rest/v1/rpc/stocktrace_login_gate',{method:'POST',headers:{...admin,'Content-Type':'application/json'},body:JSON.stringify({p_login_id:id})}),
   fetch(base+'/rest/v1/users?select=id_user&login_id=eq.'+encodeURIComponent(id)+'&limit=1',{headers:admin})
  ]);
  if(!gate.ok){console.error('login_gate unavailable',gate.status);return json({error:'Login sementara belum tersedia. Hubungi administrator.'},503);}
  if((await gate.json())!==true)return deny(429);
  if(!map.ok)return deny();
  const rows=await map.json().catch(()=>[]);if(!Array.isArray(rows)||rows.length!==1)return deny();
  const uid=rows[0].id_user;
  // Fetch Auth email server-side; credentials never embedded in the JS/HTML bundle.
  const auth=await fetch(base+'/auth/v1/admin/users/'+encodeURIComponent(uid),{headers:admin});
  if(!auth.ok)return deny();const u=await auth.json();
  if(!u?.email||u.id!==uid)return deny();
  const res=await fetch(base+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:supabase.publishableKey,'Content-Type':'application/json'},body:JSON.stringify({email:u.email,password})});
  if(!res.ok)return deny();const session=await res.json().catch(()=>({}));
  if(!session.access_token||!session.refresh_token||session.user?.id!==uid)return deny();
  return json({access_token:session.access_token,refresh_token:session.refresh_token,token_type:'bearer'});
 }catch(err){console.error('ID login error:',err?.message||'unexpected');return json({error:'Layanan login tidak tersedia. Coba lagi nanti.'},503);}
}};

})();


// ===== API module: integration-health =====
const handler_integration_health = (() => {
// Safe diagnostic: reports configuration state and non-reversible target fingerprints only.

return {
  async fetch(request) {
    if (request.method !== 'GET') return Response.json({ ok: false, error: 'GET only' }, { status: 405 });
    try {
      const report = integrationHealth();
      return Response.json(report, {
        status: report.ok ? 200 : 503,
        headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
      });
    } catch (error) {
      return Response.json({ ok: false, error: error.code || 'INTEGRATION_CONFIG_INVALID', message: error.message }, {
        status: 503,
        headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
      });
    }
  }
};

})();


// ===== API module: public-config =====
const handler_public_config = (() => {
// Browser may read only these two PUBLIC settings. No service key or Google token.

const KNOWN_PRODUCTION='https://tcwkfsrxjujsuyttxgfz.supabase.co';
return {async fetch(req){
 if(req.method!=='GET')return Response.json({error:'GET only'},{status:405});
 const supabase=getSupabaseConfig();
 const url=supabase.url;
 const key=supabase.publishableKey;
 if(!url||!key||!/^https:\/\/[^/]+\.supabase\.co$/.test(url))return Response.json({error:'Supabase public config belum lengkap.'},{status:503,headers:{'Cache-Control':'no-store'}});
 if(process.env.VERCEL_ENV==='preview'&&url===KNOWN_PRODUCTION)return Response.json({error:'Preview diblokir: backend masih Supabase produksi. Atur Environment Variables Preview ke proyek staging.'},{status:503,headers:{'Cache-Control':'no-store'}});
 // Only the public URL and publishable key are returned; a short cache avoids an extra cold request on every page view.
 return Response.json({supabase_url:url,supabase_publishable_key:key},{headers:{
  'Cache-Control':'public, max-age=300, s-maxage=600, stale-while-revalidate=3600',
  'X-Content-Type-Options':'nosniff'
 }});
}};

})();


// ===== API module: report-docx =====
const handler_report_docx = (() => {



const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const CASE_PATTERN = /^ST-[A-Za-z0-9_-]{5,45}$/;
const ROLES = new Set(['staff', 'leader', 'admin', 'store leader', 'store_leader']);
const MAX_REQUEST_BYTES = 8192;

const json = (payload, status = 200) => Response.json(payload, {
  status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
});
const fail = (status, code, message) => json({ ok: false, code, message }, status);
const apiError = (message, status = 500) => Object.assign(new Error(message), { status });

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function readableDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'long', timeStyle: 'medium', timeZone: 'Asia/Makassar'
  }).format(date) + ' WITA';
}

function safeFilePart(value) {
  return String(value || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 70) || 'KASUS';
}

function run(text, { bold = false, size = 24, color = '000000', italic = false, underline = false } = {}) {
  const props = [
    '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman"/>',
    bold ? '<w:b/>' : '',
    italic ? '<w:i/>' : '',
    underline ? '<w:u w:val="single"/>' : '',
    `<w:color w:val="${color}"/>`,
    `<w:sz w:val="${size}"/>`,
    `<w:szCs w:val="${size}"/>`
  ].join('');
  return `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
}

function paragraph(text = '', options = {}) {
  const {
    style = '', before = 0, after = 120, align = '', line = 360,
    firstLine = 0, left = 0, right = 0, keepNext = false, bottomRule = false
  } = options;
  const pPr = `${style ? `<w:pStyle w:val="${style}"/>` : ''}`
    + `<w:spacing w:before="${before}" w:after="${after}" w:line="${line}" w:lineRule="auto"/>`
    + `${firstLine || left || right ? `<w:ind${firstLine ? ` w:firstLine="${firstLine}"` : ''}${left ? ` w:left="${left}"` : ''}${right ? ` w:right="${right}"` : ''}/>` : ''}`
    + `${align ? `<w:jc w:val="${align}"/>` : ''}`
    + `${keepNext ? '<w:keepNext/>' : ''}`
    + `${bottomRule ? '<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="5" w:color="000000"/></w:pBdr>' : ''}`;
  return `<w:p><w:pPr>${pPr}</w:pPr>${run(text, options)}</w:p>`;
}

function labelValue(label, value, options = {}) {
  const { after = 80 } = options;
  return `<w:p><w:pPr><w:spacing w:after="${after}" w:line="300" w:lineRule="auto"/></w:pPr>${run(`${label}: `, { bold: true, size: 24 })}${run(value === null || value === undefined || value === '' ? '—' : String(value), { size: 24 })}</w:p>`;
}

function textParagraphs(value, options = {}) {
  const text = String(value ?? '').trim();
  if (!text) return paragraph('Belum ada keterangan yang dicatat.', options);
  return text.split(/\r?\n+/).map(line => line.trim()).filter(Boolean)
    .map(line => paragraph(line, options)).join('');
}

function tabbedParagraph(values, { bold = false, size = 22, after = 80 } = {}) {
  const tabs = '<w:tabs><w:tab w:val="left" w:pos="3023"/><w:tab w:val="left" w:pos="6046"/></w:tabs>';
  const pPr = `<w:spacing w:after="${after}" w:line="300" w:lineRule="auto"/>${tabs}`;
  const content = values.map((value, index) => `${index ? '<w:r><w:tab/></w:r>' : ''}${run(value, { bold, size })}`).join('');
  return `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;
}

function productTable(rows) {
  // The only table in the document: product/SKU details.
  const widths = [1450, 2500, 1700, 1600, 1820]; // 9,070 twips: A4 printable width with 2.5 cm margins.
  const border = '<w:tblBorders>'
    + '<w:top w:val="single" w:sz="6" w:color="000000"/>'
    + '<w:left w:val="single" w:sz="6" w:color="000000"/>'
    + '<w:bottom w:val="single" w:sz="6" w:color="000000"/>'
    + '<w:right w:val="single" w:sz="6" w:color="000000"/>'
    + '<w:insideH w:val="single" w:sz="4" w:color="7F7F7F"/>'
    + '<w:insideV w:val="single" w:sz="4" w:color="7F7F7F"/>'
    + '</w:tblBorders>';
  const body = rows.map((row, rowIndex) => {
    const cells = row.map((cell, cellIndex) => {
      const header = rowIndex === 0;
      const fill = header ? '<w:shd w:fill="E7E6E6"/>' : '';
      const align = cellIndex >= 2 ? '<w:jc w:val="center"/>' : '';
      const content = `<w:p><w:pPr><w:spacing w:before="45" w:after="45" w:line="240" w:lineRule="auto"/>${align}</w:pPr>${run(String(cell ?? '—'), { bold: header, size: 19 })}</w:p>`;
      return `<w:tc><w:tcPr><w:tcW w:w="${widths[cellIndex]}" w:type="dxa"/><w:vAlign w:val="center"/>${fill}</w:tcPr>${content}</w:tc>`;
    }).join('');
    return `<w:tr>${cells}</w:tr>`;
  }).join('');
  const grid = widths.map(width => `<w:gridCol w:w="${width}"/>`).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="9070" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="75" w:type="dxa"/><w:left w:w="85" w:type="dxa"/><w:bottom w:w="75" w:type="dxa"/><w:right w:w="85" w:type="dxa"/></w:tblCellMar>${border}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>`;
}

function formatQuantity(value) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  return Number.isFinite(number) ? new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(number) : String(value);
}

function buildDocumentXml({ caseRow, evidence, logs, version, createdAt, reporterName }) {
  const c = caseRow;
  const difference = c.selisih !== null && c.selisih !== undefined && c.selisih !== ''
    ? c.selisih
    : (Number.isFinite(Number(c.stok_fisik)) && Number.isFinite(Number(c.stok_sistem))
      ? Number(c.stok_fisik) - Number(c.stok_sistem) : null);
  const issuedDate = readableDate(createdAt);
  const receivedDate = readableDate(c.created_at);
  const evidenceCount = evidence.length;
  const evidenceContent = evidence.length
    ? evidence.map((item, index) => [
        paragraph(`${index + 1}. ${item.nama_file_asli || 'Bukti tanpa nama'}`, { bold: true, size: 22, after: 25 }),
        item.waktu_unggah ? paragraph(`Waktu unggah: ${readableDate(item.waktu_unggah)}`, { size: 21, after: 25 }) : '',
        item.drive_view_url ? paragraph(`Tautan Google Drive: ${item.drive_view_url}`, { size: 20, after: 100 }) : paragraph('Tautan Google Drive: —', { size: 20, after: 100 })
      ].join('')).join('')
    : paragraph('Belum terdapat bukti pendukung yang tercatat pada saat dokumen diterbitkan.', { size: 22, after: 100 });

  const logContent = logs.length
    ? logs.map((item, index) => [
        paragraph(`${index + 1}. ${readableDate(item.waktu_aksi)} — ${item.aksi || 'Tindak lanjut'}`, { bold: true, size: 22, after: 25 }),
        textParagraphs(item.catatan || 'Tidak ada catatan tambahan.', { size: 22, align: 'both', after: 90, firstLine: 240 })
      ].join('')).join('')
    : paragraph('Belum terdapat catatan tindak lanjut tambahan pada saat dokumen diterbitkan.', { size: 22, after: 100 });

  const productRows = [
    ['SKU', 'Nama Produk', 'Stok Sistem/Kasir', 'Stok Fisik', 'Selisih'],
    [c.sku_produk || '—', c.nama_produk || '—', formatQuantity(c.stok_sistem), formatQuantity(c.stok_fisik), formatQuantity(difference)]
  ];

  const body = [
    paragraph('STOCKTRACE', { bold: true, size: 28, align: 'center', after: 25 }),
    paragraph('LAPORAN SELISIH STOK BARANG', { bold: true, size: 28, align: 'center', after: 55 }),
    paragraph('', { bottomRule: true, after: 190 }),

    labelValue('Nomor', c.id_kasus),
    labelValue('Tanggal diterbitkan', issuedDate),
    labelValue('Lampiran', `${evidenceCount} berkas bukti`, { after: 45 }),
    labelValue('Perihal', 'Laporan Selisih Stok Barang', { after: 180 }),

    paragraph('Kepada Yth.', { size: 24, after: 15 }),
    paragraph('Pihak Terkait', { size: 24, after: 15 }),
    paragraph('di Tempat', { size: 24, after: 170 }),
    paragraph('Dengan hormat,', { size: 24, after: 120 }),
    paragraph('Sehubungan dengan adanya laporan perbedaan antara jumlah persediaan yang tercatat dalam sistem/kasir dan hasil penghitungan fisik, bersama ini kami sampaikan Laporan Selisih Stok Barang untuk keperluan dokumentasi pemeriksaan dan tindak lanjut.', { size: 24, align: 'both', firstLine: 420, after: 140 }),
    paragraph('Adapun identitas laporan dan rincian barang yang dilaporkan adalah sebagai berikut.', { size: 24, align: 'both', firstLine: 420, after: 140 }),

    paragraph('IDENTITAS LAPORAN', { bold: true, size: 24, before: 100, after: 85, keepNext: true }),
    labelValue('Tanggal laporan masuk', receivedDate),
    labelValue('Pelapor', reporterName || 'Pengguna tercatat'),
    labelValue('PIC penanganan', c.pic_nama || 'Belum ditugaskan'),
    labelValue('Tanggal penugasan PIC', c.pic_ditetapkan_pada ? readableDate(c.pic_ditetapkan_pada) : 'Belum ditugaskan'),
    labelValue('Status penanganan', c.status_kasus || 'Belum tercatat'),
    ...(c.source_intake_id ? [labelValue('Referensi penerimaan', c.source_intake_id)] : []),

    paragraph('RINCIAN BARANG', { bold: true, size: 24, before: 130, after: 85, keepNext: true }),
    productTable(productRows),
    paragraph('Keterangan: Selisih dihitung dari stok fisik dikurangi stok sistem/kasir. Nilai negatif menunjukkan jumlah fisik lebih sedikit daripada catatan sistem, sedangkan nilai positif menunjukkan jumlah fisik lebih banyak.', { size: 20, italic: true, before: 65, after: 130, align: 'both' }),

    paragraph('URAIAN PEMERIKSAAN', { bold: true, size: 24, before: 110, after: 75, keepNext: true }),
    paragraph('Dugaan penyebab', { bold: true, size: 22, after: 25, keepNext: true }),
    textParagraphs(c.dugaan_penyebab || 'Belum ada dugaan penyebab yang dicatat.', { size: 24, align: 'both', firstLine: 420, after: 100 }),
    paragraph('Kronologi pemeriksaan', { bold: true, size: 22, after: 25, keepNext: true }),
    textParagraphs(c.kronologi || 'Belum ada kronologi pemeriksaan yang dicatat.', { size: 24, align: 'both', firstLine: 420, after: 120 }),

    paragraph('TINDAK LANJUT DAN RIWAYAT PEMERIKSAAN', { bold: true, size: 24, before: 110, after: 75, keepNext: true }),
    logContent,

    paragraph('DOKUMENTASI PENDUKUNG', { bold: true, size: 24, before: 110, after: 75, keepNext: true }),
    evidenceContent,

    paragraph('Demikian laporan selisih stok barang ini disampaikan sebagai dokumentasi pemeriksaan dan bahan tindak lanjut. Atas perhatian serta kerja sama pihak terkait, kami ucapkan terima kasih.', { size: 24, align: 'both', firstLine: 420, before: 120, after: 190 }),

    tabbedParagraph(['Pelapor,', 'Diperiksa oleh (PIC),', 'Disetujui oleh (Leader),'], { bold: true, size: 21, after: 620 }),
    tabbedParagraph([reporterName || 'Pengguna tercatat', c.pic_nama || 'Belum ditugaskan', '____________________'], { size: 21, after: 45 }),
    tabbedParagraph(['____________________', '____________________', '____________________'], { size: 21, after: 150 }),

    paragraph(`Dokumen diterbitkan secara otomatis oleh StockTrace. Nomor versi dokumen: ${version}. Isi dokumen merupakan snapshot data pada saat diterbitkan.`, { size: 18, italic: true, before: 180, after: 0, align: 'both' })
  ].join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
    + `<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xFFFFFFFF;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function zipDocx(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const [name, content] of entries) {
    const nameBuffer = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const compressed = deflateRawSync(data);
    const crc = crc32(data);

    const local = Buffer.alloc(30 + nameBuffer.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuffer.copy(local, 30);
    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuffer.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuffer.copy(central, 46);
    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function createDocx(data) {
  const documentXml = buildDocumentXml(data);
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>`
    + `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:b/><w:color w:val="000000"/><w:sz w:val="24"/></w:rPr></w:style>`
    + `</w:styles>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`
    + `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`
    + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`
    + `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>`
    + `</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>`
    + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
    + `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>`
    + `</Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Laporan Pemeriksaan Selisih Stok ${xmlEscape(data.caseRow.id_kasus)}</dc:title><dc:creator>StockTrace</dc:creator></cp:coreProperties>`;
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>StockTrace</Application></Properties>`;

  return zipDocx([
    ['[Content_Types].xml', contentTypes],
    ['_rels/.rels', rootRels],
    ['word/document.xml', documentXml],
    ['word/styles.xml', stylesXml],
    ['word/_rels/document.xml.rels', docRels],
    ['docProps/core.xml', core],
    ['docProps/app.xml', app]
  ]);
}

async function getUserAndRole(token, supabase) {
  if (!supabase.url || !supabase.publishableKey) throw apiError('Konfigurasi Supabase belum lengkap.', 503);
  const headers = { apikey: supabase.publishableKey, Authorization: `Bearer ${token}` };
  const userResponse = await fetch(`${supabase.url}/auth/v1/user`, { headers });
  if (!userResponse.ok) throw apiError('Sesi login tidak valid. Silakan masuk kembali.', 401);
  const user = await userResponse.json();
  if (!user?.id) throw apiError('Akun tidak dikenal.', 401);

  const profileResponse = await fetch(`${supabase.url}/rest/v1/users?select=role,nama_lengkap&id_user=eq.${encodeURIComponent(user.id)}&limit=1`, { headers });
  if (!profileResponse.ok) throw apiError('Profil pengguna tidak dapat diperiksa.', 403);
  const profiles = await profileResponse.json();
  const role = String(profiles?.[0]?.role || '').toLowerCase().trim();
  if (!ROLES.has(role)) throw apiError('Role tidak memiliki akses membuat laporan Word.', 403);
  return { user, headers, profile: profiles[0] };
}

async function getAccessibleCase(caseId, headers, supabase) {
  const url = `${supabase.url}/rest/v1/cases?select=*&id_kasus=eq.${encodeURIComponent(caseId)}&limit=1`;
  const response = await fetch(url, { headers });
  if (!response.ok) throw apiError('Hak akses laporan ditolak atau data kasus tidak dapat dibaca.', 403);
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length !== 1) throw apiError('Laporan tidak ditemukan atau tidak boleh diakses.', 404);
  return rows[0];
}

async function getReporterName(caseRow, user, profile, headers, supabase) {
  const reporterId = String(caseRow.id_pelapor || '').trim();
  if (!reporterId) return 'Tidak tercatat';
  if (reporterId === user.id && profile?.nama_lengkap) return String(profile.nama_lengkap).trim();
  const query = new URLSearchParams({
    select: 'id_user,nama_lengkap',
    id_user: `eq.${reporterId}`,
    limit: '1'
  }).toString();
  try {
    const response = await fetch(`${supabase.url}/rest/v1/users?${query}`, { headers });
    if (!response.ok) return 'Pengguna tercatat';
    const rows = await response.json();
    const directName = String(rows?.[0]?.nama_lengkap || '').trim();
    if (directName) return directName;
  } catch {
    // Continue to the existing staff-directory RPC fallback.
  }
  try {
    const directoryResponse = await fetch(`${supabase.url}/rest/v1/rpc/stocktrace_staff_directory`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}'
    });
    if (directoryResponse.ok) {
      const directory = await directoryResponse.json();
      const match = Array.isArray(directory) ? directory.find(row => String(row.id_user) === reporterId) : null;
      const directoryName = String(match?.nama_lengkap || '').trim();
      if (directoryName) return directoryName;
    }
  } catch {
    // Name remains private/unavailable under the current user's access policy.
  }
  return 'Pengguna tercatat';
}

async function optionalRows(tableName, query, headers, supabase) {
  try {
    const response = await fetch(`${supabase.url}/rest/v1/${tableName}?${query}`, { headers });
    if (!response.ok) return [];
    const rows = await response.json();
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

async function getServiceRows(path, supabase) {
  if (!supabase.serviceRoleKey) throw apiError('SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di Vercel.', 503);
  const response = await fetch(`${supabase.url}/rest/v1/${path}`, {
    headers: {
      apikey: supabase.serviceRoleKey,
      Authorization: `Bearer ${supabase.serviceRoleKey}`
    }
  });
  if (!response.ok) throw apiError('Metadata riwayat dokumen tidak dapat dibaca dari Supabase.', 502);
  return response.json();
}

async function getGoogleAccessToken() {
  const oauth = getGoogleOAuthConfig();
  if (!oauth.clientId || !oauth.clientSecret || !oauth.refreshToken) {
    throw apiError('Konfigurasi Google OAuth belum lengkap.', 503);
  }
  const body = new URLSearchParams({
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
    refresh_token: oauth.refreshToken,
    grant_type: 'refresh_token'
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.access_token) {
    const reason = String(result.error_description || result.error || `HTTP ${response.status}`).slice(0, 180);
    throw apiError(`OAuth Google gagal: ${reason}.`, 502);
  }
  return result.access_token;
}

async function uploadToDrive({ buffer, fileName, caseId, userId, version, token }) {
  let folderId;
  try { folderId = getDriveFolderId('r1'); }
  catch (error) { throw apiError(error.message, error.status || 503); }

  const folderUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType,trashed,capabilities(canAddChildren)&supportsAllDrives=true`;
  const folderResponse = await fetch(folderUrl, { headers: { Authorization: `Bearer ${token}` } });
  const folder = await folderResponse.json().catch(() => ({}));
  if (!folderResponse.ok) throw apiError(`Folder Drive R1 tidak dapat diakses: ${folder.error?.message || `HTTP ${folderResponse.status}`}`, folderResponse.status);
  if (folder.trashed || folder.mimeType !== 'application/vnd.google-apps.folder') throw apiError('Folder Drive R1 tidak valid atau berada di Trash.', 409);
  if (folder.capabilities?.canAddChildren === false) throw apiError('Akun OAuth tidak memiliki izin menambahkan dokumen ke folder Drive R1.', 403);

  const boundary = `stocktrace_${randomUUID().replaceAll('-', '')}`;
  const metadata = {
    name: fileName,
    mimeType: DOCX_MIME,
    parents: [folderId],
    description: `StockTrace — laporan pemeriksaan kasus ${caseId}, versi ${version}`,
    appProperties: {
      stocktrace_case: caseId,
      stocktrace_user: userId,
      stocktrace_report: 'true',
      stocktrace_version: String(version),
      stocktrace_status: 'active'
    }
  };
  const prefix = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${DOCX_MIME}\r\n\r\n`,
    'utf8'
  );
  const suffix = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const body = Buffer.concat([prefix, buffer, suffix]);
  const uploadUrl = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size,parents,appProperties,webViewLink';
  const response = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
      'Content-Length': String(body.length)
    },
    body
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.id) {
    const reason = String(data?.error?.message || `HTTP ${response.status}`).slice(0, 220);
    throw apiError(`Google Drive gagal menyimpan dokumen Word: ${reason}`, response.status || 502);
  }
  return {
    id: data.id,
    link: data.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(data.id)}/view`
  };
}

async function deleteDriveFile(fileId, token) {
  try {
    await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${token}` }
    });
  } catch (error) {
    console.error('StockTrace report cleanup failed:', error.message);
  }
}

return {
  async fetch(req) {
    if (req.method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED', 'Gunakan POST.');
    if (!(req.headers.get('content-type') || '').includes('application/json')) {
      return fail(415, 'INVALID_CONTENT_TYPE', 'Request harus menggunakan application/json.');
    }
    const contentLength = Number(req.headers.get('content-length') || '0');
    if (contentLength > MAX_REQUEST_BYTES) return fail(413, 'REQUEST_TOO_LARGE', 'Request terlalu besar.');

    try {
      const authToken = (req.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
      if (!authToken) throw apiError('Login diperlukan.', 401);
      const bodyText = await req.text();
      if (Buffer.byteLength(bodyText, 'utf8') > MAX_REQUEST_BYTES) throw apiError('Request terlalu besar.', 413);
      let body;
      try { body = JSON.parse(bodyText); }
      catch { throw apiError('Format JSON tidak valid.', 400); }

      const caseId = String(body.case_id || '').trim();
      if (!CASE_PATTERN.test(caseId)) throw apiError('Format ID kasus tidak valid.', 400);

      const supabase = getSupabaseConfig();
      const { user, headers, profile } = await getUserAndRole(authToken, supabase);
      const caseRow = await getAccessibleCase(caseId, headers, supabase);
      const reporterName = await getReporterName(caseRow, user, profile, headers, supabase);

      const evidenceQuery = new URLSearchParams({
        select: 'nama_file_asli,drive_view_url,waktu_unggah,deleted_at',
        id_kasus: `eq.${caseId}`,
        deleted_at: 'is.null',
        order: 'waktu_unggah.desc',
        limit: '150'
      }).toString();
      const logsQuery = new URLSearchParams({
        select: 'id_user,aksi,catatan,waktu_aksi',
        id_kasus: `eq.${caseId}`,
        order: 'waktu_aksi.desc',
        limit: '150'
      }).toString();
      const [evidence, logs] = await Promise.all([
        optionalRows('evidence_files', evidenceQuery, headers, supabase),
        optionalRows('case_logs', logsQuery, headers, supabase)
      ]);

      const serviceRows = await getServiceRows(
        `stocktrace_report_documents?select=version&case_id=eq.${encodeURIComponent(caseId)}&order=version.desc&limit=1`,
        supabase
      );
      const version = Math.max(0, Number(serviceRows?.[0]?.version) || 0) + 1;
      const createdAt = new Date().toISOString();
      const fileName = `Laporan_Selisih_Stok_${safeFilePart(caseId)}_v${version}.docx`;
      const docx = createDocx({ caseRow, evidence, logs, version, createdAt, reporterName });
      const googleToken = await getGoogleAccessToken();
      const driveFile = await uploadToDrive({
        buffer: docx, fileName, caseId, userId: user.id, version, token: googleToken
      });

      const snapshot = {
        id_kasus: caseRow.id_kasus,
        reporter_name: reporterName,
        report_issued_at: createdAt,
        nama_produk: caseRow.nama_produk ?? null,
        sku_produk: caseRow.sku_produk ?? null,
        stok_sistem: caseRow.stok_sistem ?? null,
        stok_fisik: caseRow.stok_fisik ?? null,
        selisih: caseRow.selisih ?? null,
        dugaan_penyebab: caseRow.dugaan_penyebab ?? null,
        kronologi: caseRow.kronologi ?? null,
        status_kasus: caseRow.status_kasus ?? null,
        pic_nama: caseRow.pic_nama ?? null,
        pic_ditetapkan_pada: caseRow.pic_ditetapkan_pada ?? null,
        created_at: caseRow.created_at ?? null,
        evidence_count: evidence.length,
        log_count: logs.length
      };
      const insertResponse = await fetch(`${supabase.url}/rest/v1/stocktrace_report_documents`, {
        method: 'POST',
        headers: {
          apikey: supabase.serviceRoleKey,
          Authorization: `Bearer ${supabase.serviceRoleKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          case_id: caseId,
          version,
          file_name: fileName,
          drive_file_id: driveFile.id,
          drive_view_url: driveFile.link,
          created_by: user.id,
          snapshot
        })
      });
      if (!insertResponse.ok) {
        const detail = await insertResponse.json().catch(() => ({}));
        await deleteDriveFile(driveFile.id, googleToken);
        if (insertResponse.status === 409 || detail.code === '23505') {
          throw apiError('Versi dokumen baru saja dibuat oleh pengguna lain. Silakan klik Buat ulang dokumen sekali lagi.', 409);
        }
        console.error('StockTrace report metadata insert failed:', insertResponse.status, detail.code || detail.message || 'unknown');
        throw apiError('Dokumen sempat diunggah, tetapi metadata Supabase gagal disimpan. File sementara sudah dibersihkan; silakan coba lagi.', 502);
      }

      return json({
        ok: true,
        version,
        file_name: fileName,
        drive_file_id: driveFile.id,
        drive_view_url: driveFile.link
      });
    } catch (error) {
      const status = Number(error.status) || 500;
      console.error('StockTrace report-docx:', status, error.message);
      return fail(status, 'REPORT_DOCX_ERROR', status === 500 ? 'Server gagal membuat dokumen Word. Periksa Vercel Logs.' : error.message);
    }
  }
};

})();


// ===== API module: report-download =====
const handler_report_download = (() => {

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const CASE_PATTERN = /^ST-[A-Za-z0-9_-]{5,45}$/;
const FILE_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;
const ROLES = new Set(['staff', 'leader', 'admin', 'store leader', 'store_leader']);

const json = (payload, status = 200) => Response.json(payload, {
  status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
});
const fail = (status, code, error) => json({ ok: false, code, error }, status);
const apiError = (message, status = 500) => Object.assign(new Error(message), { status });

async function getUserAndRole(token, supabase) {
  if (!supabase.url || !supabase.publishableKey) throw apiError('Konfigurasi Supabase belum lengkap.', 503);
  const headers = { apikey: supabase.publishableKey, Authorization: `Bearer ${token}` };
  const userResponse = await fetch(`${supabase.url}/auth/v1/user`, { headers });
  if (!userResponse.ok) throw apiError('Sesi login tidak valid. Silakan masuk kembali.', 401);
  const user = await userResponse.json();
  if (!user?.id) throw apiError('Akun tidak dikenal.', 401);

  const profileResponse = await fetch(`${supabase.url}/rest/v1/users?select=role&id_user=eq.${encodeURIComponent(user.id)}&limit=1`, { headers });
  if (!profileResponse.ok) throw apiError('Profil pengguna tidak dapat diperiksa.', 403);
  const profiles = await profileResponse.json();
  const role = String(profiles?.[0]?.role || '').toLowerCase().trim();
  if (!ROLES.has(role)) throw apiError('Role tidak memiliki akses mengunduh laporan Word.', 403);
  return { user, headers };
}

async function getAccessibleCase(caseId, headers, supabase) {
  const url = `${supabase.url}/rest/v1/cases?select=id_kasus&id_kasus=eq.${encodeURIComponent(caseId)}&limit=1`;
  const response = await fetch(url, { headers });
  if (!response.ok) throw apiError('Hak akses laporan ditolak atau data kasus tidak dapat dibaca.', 403);
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length !== 1) throw apiError('Laporan tidak ditemukan atau tidak boleh diakses.', 404);
}

async function getReportRow(caseId, fileId, headers, supabase) {
  const params = new URLSearchParams({
    select: 'case_id,version,file_name,drive_file_id,drive_view_url,created_by',
    case_id: `eq.${caseId}`,
    drive_file_id: `eq.${fileId}`,
    limit: '1'
  });
  const response = await fetch(`${supabase.url}/rest/v1/stocktrace_report_documents?${params}`, { headers });
  if (!response.ok) throw apiError('Riwayat dokumen tidak dapat dibaca atau akses ditolak.', 403);
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length !== 1) throw apiError('Dokumen tidak ditemukan atau tidak boleh diakses.', 404);
  return rows[0];
}

async function getGoogleAccessToken() {
  const oauth = getGoogleOAuthConfig();
  if (!oauth.clientId || !oauth.clientSecret || !oauth.refreshToken) {
    throw apiError('Konfigurasi Google OAuth belum lengkap.', 503);
  }
  const body = new URLSearchParams({
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
    refresh_token: oauth.refreshToken,
    grant_type: 'refresh_token'
  });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.access_token) {
    const reason = String(result.error_description || result.error || `HTTP ${response.status}`).slice(0, 180);
    throw apiError(`OAuth Google gagal: ${reason}.`, 502);
  }
  return result.access_token;
}

function safeDownloadName(value) {
  const name = String(value || 'Laporan_Selisih_Stok.docx')
    .replace(/[\\/\r\n\x00-\x1f]/g, '_')
    .replace(/[";]/g, '_')
    .trim()
    .slice(0, 170);
  return name.toLowerCase().endsWith('.docx') ? name : `${name || 'Laporan_Selisih_Stok'}.docx`;
}

return {
  async fetch(req) {
    if (req.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', 'Gunakan GET.');

    try {
      const authToken = (req.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
      if (!authToken) throw apiError('Login diperlukan.', 401);

      const url = new URL(req.url);
      const caseId = String(url.searchParams.get('case_id') || '').trim();
      const fileId = String(url.searchParams.get('file_id') || '').trim();
      if (!CASE_PATTERN.test(caseId)) throw apiError('Format ID kasus tidak valid.', 400);
      if (!FILE_PATTERN.test(fileId)) throw apiError('ID file Google Drive tidak valid.', 400);

      const supabase = getSupabaseConfig();
      const { headers } = await getUserAndRole(authToken, supabase);
      await getAccessibleCase(caseId, headers, supabase);
      const report = await getReportRow(caseId, fileId, headers, supabase);

      const googleToken = await getGoogleAccessToken();
      let folderId;
      try { folderId = getDriveFolderId('r1'); }
      catch (error) { throw apiError(error.message, error.status || 503); }

      const fields = 'id,name,mimeType,size,parents,appProperties,trashed';
      const metadataUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(fields)}&supportsAllDrives=true`;
      const metadataResponse = await fetch(metadataUrl, {
        headers: { Authorization: `Bearer ${googleToken}` }
      });
      const metadata = await metadataResponse.json().catch(() => ({}));
      if (!metadataResponse.ok) {
        const status = metadataResponse.status === 404 ? 404 : metadataResponse.status;
        throw apiError(`Google Drive tidak dapat memeriksa dokumen: ${metadata.error?.message || `HTTP ${status}`}`, status);
      }

      if (
        metadata.trashed ||
        metadata.mimeType !== DOCX_MIME ||
        metadata.name !== report.file_name ||
        !metadata.parents?.includes(folderId) ||
        metadata.appProperties?.stocktrace_report !== 'true' ||
        metadata.appProperties?.stocktrace_case !== caseId ||
        metadata.appProperties?.stocktrace_user !== report.created_by
      ) {
        throw apiError('Dokumen Drive tidak cocok dengan metadata laporan StockTrace.', 403);
      }

      const downloadUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
      const driveResponse = await fetch(downloadUrl, {
        headers: { Authorization: `Bearer ${googleToken}` }
      });
      if (!driveResponse.ok || !driveResponse.body) {
        const detail = await driveResponse.json().catch(() => ({}));
        const status = driveResponse.status || 502;
        throw apiError(`Google Drive gagal mengunduh dokumen: ${detail.error?.message || `HTTP ${status}`}`, status);
      }

      const fileName = safeDownloadName(report.file_name);
      const headersOut = new Headers({
        'Content-Type': DOCX_MIME,
        'Content-Disposition': `attachment; filename="Laporan_Selisih_Stok.docx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'Cache-Control': 'private, no-store, max-age=0',
        'Pragma': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      });
      const size = Number(metadata.size);
      if (Number.isSafeInteger(size) && size >= 0) headersOut.set('Content-Length', String(size));
      return new Response(driveResponse.body, { status: 200, headers: headersOut });
    } catch (error) {
      const status = Number(error.status) || 500;
      console.error('StockTrace report-download:', status, error.message);
      return fail(status, 'REPORT_DOWNLOAD_ERROR', status === 500 ? 'Server gagal mengunduh dokumen Word. Periksa Vercel Logs.' : error.message);
    }
  }
};

})();


// ===== API module: sheets-sync =====
const handler_sheets_sync = (() => {
/* StockTrace → Google Sheets.
 * STOCKTRACE_OPERATIONS_SPREADSHEET_ID routes all 14 existing tabs to one workbook.
 * Without it, R1 tables keep using GOOGLE_SHEETS_SPREADSHEET_ID.
 * V2.1 intake/cashier tables use GOOGLE_SHEETS_PENERIMAAN_SPREADSHEET_ID.
 * Secrets stay on Vercel. Never place service-account JSON in this source.
 * Manual full resync reads only data visible to the authenticated Leader through RLS.
 */



const SHEETS = {
  // R1 — keep the existing spreadsheet and mappings intact.
  cases: {
    tab: 'Kasus', key: 'id_kasus', sortTimeKey: 'created_at',
    columns: ['id_kasus','id_pelapor','sku_produk','nama_produk','stok_sistem','stok_fisik','selisih','dugaan_penyebab','kronologi','status_kasus','created_at','pic_id','pic_nama','pic_ditetapkan_pada','status_data'],
    labels: ['ID Kasus','ID Pelapor','SKU Produk','Nama Produk','Stok Sistem','Stok Fisik','Selisih','Dugaan Penyebab','Kronologi','Status Kasus','Dibuat Pada','ID PIC','Nama PIC','Ditugaskan Pada','Status Data']
  },
  evidence_files: {
    tab: 'Bukti', key: 'id_file', sortTimeKey: 'waktu_unggah',
    columns: ['id_file','id_kasus','nama_file_asli','drive_file_id','drive_view_url','waktu_unggah','status_data'],
    labels: ['ID Bukti','ID Kasus','Nama Berkas','Google Drive File ID','Google Drive URL','Waktu Unggah','Status Data']
  },
  case_logs: {
    tab: 'Riwayat', key: 'id_log', sortTimeKey: 'waktu_aksi',
    columns: ['id_log','id_kasus','id_user','aksi','catatan','waktu_aksi'],
    labels: ['ID Log','ID Kasus','ID Pengguna','Aksi','Catatan','Waktu Aksi']
  },

  // V2.1 — exact tab names and visible column order from the user's template.
  stocktrace_intakes: {
    tab: 'Penerimaan', key: 'id_intake', sortTimeKey: 'created_at',
    columns: ['id_intake','document_no','received_on','supplier','note','created_by','created_at','jumlah_sku','sku_berselisih','total_selisih','status_data','total_reject','total_selisih_layak'],
    labels: ['ID Penerimaan','No Dokumen','Tanggal Terima','Pengirim','Catatan','Pembuat','Waktu Dibuat','Jumlah SKU','SKU Berselisih','Total Selisih Fisik','Status Data','Total Barang Reject','Total Selisih Layak'],
    mapRow: (r, summary={}) => [r.id_intake,r.document_no,r.received_on,r.supplier,r.note,r.created_by,formatWitaTimestamp(r.created_at),summary.count||0,summary.diffSkus||0,summary.totalDiff||0,r.deleted_at?'DIARSIPKAN':'AKTIF',summary.totalReject||0,summary.totalAcceptedDiff||0]
  },
  stocktrace_intake_items: {
    tab: 'Detail SKU', key: 'id_item', keyFields: ['id_intake','sku'], keyIndexes: [0,1], groupSortKey: 'id_intake',
    columns: ['id_intake','sku','product_name','qty_document','qty_received','qty_difference','hasil','status_data','qty_rejected','qty_accepted','reject_reason','qty_accepted_difference'],
    labels: ['ID Penerimaan','SKU','Nama Produk','Qty Dokumen','Qty Fisik Datang','Selisih Fisik - Dokumen','Hasil Fisik','Status Data','Qty Reject','Qty Diterima Layak','Alasan Reject','Selisih Layak - Dokumen'],
    mapRow: r => {
      const difference = Number(r.qty_difference ?? (Number(r.qty_received)-Number(r.qty_document)));
      const rejected = Number(r.qty_rejected||0);
      const accepted = Number(r.qty_accepted??(Number(r.qty_received)-rejected));
      const acceptedDifference = Number(r.qty_accepted_difference??(accepted-Number(r.qty_document)));
      return [r.id_intake,r.sku,r.product_name,r.qty_document,r.qty_received,difference,difference===0?'Sesuai':difference<0?'Kurang':'Lebih',r.deleted_at?'DIARSIPKAN':'AKTIF',rejected,accepted,r.reject_reason||'',acceptedDifference];
    }
  },
  stocktrace_intake_evidence: {
    tab: 'Bukti Penerimaan', key: 'drive_file_id', keyColumnIndex: 2, sortTimeKey: 'waktu_unggah',
    columns: ['id_intake','nama_file_asli','drive_file_id','drive_view_url','waktu_unggah','status_data','evidence_type'],
    labels: ['ID Penerimaan','Nama Berkas','Google Drive File ID','Google Drive URL','Waktu Unggah','Status Data','Jenis Bukti'],
    mapRow: r => [r.id_intake,r.nama_file_asli,r.drive_file_id,r.drive_view_url,formatWitaTimestamp(r.waktu_unggah),r.deleted_at?'DIARSIPKAN':'AKTIF',r.evidence_type||'Bukti Penerimaan']
  },
  stocktrace_cashier_requests: {
    tab: 'Permintaan Kasir', key: 'id_request', sortTimeKey: 'created_at',
    columns: ['id_request','sku','product_name','qty_system','qty_physical','qty_difference','reason','status_request','id_kasus','id_intake','created_by','created_at','updated_at','status_data'],
    labels: ['ID Permintaan','SKU','Nama Produk','Qty Sistem','Qty Fisik','Selisih','Alasan','Status','Kasus R1','ID Penerimaan','Pemohon','Dibuat','Pembaruan','Status Data'],
    mapRow: r => [r.id_request,r.sku,r.product_name,r.qty_system,r.qty_physical,r.qty_difference,r.reason,r.status_request,r.id_kasus,r.id_intake,r.created_by,formatWitaTimestamp(r.created_at),formatWitaTimestamp(r.updated_at),r.deleted_at?'DIARSIPKAN':'AKTIF']
  },
  stocktrace_cashier_logs: {
    tab: 'Riwayat Permintaan Kasir', key: 'id_log', keyColumnIndex: 5, sortTimeKey: 'created_at',
    visibleColumns: 5, hiddenColumnIndex: 5,
    columns: ['id_request','action','note','id_user','created_at','id_log'],
    labels: ['ID Permintaan','Aksi','Catatan','ID Pengguna','Waktu','_ID_LOG_INTERNAL'],
    mapRow: r => [r.id_request,r.action,r.note,r.id_user,formatWitaTimestamp(r.created_at),r.id_log]
  },
  st_products: {tab:'Master Produk',key:'id',sortTimeKey:'created_at',columns:['id','sku','name','color','size','price','created_by','created_at','updated_by','updated_at'],labels:['ID Produk','SKU','Nama Produk','Warna','Ukuran','Harga','Pembuat','Waktu Dibuat','Pengubah','Waktu Diubah']},
  st_product_codes: {tab:'Kode Produk',key:'code',sortTimeKey:'created_at',columns:['code','product_id','created_by','created_at'],labels:['Kode','ID Produk','Pembuat','Waktu Dibuat']},
  st_sales: {tab:'Penjualan',key:'id',sortTimeKey:'created_at',columns:['id','receipt','seller','seller_name','created_at','voided_at','voided_by','void_reason','pos_receipt'],labels:['ID Penjualan','No Struk','ID Sales','Nama Sales','Waktu Transaksi','Waktu Batal','Pembatal','Alasan Batal','No Struk POS (opsional)']},
  st_sale_items: {tab:'Detail Item Terjual',key:'id',groupSortKey:'sale_id',columns:['id','sale_id','product_id','sku','name','color','size','qty','unit_price','discount'],labels:['ID Item','ID Penjualan','ID Produk','SKU','Nama Produk','Warna','Ukuran','Qty','Harga Satuan','Diskon Item']},
  st_opening_balances: {tab:'Saldo Awal',key:'id',sortTimeKey:'verified_at',columns:['id','product_id','opening_on','qty','note','verified_by','verified_at'],labels:['ID Saldo','ID Produk','Tanggal Awal','Qty','Catatan','Verifikator','Waktu Verifikasi']},
  st_returns: {tab:'Retur Pelanggan',key:'id',sortTimeKey:'created_at',columns:['id','item_id','qty','condition','kind','reason','requested_by','created_at','status','decided_by','decided_at','decision_note','refund'],labels:['ID Retur','ID Item','Qty','Kondisi','Jenis','Alasan','Pemohon','Waktu Permintaan','Status','Penyetuju','Waktu Keputusan','Catatan','Nilai Retur']}

};
const TARGETS = {
  r1: {
    spreadsheetTarget: 'r1',
    tables: ['cases','evidence_files','case_logs']
  },
  penerimaan: {
    spreadsheetTarget: 'intake',
    tables: ['stocktrace_intakes','stocktrace_intake_items','stocktrace_intake_evidence','stocktrace_cashier_requests','stocktrace_cashier_logs']
  },
  sales: {spreadsheetTarget:'sales',tables:['st_products','st_product_codes','st_sales','st_sale_items','st_returns','st_opening_balances']}
};
const FULL_SYNC_LEADER_ROLES=new Set(['leader']);
const MAX_BODY_BYTES=512*1024;
function json(payload,status=200){return Response.json(payload,{status,headers:{'Cache-Control':'no-store'}});}
function fail(status,code,message){return json({ok:false,code,message},status);}
function constantTimeEqual(a,b){
  if(typeof a!=='string'||typeof b!=='string'||!a||!b)return false;
  const x=Buffer.from(a,'utf8'),y=Buffer.from(b,'utf8');
  return x.length===y.length && timingSafeEqual(x,y);
}
function a1(tab,range){return `'${tab.replaceAll("'","''")}'!${range}`;}
function googleValue(x){
  if(x===null||x===undefined)return '';
  if(typeof x==='number'||typeof x==='boolean')return x;
  return String(x); // valueInputOption: RAW prevents formula evaluation.
}
// Convert UTC timestamps from Supabase to readable Balikpapan local time.
// Google Sheets stores this as readable text; Supabase retains original UTC values.
const TIMESTAMP_COLUMNS = new Set(['created_at','updated_at','waktu_unggah','waktu_aksi','pic_ditetapkan_pada','voided_at','decided_at']);
const WITA_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Makassar',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23'
});
function formatWitaTimestamp(value){
  if(value === null || value === undefined || value === '')return '';
  const parsed = new Date(value);
  if(Number.isNaN(parsed.getTime()))return String(value);
  const parts = Object.fromEntries(WITA_FORMATTER.formatToParts(parsed)
    .filter(item => item.type !== 'literal')
    .map(item => [item.type, item.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}:${parts.second} WITA`;
}
function encodeRow(rec,schema,extra={}){
  if(typeof schema.mapRow==='function')return schema.mapRow(rec,extra);
  return schema.columns.map(k => k==='status_data'
    ? (rec.deleted_at?'DIARSIPKAN':'AKTIF')
    : TIMESTAMP_COLUMNS.has(k) ? formatWitaTimestamp(rec[k]) : googleValue(rec[k]));
}
function keyFields(schema){return schema.keyFields||[schema.key];}
function keyIndexes(schema){return schema.keyIndexes||[schema.keyColumnIndex??0];}
function rowMatches(record,row,schema){
  const fields=keyFields(schema),indexes=keyIndexes(schema);
  return fields.every((field,i)=>String(row[indexes[i]]??'')===String(record?.[field]??''));
}
function rowHasKey(row,schema){
  const indexes=keyIndexes(schema);
  return indexes.every(index=>String(row[index]??'').trim()!=='');
}
async function hideInternalColumn(client,sid,schema){
  if(!Number.isInteger(schema.hiddenColumnIndex))return;
  const {sheetId}=await getSheetInfo(client,sid,schema.tab);
  await client.spreadsheets.batchUpdate({spreadsheetId:sid,requestBody:{requests:[{
    updateDimensionProperties:{range:{sheetId,dimension:'COLUMNS',startIndex:schema.hiddenColumnIndex,endIndex:schema.hiddenColumnIndex+1},
      properties:{hiddenByUser:true},fields:'hiddenByUser'}
  }]}});
}
function colLetter(n){let result='';while(n>0){n--;result=String.fromCharCode(65+n%26)+result;n=Math.floor(n/26);}return result;}
function getSpreadsheetId(target){
  const kind=TARGETS[target]?.spreadsheetTarget;
  if(!kind)throw Object.assign(new Error('Spreadsheet target tidak dikenal.'),{code:'CONFIG_MISSING',status:503});
  try{
    const unified=getUnifiedSheetsId();if(unified)return unified;
    if(kind==='sales'){const id=String(process.env.GOOGLE_SHEETS_SALES_SPREADSHEET_ID||'').trim();if(!/^[A-Za-z0-9_-]{10,128}$/.test(id)||[getSheetsSpreadsheetId('r1'),getSheetsSpreadsheetId('intake')].includes(id))throw Object.assign(new Error('Spreadsheet penjualan harus terpisah dan ID-nya valid.'),{status:503,code:'SALES_TARGET_MISSING'});return id;}
    return getSheetsSpreadsheetId(kind);
  }
  catch(error){throw Object.assign(new Error(error.message),{code:error.code||'CONFIG_MISSING',status:error.status||503});}
}
function targetForTable(table){
  return Object.keys(TARGETS).find(target=>TARGETS[target].tables.includes(table))||null;
}
// Keep all webhook-written body text consistent with the existing black, regular rows.
// Only text formatting is enforced: headers, borders, background colors, widths and
// conditional-format rules remain unchanged.
const BODY_TEXT_FORMAT={fontFamily:'Arial',fontSize:10,bold:false,italic:false,
  foregroundColor:{red:0,green:0,blue:0}};
async function getSheetInfo(client,sid,tab){
  const r=await client.spreadsheets.get({spreadsheetId:sid,fields:'sheets(properties(sheetId,title,gridProperties(rowCount)))'});
  const info=r.data.sheets?.find(s=>s.properties?.title===tab)?.properties;
  if(!Number.isInteger(info?.sheetId))
    throw Object.assign(new Error(`Tab ${tab} tidak tersedia.`),{status:409,code:'SHEET_NOT_FOUND'});
  return {sheetId:info.sheetId,rowCount:info.gridProperties?.rowCount||0};
}
function bodyFontRequest(sheetId,startRow,endRow,width){
  return {repeatCell:{range:{sheetId,startRowIndex:startRow-1,endRowIndex:endRow,
    startColumnIndex:0,endColumnIndex:width},
    cell:{userEnteredFormat:{textFormat:BODY_TEXT_FORMAT}},
    fields:'userEnteredFormat.textFormat'}};
}
async function formatWrittenRow(client,sid,schema,row,previousRow){
  const {sheetId,rowCount}=await getSheetInfo(client,sid,schema.tab);
  const requests=[];
  // Match the body's existing borders and fills, without copying data or formulas.
  const sourceRow=previousRow>=2?previousRow:(previousRow===1&&rowCount>=3?3:0);
  if(sourceRow && sourceRow!==row && sourceRow<=rowCount){
    requests.push({copyPaste:{
      source:{sheetId,startRowIndex:sourceRow-1,endRowIndex:sourceRow,
        startColumnIndex:0,endColumnIndex:schema.columns.length},
      destination:{sheetId,startRowIndex:row-1,endRowIndex:row,
        startColumnIndex:0,endColumnIndex:schema.columns.length},
      pasteType:'PASTE_FORMAT'}});
  }
  requests.push(bodyFontRequest(sheetId,row,row,schema.columns.length));
  await client.spreadsheets.batchUpdate({spreadsheetId:sid,requestBody:{requests}});
}
async function getClient(){
  const { google } = await import('googleapis');
  const credentials=getGoogleSheetsServiceAccount();
  const auth=new google.auth.GoogleAuth({credentials,scopes:['https://www.googleapis.com/auth/spreadsheets']});
  return google.sheets({version:'v4',auth});
}
function normalizeSheetHeader(value){
  return String(value??'')
    .normalize('NFKC')
    .replace(/[\u00A0\u2007\u202F]/g,' ')
    .replace(/[\u2010-\u2015\u2212]/g,'-')
    .replace(/\s+/g,' ')
    .trim()
    .replace(/\s*-\s*/g,' - ')
    .toLowerCase();
}
async function ensureHeader(client,sid,schema){
  const range=a1(schema.tab,`A1:${colLetter(schema.columns.length)}1`);
  const response=await client.spreadsheets.values.get({spreadsheetId:sid,range});
  const current=response.data.values?.[0]||[];
  const visibleCount=schema.visibleColumns??schema.labels.length;
  const expected=schema.labels.slice(0,visibleCount);
  const visible=current.slice(0,visibleCount).map(v=>String(v??'').trim());
  const lastExisting=visible.reduce((last,value,index)=>value?index+1:last,0);
  if(lastExisting===0){
    await client.spreadsheets.values.update({spreadsheetId:sid,range,valueInputOption:'RAW',requestBody:{values:[schema.labels]}});
  }else{
    const mismatchIndex=expected.slice(0,lastExisting).findIndex((label,index)=>
      normalizeSheetHeader(visible[index])!==normalizeSheetHeader(label));
    if(mismatchIndex!==-1){
      const column=colLetter(mismatchIndex+1);
      throw Object.assign(new Error(`Header tab ${schema.tab} tidak sesuai pada kolom ${column}. Ditemukan "${visible[mismatchIndex]}"; seharusnya "${expected[mismatchIndex]}". Periksa nama dan urutan kolom.`),{code:'SHEET_HEADER_MISMATCH',status:409});
    }
    if(lastExisting<expected.length){
      const first=lastExisting+1,last=expected.length;
      await client.spreadsheets.values.update({
        spreadsheetId:sid,
        range:a1(schema.tab,`${colLetter(first)}1:${colLetter(last)}1`),
        valueInputOption:'RAW',
        requestBody:{values:[expected.slice(lastExisting)]}
      });
    }
  }
  if(Number.isInteger(schema.hiddenColumnIndex)){
    const internalIndex=schema.hiddenColumnIndex;
    const internalCell=`${colLetter(internalIndex+1)}1`;
    const hiddenHeader=(await client.spreadsheets.values.get({spreadsheetId:sid,range:a1(schema.tab,internalCell)})).data.values?.[0]?.[0];
    const expectedInternal=schema.labels[internalIndex];
    if(!hiddenHeader){
      await client.spreadsheets.values.update({spreadsheetId:sid,range:a1(schema.tab,internalCell),valueInputOption:'RAW',requestBody:{values:[[expectedInternal]]}});
    }else if(String(hiddenHeader).trim()!==expectedInternal){
      throw Object.assign(new Error(`Kolom internal tersembunyi pada tab ${schema.tab} sudah digunakan. Jangan isi kolom F secara manual.`),{code:'INTERNAL_KEY_COLUMN_CONFLICT',status:409});
    }
    await hideInternalColumn(client,sid,schema);
  }
}
async function readSheetRows(client,sid,schema){
  const last=colLetter(schema.columns.length);
  return (await client.spreadsheets.values.get({spreadsheetId:sid,range:a1(schema.tab,`A2:${last}`)})).data.values||[];
}
async function upsertOne(client,sid,schema,record){
  const fields=keyFields(schema);
  const keyValues=fields.map(field=>String(record?.[field]??''));
  if(keyValues.some(v=>!v)||keyValues.some(v=>v.length>(schema===SHEETS.st_product_codes?512:160)))
    throw Object.assign(new Error('Kunci record tidak valid.'),{status:400,code:'RECORD_ID_INVALID'});
  await ensureHeader(client,sid,schema);
  const rows=await readSheetRows(client,sid,schema);
  const rowIndex=rows.findIndex(row=>rowMatches(record,row,schema));
  const fullEnd=colLetter(schema.columns.length);
  const values=[encodeRow(record,schema)];
  if(rowIndex!==-1){
    const row=rowIndex+2;
    await client.spreadsheets.values.update({spreadsheetId:sid,range:a1(schema.tab,`A${row}:${fullEnd}${row}`),valueInputOption:'RAW',requestBody:{values}});
    await formatWrittenRow(client,sid,schema,row,0);
    return 'updated';
  }
  const lastDataRow=rows.reduce((last,row,i)=>rowHasKey(row,schema)?i+2:last,1);
  const nextRow=lastDataRow+1;
  const info=await getSheetInfo(client,sid,schema.tab);
  if(nextRow>info.rowCount){
    await client.spreadsheets.batchUpdate({spreadsheetId:sid,requestBody:{requests:[
      {appendDimension:{sheetId:info.sheetId,dimension:'ROWS',length:Math.max(100,nextRow-info.rowCount)}}
    ]}});
  }
  await client.spreadsheets.values.update({spreadsheetId:sid,
    range:a1(schema.tab,`A${nextRow}:${fullEnd}${nextRow}`),
    valueInputOption:'RAW',requestBody:{values}});
  await formatWrittenRow(client,sid,schema,nextRow,lastDataRow);
  return 'inserted';
}
async function deleteOne(client,sid,schema,record){
  const fields=keyFields(schema);
  if(fields.some(field=>!String(record?.[field]??'')))return 'ignored';
  await ensureHeader(client,sid,schema);
  const rows=await readSheetRows(client,sid,schema);
  const index=rows.findIndex(row=>rowMatches(record,row,schema));
  if(index===-1)return 'already-absent';
  const sheetResponse=await client.spreadsheets.get({spreadsheetId:sid,fields:'sheets(properties(sheetId,title))'});
  const sheetId=sheetResponse.data.sheets?.find(s=>s.properties?.title===schema.tab)?.properties?.sheetId;
  if(!Number.isInteger(sheetId))throw Object.assign(new Error(`Tab ${schema.tab} belum tersedia.`),{status:409,code:'SHEET_NOT_FOUND'});
  await client.spreadsheets.batchUpdate({spreadsheetId:sid,requestBody:{requests:[{deleteDimension:{range:{sheetId,dimension:'ROWS',startIndex:index+1,endIndex:index+2}}}]}});
  return 'deleted';
}
async function refreshIntakeSummary(client,sid,intakeId){
  if(!intakeId)return;
  const detailRows=(await client.spreadsheets.values.get({spreadsheetId:sid,range:a1('Detail SKU','A2:L')})).data.values||[];
  const matched=detailRows.filter(row=>String(row[0]||'')===String(intakeId)&&String(row[7]||'AKTIF')!=='DIARSIPKAN');
  const differences=matched.map(row=>Number(row[5]||0));
  const totalReject=matched.reduce((sum,row)=>sum+Number(row[8]||0),0);
  const totalAcceptedDiff=matched.reduce((sum,row)=>sum+Number(row[11]||0),0);
  const summary=[matched.length,differences.filter(value=>value!==0).length,differences.reduce((sum,value)=>sum+value,0)];
  const intakeIds=(await client.spreadsheets.values.get({spreadsheetId:sid,range:a1('Penerimaan','A2:A')})).data.values||[];
  const index=intakeIds.findIndex(row=>String(row[0]||'')===String(intakeId));
  if(index===-1)return;
  const row=index+2;
  await client.spreadsheets.values.update({spreadsheetId:sid,range:a1('Penerimaan',`H${row}:J${row}`),valueInputOption:'RAW',requestBody:{values:[summary]}});
  await client.spreadsheets.values.update({spreadsheetId:sid,range:a1('Penerimaan',`L${row}:M${row}`),valueInputOption:'RAW',requestBody:{values:[[totalReject,totalAcceptedDiff]]}});
}
async function findLeader(request){
  const bearer=(request.headers.get('authorization')||'').match(/^Bearer\s+(.+)$/i)?.[1];
  if(!bearer)return null;
  const supabase=getSupabaseConfig();
  const origin=supabase.url;
  const headers={apikey:supabase.publishableKey,Authorization:`Bearer ${bearer}`};
  const response=await fetch(`${origin}/auth/v1/user`,{headers});
  if(!response.ok)return null;
  const user=await response.json();
  if(!user?.id)return null;
  const profile=await fetch(`${origin}/rest/v1/users?select=role&id_user=eq.${encodeURIComponent(user.id)}&limit=1`,{headers});
  if(!profile.ok)return null;
  const roles=await profile.json();
  if(!FULL_SYNC_LEADER_ROLES.has(String(roles?.[0]?.role||'').toLowerCase().trim()))return null;
  return {headers,origin};
}
async function fetchAllRows(identity,table){
  // Backend uses the authenticated leader's RLS, NOT a Supabase service-role key.
  const all=[];const pageSize=500;const maxRows=5000;
  for(let offset=0;offset<=maxRows;offset+=pageSize){
    const params=new URLSearchParams({select:'*',limit:String(pageSize),offset:String(offset)});
    const resp=await fetch(`${identity.origin}/rest/v1/${table}?${params}`,{headers:identity.headers});
    if(!resp.ok)throw Object.assign(new Error(`Tidak bisa membaca ${table} dari Supabase (HTTP ${resp.status}).`),{status:502,code:'SUPABASE_READ_FAILED'});
    const page=await resp.json();
    if(!Array.isArray(page))throw Object.assign(new Error(`Format data ${table} tidak sesuai.`),{status:502,code:'SUPABASE_BAD_RESPONSE'});
    if(offset===maxRows&&page.length)throw Object.assign(new Error('Jumlah data melebihi batas sinkronisasi 5000 baris per tabel. Hubungi pengelola aplikasi.'),{status:413,code:'SYNC_LIMIT'});
    all.push(...page);
    if(page.length<pageSize)break;
  }
  // Chronological order: older records above, newer activity at the bottom.
  // For timestamps that match or are absent, use the unique ID as a stable tie-breaker.
  const schema=SHEETS[table];
  const timeKey=schema.sortTimeKey;
  const groupKey=schema.groupSortKey;
  const key=schema.key;
  all.sort((a,b)=>{
    if(timeKey){
      const ta=Date.parse(a[timeKey]),tb=Date.parse(b[timeKey]);
      if(Number.isFinite(ta)&&Number.isFinite(tb)&&ta!==tb)return ta-tb;
      if(Number.isFinite(ta)!==Number.isFinite(tb))return Number.isFinite(ta)?-1:1;
    }
    if(groupKey){
      const grouped=String(a[groupKey]||'').localeCompare(String(b[groupKey]||''));
      if(grouped)return grouped;
    }
    return String(a[key]||'').localeCompare(String(b[key]||''));
  });
  return all;
}
async function fullSync(client,sid,identity,tables){
  const datasets={};
  for(const table of tables)datasets[table]=await fetchAllRows(identity,table);
  const summaries=new Map();
  if(tables.includes('stocktrace_intake_items')){
    for(const item of datasets.stocktrace_intake_items){
      if(item.deleted_at)continue;
      const id=String(item.id_intake||'');
      if(!id)continue;
      const summary=summaries.get(id)||{count:0,diffSkus:0,totalDiff:0,totalReject:0,totalAcceptedDiff:0};
      const difference=Number(item.qty_difference??(Number(item.qty_received)-Number(item.qty_document)));
      summary.count++;
      if(difference!==0)summary.diffSkus++;
      summary.totalDiff+=difference;
      summary.totalReject+=Number(item.qty_rejected||0);
      summary.totalAcceptedDiff+=Number(item.qty_accepted_difference??((Number(item.qty_received)-Number(item.qty_rejected||0))-Number(item.qty_document)));
      summaries.set(id,summary);
    }
  }
  const metadata=await client.spreadsheets.get({spreadsheetId:sid,fields:'sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))'});
  const names=new Set((metadata.data.sheets||[]).map(s=>s.properties?.title));
  for(const table of tables){
    const config=SHEETS[table];
    if(!names.has(config.tab))throw Object.assign(new Error(`Buat tab Google Sheets bernama ${config.tab} terlebih dahulu.`),{status:409,code:'SHEET_NOT_FOUND'});
  }
  // Grow destination grids before clearing, including large catalog imports.
  const growth=[];
  for(const table of tables){
    const config=SHEETS[table],props=metadata.data.sheets.find(s=>s.properties?.title===config.tab)?.properties;
    const rows=Number(props?.gridProperties?.rowCount),cols=Number(props?.gridProperties?.columnCount);
    if(!Number.isInteger(rows)||!Number.isInteger(cols)||!Number.isInteger(props?.sheetId))throw Object.assign(new Error('Ukuran tab tidak dapat diperiksa.'),{status:409,code:'SHEET_GRID_UNKNOWN'});
    if(datasets[table].length+1>rows)growth.push({appendDimension:{sheetId:props.sheetId,dimension:'ROWS',length:datasets[table].length+1-rows}});
    if(Math.max(26,config.columns.length)>cols)growth.push({appendDimension:{sheetId:props.sheetId,dimension:'COLUMNS',length:Math.max(26,config.columns.length)-cols}});
  }
  if(growth.length)await client.spreadsheets.batchUpdate({spreadsheetId:sid,requestBody:{requests:growth}});
  const ranges=tables.map(table=>a1(SHEETS[table].tab,'A:Z'));
  await client.spreadsheets.values.batchClear({spreadsheetId:sid,requestBody:{ranges}});
  const data=tables.map(table=>[table,SHEETS[table]]).map(([table,c])=>({
    range:a1(c.tab,`A1:${colLetter(c.columns.length)}${datasets[table].length+1}`),
    values:[c.labels,...datasets[table].map(r=>encodeRow(r,c,table==='stocktrace_intakes'?(summaries.get(r.id_intake)||{}):{}))]
  }));
  await client.spreadsheets.values.batchUpdate({spreadsheetId:sid,requestBody:{valueInputOption:'RAW',data}});
  const metadata2=await client.spreadsheets.get({spreadsheetId:sid,fields:'sheets(properties(sheetId,title))'});
  const formatRequests=[];
  for(const table of tables){
    const schema=SHEETS[table];
    const rowCount=datasets[table].length;
    const sheetId=metadata2.data.sheets?.find(s=>s.properties?.title===schema.tab)?.properties?.sheetId;
    if(Number.isInteger(sheetId)){
      if(rowCount)formatRequests.push(bodyFontRequest(sheetId,2,rowCount+1,schema.columns.length));
      if(Number.isInteger(schema.hiddenColumnIndex)){
        formatRequests.push({updateDimensionProperties:{range:{sheetId,dimension:'COLUMNS',startIndex:schema.hiddenColumnIndex,endIndex:schema.hiddenColumnIndex+1},properties:{hiddenByUser:true},fields:'hiddenByUser'}});
      }
    }
  }
  if(formatRequests.length)await client.spreadsheets.batchUpdate({spreadsheetId:sid,requestBody:{requests:formatRequests}});
  return Object.fromEntries(Object.entries(datasets).map(([name,rows])=>[name,rows.length]));
}
return {
  async fetch(request){
    if(request.method!=='POST')return fail(405,'METHOD_NOT_ALLOWED','POST only. This endpoint is not a public report.');
    if(Number(request.headers.get('content-length'))>MAX_BODY_BYTES)return fail(413,'TOO_LARGE','Body terlalu besar.');
    try{
      const supabase=getSupabaseConfig();
      const missing=[...(!supabase.url?['SUPABASE_URL']:[]),...(!supabase.publishableKey?['SUPABASE_PUBLISHABLE_KEY']:[]),...(!getWebhookSecret()?['STOCKTRACE_SHEETS_WEBHOOK_SECRET']:[])];
      try{getGoogleSheetsServiceAccount();}catch(error){missing.push(error.code||'GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON');}
      try{getSheetsSpreadsheetId('r1');getSheetsSpreadsheetId('intake');}catch(error){missing.push(error.code||'STOCKTRACE_INTEGRATION_TARGETS_JSON');}
      if(missing.length)return fail(503,'CONFIG_MISSING',`Konfigurasi integrasi belum lengkap: ${[...new Set(missing)].join(', ')}.`);
      let body;
      try{body=await request.json();}catch{return fail(400,'BAD_JSON','Body harus JSON valid.');}
      const secret=request.headers.get('x-stocktrace-sync-secret')||'';
      const webhook=constantTimeEqual(secret,getWebhookSecret());
      if(webhook){
        if(body?.schema!=='public'||!SHEETS[body.table]||!['INSERT','UPDATE','DELETE'].includes(body.type))
          return fail(400,'EVENT_INVALID','Event webhook tidak dikenali.');
        const record=body.type==='DELETE'?body.old_record:body.record;
        if(!record||typeof record!=='object')return fail(400,'RECORD_INVALID','Record webhook kosong.');
        const target=targetForTable(body.table);
        const client=await getClient(),sid=getSpreadsheetId(target),schema=SHEETS[body.table];
        const action=body.type==='DELETE'?await deleteOne(client,sid,schema,record):await upsertOne(client,sid,schema,record);
        if(body.table==='stocktrace_intakes')await refreshIntakeSummary(client,sid,record.id_intake);
        if(body.table==='stocktrace_intake_items')await refreshIntakeSummary(client,sid,record.id_intake);
        return json({ok:true,kind:'webhook',target,table:body.table,action});
      }
      // Existing mode "full" remains R1-only. V2.1 uses a separate explicit mode.
      const target=body?.mode==='full'?'r1':body?.mode==='full_penerimaan'?'penerimaan':body?.mode==='full_penjualan'?'sales':null;
      if(!target)return fail(401,'UNAUTHORIZED','Akses hanya untuk webhook terotorisasi, Leader (mode full), atau Leader (mode full_penerimaan).');
      const identity=await findLeader(request);
      if(!identity)return fail(403,'LEADER_REQUIRED','Hanya akun Leader aktif yang dapat sinkronisasi penuh.');
      if(target==='sales'){const ready=await fetch(`${identity.origin}/rest/v1/rpc/stocktrace_v21_member`,{method:'POST',headers:{...identity.headers,'Content-Type':'application/json'},body:'{}'});if(!ready.ok||await ready.json()!==true)return fail(403,'ACCOUNT_NOT_READY','Akun belum dapat mengakses data penjualan.');}
      const client=await getClient(),sid=getSpreadsheetId(target),counts=await fullSync(client,sid,identity,TARGETS[target].tables);
      return json({ok:true,kind:'full',target,counts});
    }catch(err){
      const status=err.status&&[400,401,403,409,413,502,503].includes(err.status)?err.status:502;
      const code=err.code||'SYNC_FAILED';
      // Google SDK errors sometimes include private details. Do NOT reflect them to the caller.
      console.error('StockTrace Sheets Sync gagal:',code,err?.response?.status||err?.status||'unknown',err.message);
      return fail(status,code,
        status===502?'Gagal sinkronisasi Google Sheets atau Supabase. Periksa Vercel Logs dan izin Editor Service Account.':err.message);
    }
  }
};

})();


// ===== API module: upload =====
const handler_upload = (() => {
// StockTrace — legacy small-file upload route, now uses shared integration config.

// Nama file menentukan route: api/upload.mjs -> /api/upload
// Web-standard Request/Response, Node.js >= 20, tanpa dependency eksternal.
// Google OAuth refresh token dan kredensial tersimpan HANYA di Vercel Environment Variables.

const MAX_BYTES = 4 * 1024 * 1024; // Vercel request body maksimal 4.5 MB (termasuk multipart overhead)
const ALLOWED = new Set(['jpg', 'jpeg', 'png', 'pdf', 'mp4', 'webm', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt']);
const SUPPORTED_ROLES = new Set(['staff', 'leader', 'admin', 'store leader', 'store_leader']);

function respond(payload, status = 200) {
  return Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } });
}
function reject(code, message, status) {
  return respond({ success: false, code, error: message }, status);
}
function envMissing() {
  const supabase = getSupabaseConfig();
  const oauth = getGoogleOAuthConfig();
  const missing = [
    ...(!supabase.url ? ['SUPABASE_URL'] : []),
    ...(!supabase.publishableKey ? ['SUPABASE_PUBLISHABLE_KEY'] : []),
    ...(!oauth.clientId ? ['GOOGLE_CLIENT_ID'] : []),
    ...(!oauth.clientSecret ? ['GOOGLE_CLIENT_SECRET'] : []),
    ...(!oauth.refreshToken ? ['GOOGLE_REFRESH_TOKEN'] : [])
  ];
  try { getDriveFolderId('r1'); } catch (error) { missing.push(error.code || 'STOCKTRACE_INTEGRATION_TARGETS_JSON'); }
  return [...new Set(missing)];
}
async function getAuthenticatedUser(request) {
  const authHeader = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) return { error: 'Sesi tidak dikirim. Silakan login kembali.', status: 401 };
  const token = match[1];
  const supabase = getSupabaseConfig();
  const origin = supabase.url;
  const commonHeaders = { apikey: supabase.publishableKey, Authorization: `Bearer ${token}` };
  // Validasi user langsung ke Supabase Auth; jangan percaya role dari localStorage.
  const response = await fetch(`${origin}/auth/v1/user`, { headers: commonHeaders });
  if (!response.ok) return { error: 'Sesi Supabase tidak valid atau kedaluwarsa. Login ulang.', status: 401 };
  const user = await response.json();
  if (!user?.id) return { error: 'ID akun tidak ditemukan di Supabase Auth.', status: 401 };
  // Pastikan akun sudah menjadi staf/leader di public.users sesuai RLS yang berlaku.
  const profileUrl = `${origin}/rest/v1/users?select=role&id_user=eq.${encodeURIComponent(user.id)}&limit=1`;
  const roleResponse = await fetch(profileUrl, { headers: commonHeaders });
  if (!roleResponse.ok) return { error: 'Profil pengguna tidak dapat dibaca (cek RLS SELECT public.users).', status: 403 };
  const roles = await roleResponse.json();
  const role = String(roles?.[0]?.role || '').toLowerCase().trim();
  if (!SUPPORTED_ROLES.has(role)) return { error: 'Akun belum memiliki role staff/leader/admin yang diizinkan.', status: 403 };
  return { user, role };
}
async function getGoogleAccessToken() {
  const oauth = getGoogleOAuthConfig();
  const params = new URLSearchParams({
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
    refresh_token: oauth.refreshToken,
    grant_type: 'refresh_token'
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: params
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.access_token) {
    console.error('OAuth token refresh gagal:', res.status, payload.error || 'no-access-token');
    throw Object.assign(new Error('Google OAuth gagal. Cek refresh token, OAuth client, dan izin Google Drive.'), { status: 502, code: 'GOOGLE_OAUTH_ERROR' });
  }
  return payload.access_token;
}
function normalizeFilename(filename) {
  return String(filename || 'berkas')
    .replace(/[\\/\x00-\x1f<>:"|?*]/g, '_').trim().slice(0, 120) || 'berkas';
}
function caseIdSafe(str) {
  return /^ST-[A-Za-z0-9_-]{5,45}$/.test(str);
}
async function sendToDrive(file, caseId) {
  const accessToken = await getGoogleAccessToken();
  const sanitizedName = normalizeFilename(file.name);
  const metadata = {
    name: `${caseId}__${sanitizedName}`,
    parents: [getDriveFolderId('r1')],
    description: `StockTrace — bukti kasus ${caseId}`
  };
  const boundary = `stocktrace_${crypto.randomUUID().replaceAll('-', '')}`;
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    JSON.stringify(metadata),
    `\r\n--${boundary}\r\nContent-Type: ${file.type || 'application/octet-stream'}\r\n\r\n`,
    file,
    `\r\n--${boundary}--\r\n`
  ]);
  const driveResponse = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink',
    { method: 'POST', headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    }, body }
  );
  const json = await driveResponse.json().catch(() => ({}));
  if (!driveResponse.ok || !json.id) {
    console.error('Google Drive upload gagal', driveResponse.status, json.error?.code, json.error?.message);
    throw Object.assign(new Error('Google Drive menolak upload. Periksa folder ID, izin akses folder, dan Google Drive API. Detail tersedia pada Vercel Logs.'), {status: 502, code: 'GOOGLE_DRIVE_ERROR'});
  }
  return {
    drive_file_id: json.id,
    drive_link: json.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(json.id)}/view`
  };
}

return {
  async fetch(request) {
    if (request.method === 'GET') {
      const missing = envMissing();
      // Diagnostik tidak menampilkan nilai kredensial.
      return respond({ ok: true, route: '/api/upload', configured: missing.length === 0,
        missing_settings: missing, max_file_mb: 4, message: 'Endpoint aktif. Gunakan POST multipart/form-data dari halaman login StockTrace.' });
    }
    if (request.method !== 'POST') return reject('METHOD_NOT_ALLOWED', 'Gunakan POST untuk mengunggah berkas.', 405);
    const contentLength = Number(request.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > 4.4 * 1024 * 1024) {
      return reject('TOO_LARGE', 'Batas Vercel Functions 4,5 MB termasuk multipart. Pilih berkas berukuran maksimal 4 MB.', 413);
    }
    const missing = envMissing();
    if (missing.length) return reject('CONFIG_MISSING', `Konfigurasi Vercel belum lengkap: ${missing.join(', ')}. Isi Settings → Environment Variables dan deploy ulang.`, 503);
    if (!request.headers.get('content-type')?.includes('multipart/form-data')) {
      return reject('INVALID_CONTENT_TYPE', 'Upload harus menggunakan FormData multipart/form-data.', 415);
    }
    try {
      const identity = await getAuthenticatedUser(request);
      if (identity.error) return reject('AUTH_DENIED', identity.error, identity.status);
      let form;
      try { form = await request.formData(); }
      catch (err) { return reject('BAD_MULTIPART', 'FormData tidak dapat dibaca; pastikan request berisi file.', 400); }
      const file = form.get('bukti_file');
      const caseId = String(form.get('id_kasus') || '');
      if (!file || typeof file.arrayBuffer !== 'function') return reject('NO_FILE', 'Field bukti_file harus berupa file.', 400);
      if (!caseIdSafe(caseId)) return reject('INVALID_CASE_ID', 'Format id_kasus tidak valid.', 400);
      if (file.size === 0 || file.size > MAX_BYTES) return reject('INVALID_SIZE', 'Ukuran file harus lebih dari 0 dan maksimal 4 MB.', 413);
      const extension = String(file.name || '').split('.').pop().toLowerCase();
      if (!ALLOWED.has(extension)) return reject('INVALID_TYPE', 'Format tidak diizinkan. Gunakan JPG, PNG, PDF, MP4, WEBM, DOC, DOCX, XLS, XLSX, CSV, atau TXT.', 415);
      // Kasus harus ada dan terlihat oleh akun ini (RLS): hindari bukti yatim.
      // Alur frontend membuat cases lebih dulu, kemudian upload satu per satu.
      const authToken = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
      const supabase = getSupabaseConfig();
      const origin = supabase.url;
      const visibleCaseResponse = await fetch(`${origin}/rest/v1/cases?select=id_kasus&id_kasus=eq.${encodeURIComponent(caseId)}&limit=1`, {
        headers: { apikey: supabase.publishableKey, Authorization: `Bearer ${authToken}` }
      });
      if (!visibleCaseResponse.ok) return reject('CASE_ACCESS_CHECK_FAILED','Gagal memvalidasi hak akses kasus.',403);
      const visibleCases = await visibleCaseResponse.json().catch(() => []);
      if (!Array.isArray(visibleCases) || visibleCases.length !== 1)
        return reject('CASE_NOT_FOUND','Kasus belum disimpan atau kamu tidak memiliki akses. Simpan laporan terlebih dahulu.',403);
      const result = await sendToDrive(file, caseId);
      return respond({ success: true, id_kasus: caseId, ...result, message: 'Berkas telah diterima Google Drive.' }, 200);
    } catch (error) {
      const status = error.status && [400,401,403,413,415,502,503].includes(error.status) ? error.status : 500;
      console.error('StockTrace /api/upload gagal:', error.code || 'UNEXPECTED', error.message || error);
      return reject(error.code || 'UPLOAD_SERVER_ERROR',
        status === 500 ? 'Terjadi kesalahan server. Lihat Vercel → Logs untuk rincian penyebab.' : error.message,
        status);
    }
  }
};

})();


// Section 3: public virtual frontend assets (exact original bytes).

// ===== Public asset: login.html =====
const asset_0 = [
  "<!DOCTYPE html>\n",
  "<html lang=\"id\">\n",
  "<head>\n",
  "    <meta charset=\"UTF-8\">\n",
  "    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0, viewport-fit=cover\">\n",
  "    <meta name=\"theme-color\" content=\"#1E293B\">\n",
  "    <meta name=\"color-scheme\" content=\"light\">\n",
  "    <title>StockTrace | Login ID Pengguna</title>\n",
  "    <link rel=\"preconnect\" href=\"https://cdn.jsdelivr.net\" crossorigin>\n",
  "    <script defer src=\"https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2\"></script>\n",
  "    <style>\n",
  "      /* Self-contained critical login styles: no Tailwind or remote stylesheet required. */\n",
  "      :root {\n",
  "        color-scheme: light;\n",
  "        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif;\n",
  "        color: #1e293b;\n",
  "        background: #f8fafc;\n",
  "        font-synthesis: none;\n",
  "        text-rendering: optimizeLegibility;\n",
  "        -webkit-font-smoothing: antialiased;\n",
  "        -moz-osx-font-smoothing: grayscale;\n",
  "      }\n",
  "      *, *::before, *::after { box-sizing: border-box; }\n",
  "      html { min-width: 320px; min-height: 100%; background: #f8fafc; }\n",
  "      body.st-login-page {\n",
  "        display:flex!important;\n",
  "        flex-direction:column!important;\n",
  "        align-items:center!important;\n",
  "        justify-content:center!important;\n",
  "        width: 100%;\n",
  "        min-height:100vh!important;\n",
  "        min-height:100dvh!important;\n",
  "        height: auto !important;\n",
  "        margin: 0;\n",
  "        padding: max(20px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(20px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));\n",
  "        overflow-x: hidden !important;\n",
  "        overflow-y: auto !important;\n",
  "        background: #f8fafc;\n",
  "        color: #1e293b;\n",
  "        font-family: inherit;\n",
  "        line-height: 1.5;\n",
  "      }\n",
  "      .st-login-card {\n",
  "        width: 100%;\n",
  "        max-width: 448px;\n",
  "        flex: 0 0 auto;\n",
  "        margin: auto;\n",
  "        padding: 32px;\n",
  "        border: 1px solid #e2e8f0;\n",
  "        border-radius: 9px;\n",
  "        background: #ffffff;\n",
  "        box-shadow: none;\n",
  "      }\n",
  "      .st-login-brand { display: flex; flex-direction: column; align-items: center; gap: 14px; margin: 0 0 28px; text-align: center; }\n",
  "      .st-login-mark { display: grid; width: 64px; height: 64px; place-items: center; border-radius: 8px; background: #1e293b; color: #60a5fa; }\n",
  "      .st-login-mark svg { display: block; width: 30px; height: 30px; }\n",
  "      .st-login-title { margin: 0; color: #1e293b; font-size: 26px; font-weight: 750; line-height: 1.2; letter-spacing: -.035em; }\n",
  "      .st-login-form { display: grid; gap: 18px; margin: 0; }\n",
  "      .st-login-field { display: grid; gap: 7px; min-width: 0; }\n",
  "      .st-login-label { display: block; color: #334155; font-size: 14px; font-weight: 600; line-height: 1.4; }\n",
  "      .st-login-input {\n",
  "        display: block; width: 100%; min-width: 0; min-height: 50px; margin: 0; padding: 12px 15px;\n",
  "        border: 1px solid #dbe3ef; border-radius: 11px; outline: none; background: #ffffff; color: #1e293b;\n",
  "        font: inherit; font-size: 16px; line-height: 1.4; box-shadow: 0 1px 2px rgba(15, 23, 42, .025);\n",
  "        transition: border-color .16s ease, box-shadow .16s ease;\n",
  "      }\n",
  "      .st-login-input::placeholder { color: #94a3b8; opacity: 1; }\n",
  "      .st-login-input:focus { border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59, 130, 246, .14); }\n",
  "      .st-login-button {\n",
  "        display: flex; width: 100%; min-height: 52px; align-items: center; justify-content: center; margin: 2px 0 0; padding: 12px 18px;\n",
  "        border: 1px solid #1e293b; border-radius: 11px; background: #1e293b; color: #ffffff;\n",
  "        font: inherit; font-size: 15px; font-weight: 700; line-height: 1.3; cursor: pointer;\n",
  "        transition: background-color .16s ease, border-color .16s ease, opacity .16s ease;\n",
  "      }\n",
  "      .st-login-button:hover:not(:disabled) { border-color: #334155; background: #334155; }\n",
  "      .st-login-button:focus-visible { outline: 3px solid rgba(59, 130, 246, .35); outline-offset: 3px; }\n",
  "      .st-login-button:disabled { cursor: wait; opacity: .62; }\n",
  "      .st-login-help { margin: 0; color: #64748b; font-size: 13px; line-height: 1.5; text-align: center; }\n",
  "      .st-login-status { margin: 0; padding: 12px 13px; border: 1px solid transparent; border-radius: 10px; font-size: 13px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }\n",
  "      .st-login-status[hidden] { display: none !important; }\n",
  "      .st-login-status.is-error { border-color: #fecaca; background: #fef2f2; color: #991b1b; }\n",
  "      .st-login-status.is-info { border-color: #bfdbfe; background: #eff6ff; color: #1e40af; }\n",
  "      @media (max-width: 480px) {\n",
  "        body.st-login-page { padding: max(14px, env(safe-area-inset-top)) 14px max(14px, env(safe-area-inset-bottom)); }\n",
  "        .st-login-card { padding: 25px 20px; border-radius: 9px; }\n",
  "        .st-login-brand { margin-bottom: 24px; }\n",
  "        .st-login-title { font-size: 24px; }\n",
  "      }\n",
  "      @media (prefers-reduced-motion: reduce) {\n",
  "        .st-login-input, .st-login-button { transition: none; }\n",
  "      }\n",
  "    </style>\n",
  "</head>\n",
  "<body class=\"st-login-page\">\n",
  "    <main class=\"st-login-card\" aria-labelledby=\"loginTitle\">\n",
  "        <header class=\"st-login-brand\">\n",
  "            <div class=\"st-login-mark\" aria-hidden=\"true\">\n",
  "                <svg viewBox=\"0 0 32 32\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\">\n",
  "                    <path d=\"M16 3.5 28 10.2v11.6L16 28.5 4 21.8V10.2L16 3.5Z\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linejoin=\"round\"/>\n",
  "                    <path d=\"m4.5 10.5 11.5 6.6 11.5-6.6M16 17.2v10.5M10.2 7l11.7 6.8v4.5\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linejoin=\"round\"/>\n",
  "                </svg>\n",
  "            </div>\n",
  "            <h1 id=\"loginTitle\" class=\"st-login-title\">StockTrace</h1>\n",
  "        </header>\n",
  "\n",
  "        <form id=\"loginForm\" class=\"st-login-form\">\n",
  "            <div class=\"st-login-field\">\n",
  "                <label class=\"st-login-label\" for=\"loginId\">ID Pengguna</label>\n",
  "                <input class=\"st-login-input\" type=\"text\" id=\"loginId\" maxlength=\"12\" minlength=\"10\" pattern=\"NP-(LDR|STF)-[0-9]{3}\" placeholder=\"Contoh: NP-STF-001\" autocomplete=\"username\" autocapitalize=\"characters\" spellcheck=\"false\" required>\n",
  "            </div>\n",
  "            <div class=\"st-login-field\">\n",
  "                <label class=\"st-login-label\" for=\"password\">Kata Sandi</label>\n",
  "                <input class=\"st-login-input\" type=\"password\" id=\"password\" autocomplete=\"current-password\" required>\n",
  "            </div>\n",
  "            <button type=\"submit\" id=\"btnLogin\" class=\"st-login-button\" disabled>Masuk</button>\n",
  "            <p class=\"st-login-help\">Lupa kata sandi? Hubungi administrator.</p>\n",
  "            <p id=\"loginStatus\" class=\"st-login-status\" role=\"alert\" aria-live=\"polite\" hidden></p>\n",
  "        </form>\n",
  "    </main>\n",
  "\n",
  "    <script>\n",
  "    // Supabase publishable key boleh berada di frontend. Jangan gunakan service_role/secret key di sini.\n",
  "    const form = document.getElementById('loginForm');\n",
  "    const statusEl = document.getElementById('loginStatus');\n",
  "    const btn = document.getElementById('btnLogin');\n",
  "    let sb = null;\n",
  "    let supabaseConfig = null;\n",
  "\n",
  "    function showStatus(message, isError = true) {\n",
  "        statusEl.textContent = message;\n",
  "        statusEl.hidden = false;\n",
  "        statusEl.className = isError ? 'st-login-status is-error' : 'st-login-status is-info';\n",
  "    }\n",
  "\n",
  "    async function initClient(){\n",
  "      try{\n",
  "        if (!window.supabase?.createClient) throw new Error('Library Supabase gagal dimuat.');\n",
  "        const resp=await fetch('/api/public-config');\n",
  "        const cfg=await resp.json().catch(()=>({}));\n",
  "        if(!resp.ok||!cfg.supabase_url||!cfg.supabase_publishable_key)throw new Error(cfg.error||'Konfigurasi aplikasi tidak siap.');\n",
  "        supabaseConfig=cfg;\n",
  "        try{\n",
  "          const projectRef=new URL(cfg.supabase_url).hostname.split('.')[0];\n",
  "          localStorage.removeItem(`sb-${projectRef}-auth-token`);\n",
  "          localStorage.removeItem('user_role');localStorage.removeItem('user_name');\n",
  "        }catch(_){}\n",
  "        sb=window.supabase.createClient(cfg.supabase_url,cfg.supabase_publishable_key,{\n",
  "          auth:{storage:window.sessionStorage,persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}\n",
  "        });\n",
  "        btn.disabled=false;\n",
  "      }catch(e){showStatus('Koneksi aplikasi gagal: '+e.message);btn.disabled=true;}\n",
  "    }\n",
  "    btn.disabled=true;\n",
  "    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initClient,{once:true});\n",
  "    else initClient();\n",
  "\n",
  "\n",
  "    function safeAuthStorageSnapshot() {\n",
  "        let projectRef = 'unknown';\n",
  "        let expectedStorageKey = 'unknown';\n",
  "        try {\n",
  "            projectRef = new URL(supabaseConfig.supabase_url).hostname.split('.')[0];\n",
  "            expectedStorageKey = `sb-${projectRef}-auth-token`;\n",
  "        } catch (_) {}\n",
  "        let storageReadable = false;\n",
  "        let expectedKeyExists = false;\n",
  "        let supabaseKeys = [];\n",
  "        try {\n",
  "            storageReadable = true;\n",
  "            expectedKeyExists = sessionStorage.getItem(expectedStorageKey) !== null;\n",
  "            supabaseKeys = Object.keys(sessionStorage).filter(k => k.startsWith('sb-') && k.endsWith('-auth-token'));\n",
  "        } catch (_) {}\n",
  "        return {\n",
  "            origin: window.location.origin,\n",
  "            projectRef,\n",
  "            expectedStorageKey,\n",
  "            storageReadable,\n",
  "            expectedKeyExists,\n",
  "            supabaseKeys\n",
  "        };\n",
  "    }\n",
  "\n",
  "    async function showSessionTrace(stage) {\n",
  "        let sessionFound = false;\n",
  "        let sessionReadError = '';\n",
  "        try {\n",
  "            const result = await sb.auth.getSession();\n",
  "            sessionFound = Boolean(result.data?.session?.access_token && result.data?.session?.refresh_token);\n",
  "            sessionReadError = result.error?.message || '';\n",
  "        } catch (error) {\n",
  "            sessionReadError = error?.message || 'Gagal membaca sesi';\n",
  "        }\n",
  "        const snapshot = safeAuthStorageSnapshot();\n",
  "        const detail = [\n",
  "            `Tahap: ${stage}`,\n",
  "            `Origin: ${snapshot.origin}`,\n",
  "            `Project ref: ${snapshot.projectRef}`,\n",
  "            `getSession menemukan sesi: ${sessionFound ? 'YA' : 'TIDAK'}`,\n",
  "            `sessionStorage dapat dibaca: ${snapshot.storageReadable ? 'YA' : 'TIDAK'}`,\n",
  "            `Storage key yang diharapkan: ${snapshot.expectedStorageKey}`,\n",
  "            `Key ditemukan: ${snapshot.expectedKeyExists ? 'YA' : 'TIDAK'}`,\n",
  "            `Key Supabase yang ditemukan: ${snapshot.supabaseKeys.length ? snapshot.supabaseKeys.join(', ') : 'Tidak ada'}`,\n",
  "            `Detail getSession: ${sessionReadError || 'Tidak ada error'}`\n",
  "        ].join('\\n');\n",
  "        console.info('StockTrace login session trace', {\n",
  "            stage, ...snapshot, sessionFound, sessionReadError\n",
  "        });\n",
  "        return {sessionFound, snapshot, detail};\n",
  "    }\n",
  "\n",
  "    function explainAuthError(error) {\n",
  "        const code = error?.code || '';\n",
  "        const message = String(error?.message || 'Tidak diketahui');\n",
  "        if (code === 'invalid_credentials' || /invalid login credentials/i.test(message)) {\n",
  "            return 'ID Pengguna atau kata sandi tidak cocok.';\n",
  "        }\n",
  "        if (code === 'email_not_confirmed' || /email not confirmed/i.test(message)) {\n",
  "            return 'Akun belum siap digunakan. Hubungi administrator sistem.';\n",
  "        }\n",
  "        if (code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit') {\n",
  "            return 'Terlalu banyak percobaan login. Coba lagi setelah batas permintaan berakhir.';\n",
  "        }\n",
  "        return 'Login tidak berhasil. Periksa ID Pengguna, kata sandi, atau hubungi administrator.';\n",
  "    }\n",
  "\n",
  "    form.addEventListener('submit', async function (e) {\n",
  "        e.preventDefault();\n",
  "        if (!sb) return showStatus('Supabase belum siap. Periksa koneksi ke CDN dan konfigurasi proyek.');\n",
  "        const loginId = document.getElementById('loginId').value.trim().toUpperCase();\n",
  "        const password = document.getElementById('password').value;\n",
  "        btn.disabled = true;\n",
  "        btn.textContent = 'Memeriksa akun...';\n",
  "        statusEl.hidden = true;\n",
  "        statusEl.textContent = '';\n",
  "\n",
  "        let stage = 'auth';\n",
  "        try {\n",
  "            if (!/^NP-(?:LDR|STF)-\\d{3}$/.test(loginId)) throw new Error('Format ID Pengguna tidak sesuai.');\n",
  "            // Kata sandi dan ID ditangani oleh API login khusus; email tidak terlihat/diisi pada UI.\n",
  "            const response=await fetch('/api/id-login',{\n",
  "              method:'POST',headers:{'Content-Type':'application/json'},\n",
  "              body:JSON.stringify({login_id:loginId,password})\n",
  "            });\n",
  "            const authResult=await response.json().catch(()=>({}));\n",
  "            if (!response.ok||!authResult.access_token||!authResult.refresh_token) {\n",
  "                throw new Error(authResult.error||'ID Pengguna atau kata sandi tidak cocok.');\n",
  "            }\n",
  "            const {data: authData,error: authError}=await sb.auth.setSession({\n",
  "              access_token:authResult.access_token,refresh_token:authResult.refresh_token\n",
  "            });\n",
  "            if (authError) throw authError;\n",
  "            if (!authData?.user?.id) throw new Error('Login tidak menghasilkan ID pengguna.');\n",
  "\n",
  "            stage = 'session-persist';\n",
  "            const afterSetSession = await showSessionTrace('sesudah setSession');\n",
  "            if (!afterSetSession.sessionFound || !afterSetSession.snapshot.expectedKeyExists) {\n",
  "                showStatus('DIAGNOSTIK: sesi belum terbukti tersimpan. Jangan lanjut ke dashboard.\\n' + afterSetSession.detail);\n",
  "                return;\n",
  "            }\n",
  "\n",
  "            stage = 'profile';\n",
  "            showStatus('Autentikasi berhasil. Memeriksa profil dan akses pengguna...', false);\n",
  "            // Tabel public.users harus punya id_user (UUID Auth), nama_lengkap, dan role.\n",
  "            const {data: userData, error: userError} = await sb\n",
  "                .from('users')\n",
  "                .select('role, nama_lengkap')\n",
  "                .eq('id_user', authData.user.id)\n",
  "                .maybeSingle();\n",
  "            if (userError) {\n",
  "                const detail = userError.message || 'Akses profil ditolak.';\n",
  "                const err = new Error('Profil gagal dibaca: ' + detail + ' (kode: ' + (userError.code || '-') + '). Periksa tabel public.users dan RLS SELECT.');\n",
  "                err.cause = userError;\n",
  "                throw err;\n",
  "            }\n",
  "            if (!userData) {\n",
  "                throw new Error('Akun berhasil login ke Supabase Auth, tetapi profilnya tidak ada/tersembunyi di public.users. Periksa kecocokan auth.users.id dengan public.users.id_user dan policy RLS.');\n",
  "            }\n",
  "            if (!userData.role) {\n",
  "                throw new Error('Profil ditemukan tetapi kolom role kosong. Atur role akun di public.users terlebih dahulu.');\n",
  "            }\n",
  "            // Data sessionStorage hanya untuk tampilan. Akses sebenarnya harus dijaga oleh RLS/backend.\n",
  "            sessionStorage.setItem('user_role', String(userData.role));\n",
  "            sessionStorage.setItem('user_name', String(userData.nama_lengkap || 'Pengguna'));\n",
  "            const beforeRedirect = await showSessionTrace('tepat sebelum pindah ke dashboard');\n",
  "            if (!beforeRedirect.sessionFound || !beforeRedirect.snapshot.expectedKeyExists) {\n",
  "                showStatus('DIAGNOSTIK: sesi hilang sebelum dashboard dibuka.\\n' + beforeRedirect.detail);\n",
  "                return;\n",
  "            }\n",
  "            showStatus('Login berhasil dan sesi terdeteksi tersimpan. Membuka dashboard...', false);\n",
  "            window.location.replace('index.html');\n",
  "        } catch (error) {\n",
  "            console.error('Login gagal pada tahap ' + stage, error);\n",
  "            if (stage === 'profile') {\n",
  "                // Hindari sesi setengah masuk ketika akun Auth belum mempunyai profil/izin yang benar.\n",
  "                try { await sb.auth.signOut(); } catch (_) {}\n",
  "                showStatus('Login berhasil, tetapi profil belum siap. Hubungi administrator sistem.');\n",
  "            } else {\n",
  "                showStatus(error?.message?.includes('Format ID')?error.message:explainAuthError(error));\n",
  "            }\n",
  "        } finally {\n",
  "            btn.disabled = false;\n",
  "            btn.textContent = 'Masuk';\n",
  "        }\n",
  "    });\n",
  "    </script>\n",
  "</body>\n",
  "</html>\n",
].join('');

// ===== Public asset: assets/pages/about.html =====
const asset_1 = [
  "<!doctype html>\n",
  "<html lang=\"id\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"color-scheme\" content=\"light\"><meta name=\"theme-color\" content=\"#111e34\">\n",
  "<meta name=\"description\" content=\"Informasi resmi proyek prototipe StockTrace: dokumentasi selisih stok dan pengelolaan bukti kasus.\">\n",
  "<title>Tentang — StockTrace</title><link rel=\"stylesheet\" href=\"/assets/public.css\"></head>\n",
  "<body><a class=\"skip\" href=\"#main\">Lewati ke isi</a>\n",
  "<header class=\"topbar\"><div class=\"wrap top-inner\"><a class=\"brand\" href=\"/about.html\"><span class=\"symbol\" aria-hidden=\"true\">S</span>StockTrace</a><nav class=\"nav\" aria-label=\"Navigasi utama\"><a href=\"/about.html\">Tentang</a><a href=\"/privacy.html\">Privasi</a><a href=\"/terms.html\">Ketentuan</a><a class=\"signin\" href=\"/login.html\">Masuk</a></nav></div></header>\n",
  "<main id=\"main\"><section class=\"hero\"><div class=\"wrap\"><div class=\"eyebrow\">Prototipe akademik • Manajemen Risiko</div><h1>Bukti stok lebih mudah dicatat, ditemukan, dan ditindaklanjuti.</h1><p>StockTrace adalah prototipe aplikasi web untuk mendokumentasikan kasus selisih stok fisik dan sistem, menghubungkan bukti, serta membantu pemantauan tindak lanjut pada studi kasus ritel Nada Puspita Pentacity.</p><div class=\"actions\"><a class=\"button\" href=\"/login.html\">Masuk untuk pengguna terdaftar</a><a class=\"button button-alt\" href=\"/privacy.html\">Cara kami mengelola data</a></div></div></section>\n",
  "<div class=\"wrap content\"><section class=\"section\"><h2>Fungsi utama StockTrace</h2><div class=\"cards\"><article class=\"card\"><h3>Pencatatan kasus</h3><p>Staf mencatat SKU, jumlah stok fisik dan sistem, kronologi, serta dugaan penyebab. Dugaan tidak otomatis dianggap sebagai kesimpulan teknis.</p></article><article class=\"card\"><h3>Arsip bukti</h3><p>Foto penerimaan, bukti transaksi, rekap stok, dan dokumen pendukung dapat dihubungkan ke kasus. Berkas disimpan melalui integrasi Google Drive yang diotorisasi.</p></article><article class=\"card\"><h3>Pemantauan penanganan</h3><p>Pengelola yang berwenang dapat menelusuri status kasus, catatan tindak lanjut, dan riwayat aktivitas untuk kebutuhan pemeriksaan.</p></article></div></section>\n",
  "<section class=\"section copy\"><h2>Kenapa dikembangkan?</h2><p>Dalam studi kasus gerai, terdapat kejadian perbedaan stok fisik dan stok pada sistem yang membutuhkan penelusuran bersama staf, store leader, dan fungsi perusahaan terkait. Pencatatan bukti per kasus diharapkan memudahkan pemeriksaan tanpa menggantikan sistem stok utama.</p><p>StockTrace <strong>bukan</strong> pengganti Shopify, Meta Dashboard, Modinity Dashboard, SOP, atau keputusan unit IT/MD. Sistem ini tidak dapat menyelesaikan selisih stok secara otomatis.</p></section>\n",
  "<section class=\"section copy\"><h2>Untuk siapa?</h2><p>Akses aplikasi dibatasi bagi pengguna yang terdaftar. Peran staf berfokus pada pelaporan dan bukti; peran leader berfokus pada pemeriksaan serta status penanganan. Hak akses akhir bergantung pada konfigurasi Supabase dan kebijakan penyelenggara.</p><div class=\"notice\"><p><strong>Status:</strong> proyek pengembangan/pengujian akademik. Penyebutan lokasi studi kasus tidak menyatakan bahwa aplikasi telah diadopsi atau disahkan sebagai sistem resmi oleh perusahaan. Jangan unggah data nyata pelanggan atau dokumen rahasia perusahaan tanpa izin.</p></div></section>\n",
  "<section class=\"section copy\"><h2>Google Drive dan privasi</h2><p>Google Drive digunakan untuk menyimpan berkas bukti yang dikirim melalui aplikasi, dengan izin OAuth pada akun penyimpanan yang ditunjuk. StockTrace tidak meminta akses penuh ke seluruh Drive dan tidak memerlukan pengguna membagikan file sebagai publik.</p><p>Baca <a href=\"/privacy.html\">Kebijakan Privasi StockTrace</a> untuk memahami jenis data, pemrosesan, penyimpanan, pembatasan akses, dan cara menghubungi pengelola.</p></section>\n",
  "</div></main><footer class=\"footer\"><div class=\"wrap footer-inner\"><div><strong>StockTrace</strong><div class=\"tiny\">Prototipe akademik pengelolaan bukti selisih stok. Bukan sistem persediaan resmi perusahaan.</div></div><nav aria-label=\"Tautan tambahan\"><a href=\"/about.html\">Tentang</a><a href=\"/privacy.html\">Kebijakan privasi</a><a href=\"/terms.html\">Ketentuan penggunaan</a></nav></div></footer></body></html>",
].join('');

// ===== Public asset: assets/pages/privacy.html =====
const asset_2 = [
  "<!doctype html>\n",
  "<html lang=\"id\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"color-scheme\" content=\"light\"><meta name=\"theme-color\" content=\"#111e34\">\n",
  "<meta name=\"description\" content=\"Informasi resmi proyek prototipe StockTrace: dokumentasi selisih stok dan pengelolaan bukti kasus.\">\n",
  "<title>Kebijakan Privasi — StockTrace</title><link rel=\"stylesheet\" href=\"/assets/public.css\"></head>\n",
  "<body><a class=\"skip\" href=\"#main\">Lewati ke isi</a>\n",
  "<header class=\"topbar\"><div class=\"wrap top-inner\"><a class=\"brand\" href=\"/about.html\"><span class=\"symbol\" aria-hidden=\"true\">S</span>StockTrace</a><nav class=\"nav\" aria-label=\"Navigasi utama\"><a href=\"/about.html\">Tentang</a><a href=\"/privacy.html\">Privasi</a><a href=\"/terms.html\">Ketentuan</a><a class=\"signin\" href=\"/login.html\">Masuk</a></nav></div></header>\n",
  "<main id=\"main\" class=\"wrap content\"><article class=\"doc\"><h1>Kebijakan Privasi StockTrace</h1><p class=\"meta\">Pembaruan: 24 November 2026 • Berlaku untuk prototipe StockTrace yang dikelola tim proyek</p>\n",
  "<p>StockTrace adalah prototipe dokumentasi dan penelusuran kasus selisih stok pada studi kasus ritel. Halaman ini menjelaskan praktik pengelolaan data yang dirancang dan diimplementasikan pada aplikasi yang menggunakan autentikasi Supabase, backend Vercel, dan penyimpanan bukti Google Drive. Sebelum digunakan untuk data nyata perusahaan, konfigurasi teknis, izin penggunaan, dan kebijakan internal harus ditinjau bersama pihak yang berwenang.</p>\n",
  "<h2>1. Jenis informasi yang diproses</h2><ul><li><strong>Akun:</strong> email, identitas profil pengguna yang didaftarkan, peran Staff/Leader, dan informasi sesi autentikasi yang dikelola Supabase.</li><li><strong>Laporan kasus:</strong> ID kasus, tanggal dan waktu, SKU, nama produk, stok sistem, stok fisik, selisih, dugaan penyebab, kronologi, dan status.</li><li><strong>Bukti:</strong> file yang dipilih pengguna (misalnya foto, PDF, video singkat, dokumen penjualan atau penerimaan), nama file, ID file Google Drive, dan metadata terkait kasus.</li><li><strong>Riwayat:</strong> pengguna yang melakukan tindakan, waktu, perubahan status, dan catatan tindak lanjut.</li><li><strong>Operasional gerai:</strong> penerimaan, SKU dan kode produk, nomor struk, harga, diskon, jumlah penjualan, identitas sales, retur, catatan persetujuan dan saldo awal terverifikasi. Kamera digunakan untuk membaca kode produk; modul pemindai tidak mengunggah rekaman kamera.</li><li><strong>Data teknis:</strong> catatan operasional minimum yang dihasilkan oleh penyedia hosting, autentikasi, dan layanan penyimpanan untuk keamanan atau penanganan error.</li></ul>\n",
  "<h2>2. Tujuan penggunaan</h2><p>Informasi digunakan untuk autentikasi pengguna, pencatatan dan pelacakan kasus, pengelolaan dokumen pendukung, pemeriksaan oleh pengguna yang berwenang, pembuatan rekap, dan penanganan kendala teknis. Informasi Google Drive yang diakses melalui API hanya digunakan untuk fungsi penyimpanan dan pengambilan berkas yang relevan dengan aplikasi, bukan untuk iklan, penjualan data, atau profil pemasaran.</p>\n",
  "<h2>3. Google Drive API dan ruang akses</h2><p>StockTrace menggunakan izin OAuth Google Drive terbatas <code>https://www.googleapis.com/auth/drive.file</code>. Dalam konfigurasi prototipe, backend menggunakan akun penyimpanan yang telah memberikan izin untuk membuat berkas bukti di folder tujuan yang dikonfigurasi. Aplikasi mengakses berkas yang dibuat atau diberikan akses kepada aplikasi dalam cakupan tersebut; tidak meminta izin untuk melihat seluruh dokumen pribadi lain di Drive pengguna.</p><p>Token Google OAuth disimpan di pengaturan rahasia backend pada platform hosting dan tidak seharusnya dikirim sebagai bagian dari HTML publik. Pengguna dapat meninjau dan mencabut akses aplikasi pada <a href=\"https://myaccount.google.com/permissions\" target=\"_blank\" rel=\"noopener noreferrer\">pengaturan keamanan Akun Google</a>; pencabutan akses dapat menghentikan kemampuan upload atau unduh aplikasi.</p>\n",
  "<h2>4. Penyimpanan dan penyedia layanan</h2><p>Data akun, transaksi dan metadata kasus disimpan menggunakan <strong>Supabase</strong>; file bukti disimpan pada <strong>Google Drive</strong> yang dikonfigurasi; fungsi web dan penghubung layanan berjalan melalui <strong>Vercel</strong>. Data yang diperlukan diproses oleh penyedia tersebut untuk menjalankan layanan. Data rekap dapat disalin ke Google Sheets yang dikonfigurasi untuk pihak berwenang. File Drive tidak perlu dibagikan secara publik untuk ditampilkan lewat mekanisme akses aplikasi yang berwenang.</p>\n",
  "<h2>5. Akses dan perlindungan</h2><p>Akses diarahkan melalui autentikasi Supabase dan kontrol berbasis peran; rincian pembatasan akses mengikuti kebijakan Row Level Security (RLS) dan konfigurasi backend yang aktif. Akun Staff dan Leader dapat mempunyai cakupan akses berbeda. Tidak ada layanan internet yang sepenuhnya bebas risiko; keamanan harus dievaluasi secara berkala sebelum menyimpan dokumen sensitif.</p>\n",
  "<h2>6. Penyimpanan, koreksi, dan penghapusan</h2><p>Untuk tahap prototipe, jadwal retensi dan prosedur penghapusan data secara menyeluruh belum ditetapkan sebagai kebijakan resmi perusahaan. Permintaan koreksi atau penghapusan data uji dapat disampaikan kepada kontak di bawah untuk dievaluasi berdasarkan kewenangan pengelola. Penghapusan metadata di Supabase dan file asli di Google Drive dapat memerlukan tindakan terpisah.</p>\n",
  "<h2>7. Data sensitif dan penggunaan terbatas</h2><p>Pengguna tidak boleh mengunggah informasi pribadi pelanggan, dokumen finansial rahasia, atau rekaman tanpa persetujuan yang sesuai. Dalam fase pengujian, gunakan file simulasi yang tidak mengandung data personal. Data dari Google API tidak digunakan untuk tujuan periklanan atau dibagikan untuk penggunaan pemasaran.</p>\n",
  "<h2>8. Hak pengguna dan kontak</h2><p>Untuk menanyakan pemrosesan data atau meminta peninjauan akses, koreksi, dan penghapusan data uji, hubungi tim pengelola proyek di <a href=\"mailto:stocktrace.nppentacity@gmail.com\">stocktrace.nppentacity@gmail.com</a>. Pastikan alamat kontak ini tetap aktif sebelum memublikasikan halaman.</p>\n",
  "<h2>9. Perubahan kebijakan</h2><p>Dokumen ini dapat diperbarui mengikuti pengembangan aplikasi, perubahan integrasi, dan kesepakatan pihak terkait. Tanggal pembaruan terbaru dicantumkan di bagian atas halaman.</p>\n",
  "<p><a href=\"/about.html\">Kembali ke halaman tentang StockTrace</a></p></article></main><footer class=\"footer\"><div class=\"wrap footer-inner\"><div><strong>StockTrace</strong><div class=\"tiny\">Prototipe akademik pengelolaan bukti selisih stok. Bukan sistem persediaan resmi perusahaan.</div></div><nav aria-label=\"Tautan tambahan\"><a href=\"/about.html\">Tentang</a><a href=\"/privacy.html\">Kebijakan privasi</a><a href=\"/terms.html\">Ketentuan penggunaan</a></nav></div></footer></body></html>",
].join('');

// ===== Public asset: assets/pages/terms.html =====
const asset_3 = [
  "<!doctype html>\n",
  "<html lang=\"id\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"color-scheme\" content=\"light\"><meta name=\"theme-color\" content=\"#111e34\">\n",
  "<meta name=\"description\" content=\"Informasi resmi proyek prototipe StockTrace: dokumentasi selisih stok dan pengelolaan bukti kasus.\">\n",
  "<title>Ketentuan Penggunaan — StockTrace</title><link rel=\"stylesheet\" href=\"/assets/public.css\"></head>\n",
  "<body><a class=\"skip\" href=\"#main\">Lewati ke isi</a>\n",
  "<header class=\"topbar\"><div class=\"wrap top-inner\"><a class=\"brand\" href=\"/about.html\"><span class=\"symbol\" aria-hidden=\"true\">S</span>StockTrace</a><nav class=\"nav\" aria-label=\"Navigasi utama\"><a href=\"/about.html\">Tentang</a><a href=\"/privacy.html\">Privasi</a><a href=\"/terms.html\">Ketentuan</a><a class=\"signin\" href=\"/login.html\">Masuk</a></nav></div></header>\n",
  "<main id=\"main\" class=\"wrap content\"><article class=\"doc\"><h1>Ketentuan Penggunaan StockTrace</h1><p class=\"meta\">Pembaruan: 24 November 2026 • Ketentuan untuk prototipe dan pengujian</p>\n",
  "<h2>1. Ruang lingkup</h2><p>StockTrace adalah prototipe aplikasi dokumentasi bukti kasus selisih stok dalam kegiatan akademik. Layanan belum dinyatakan sebagai sistem resmi, disetujui, atau dioperasikan oleh perusahaan yang menjadi studi kasus. Nama lokasi usaha dalam penjelasan aplikasi hanya menerangkan konteks penelitian.</p>\n",
  "<h2>2. Penggunaan oleh akun terdaftar</h2><p>Hanya pengguna yang memiliki akun sah dan diberikan izin oleh pengelola aplikasi yang dapat memasuki modul internal. Dilarang meminjamkan akses, mengambil data di luar kewenangan, atau mengunggah file yang tidak relevan dengan tujuan pengujian.</p>\n",
  "<h2>3. Dokumen dan bukti</h2><p>Pengguna bertanggung jawab untuk memastikan berkas yang dikirim boleh diproses dan disimpan. Gunakan data simulasi kecuali sudah ada izin dan prosedur resmi penggunaan data perusahaan. Penyimpanan file atau perubahan status tidak berarti sebab selisih sudah terbukti atau laporan telah disetujui manajemen perusahaan.</p>\n",
  "<h2>4. Batasan dan ketersediaan</h2><p>Fitur dan integrasi dapat berubah selama pengembangan. Sistem dapat mengalami gangguan, dan ukuran berkas dibatasi oleh konfigurasi hosting. StockTrace merupakan alat pendukung dokumentasi dan monitoring penjualan, bukan sistem pembayaran atau sumber tunggal kebenaran persediaan; catatan resmi tetap mengikuti sistem dan SOP yang berlaku.</p>\n",
  "<h2>5. Google Drive</h2><p>Integrasi menggunakan izin Google yang diberikan oleh pengelola akun penyimpanan. Penyalahgunaan token, pembagian file publik tanpa izin, atau akses di luar cakupan aplikasi dilarang. Baca <a href=\"/privacy.html\">Kebijakan Privasi</a> untuk informasi tentang data dan integrasi pihak ketiga.</p>\n",
  "<h2>6. Kontak</h2><p>Untuk masukan dan pertanyaan seputar pengujian: <a href=\"mailto:stocktrace.nppentacity@gmail.com\">stocktrace.nppentacity@gmail.com</a>.</p><p><a href=\"/about.html\">Kembali ke halaman tentang StockTrace</a></p></article></main><footer class=\"footer\"><div class=\"wrap footer-inner\"><div><strong>StockTrace</strong><div class=\"tiny\">Prototipe akademik pengelolaan bukti selisih stok. Bukan sistem persediaan resmi perusahaan.</div></div><nav aria-label=\"Tautan tambahan\"><a href=\"/about.html\">Tentang</a><a href=\"/privacy.html\">Kebijakan privasi</a><a href=\"/terms.html\">Ketentuan penggunaan</a></nav></div></footer></body></html>",
].join('');

// ===== Public asset: assets/style.css =====
const asset_4 = [
  "/* StockTrace V2 | Original Professional Navy/Blue Dashboard (29 Okt 2026)\n",
  " * Intentionally keeps the ORIGINAL desktop dashboard, navy sidebar, 4 KPI cards,\n",
  " * desktop case/archive tables, and all application functionality.\n",
  " * Desktop design from the screenshot is the source of truth; all devices keep LEFT navigation.\n",
  " */\n",
  ":root{--st-rose:#2563EB;--st-rose-deep:#1D4ED8;--st-rose-soft:#EFF6FF;--st-rose-line:#BFDBFE;--st-navy:#1E293B}\n",
  "body{background:#F8FAFC}\n",
  "/* Preserve recognizable original NAVY sidebar; highlight branding and current menu only. */\n",
  "aside.bg-npnavy{background:var(--st-navy)!important}\n",
  "aside .ph-package.text-blue-400{color:#60A5FA!important}\n",
  "aside nav button{border:1px solid transparent}\n",
  "aside nav button:hover{background:#334155!important}\n",
  "aside nav button.st-active-nav{background:#344154!important;color:#FFF!important;border-color:#475569}\n",
  "aside nav button.st-active-nav i{color:#93C5FD}\n",
  "/* Keep classic laptop header + desktop-wide search. */\n",
  "main>header{background:white;border-bottom:1px solid #E2E8F0;box-shadow:0 1px 3px rgba(15,23,42,.025)}\n",
  "/* Original four-KPI design and table remain untouched; subtle hover only. */\n",
  "#view-dashboard .grid.grid-cols-2.xl\\:grid-cols-4>div{border-color:#E2E8F0;transition:box-shadow .18s,border-color .18s}\n",
  "@media(hover:hover){#view-dashboard .grid.grid-cols-2.xl\\:grid-cols-4>div:hover{box-shadow:0 5px 18px rgba(30,41,59,.055);border-color:#BFDBFE}}\n",
  "#view-dashboard .bg-white.rounded-xl,#view-archive .bg-white.rounded-xl{border-color:#E5E7EB}\n",
  "/* Exact professional blue actions/links/badges as in the desktop screenshot. */\n",
  ".bg-blue-600{background-color:var(--st-rose)!important}\n",
  ".hover\\:bg-blue-700:hover{background-color:var(--st-rose-deep)!important}\n",
  ".text-blue-600,.text-blue-700{color:var(--st-rose-deep)!important}\n",
  ".hover\\:text-blue-700:hover{color:var(--st-rose-deep)!important}\n",
  ".bg-blue-50{background-color:var(--st-rose-soft)!important}\n",
  ".border-blue-200,.border-blue-300{border-color:var(--st-rose-line)!important}\n",
  ".status-chip{background:#DBEAFE;color:#1E40AF;border:1px solid #BFDBFE}\n",
  "button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline-color:var(--st-rose)!important}\n",
  "input:focus,textarea:focus,select:focus{--tw-ring-color:rgba(182,87,120,.24)}\n",
  "#view-dashboard .st-data-table table,#view-archive .st-data-table table{border-collapse:collapse}\n",
  "#view-dashboard .st-data-table th,#view-archive .st-data-table th{white-space:nowrap}\n",
  "#view-dashboard .st-data-table tbody tr:hover,#view-archive .st-data-table tbody tr:hover{background:#F8FAFC}\n",
  ".st-scroll-hint{display:none}\n",
  "/* Responsive application shell: desktop sidebar, mobile off-canvas drawer. */\n",
  "html,body { min-width:0; }\n",
  "body { display:flex; overflow:hidden; }\n",
  ".st-sidebar {\n",
  "  position:relative;\n",
  "  z-index:20;\n",
  "  flex:0 0 256px;\n",
  "  width:256px;\n",
  "  min-width:0;\n",
  "  height:100vh;\n",
  "  height:100dvh;\n",
  "  overflow:hidden;\n",
  "}\n",
  ".st-sidebar-nav { min-height:0; overflow-y:auto; overscroll-behavior:contain; }\n",
  ".st-sidebar-nav button { text-align:left; }\n",
  ".st-sidebar-nav button .st-nav-label { flex:1; min-width:0; }\n",
  ".st-main { min-width:0; height:100vh; height:100dvh; }\n",
  ".st-main>header { flex:0 0 64px; }\n",
  ".st-main>.flex-1.overflow-y-auto {\n",
  "  min-width:0;\n",
  "  min-height:0;\n",
  "  overflow-x:hidden;\n",
  "  overflow-y:auto;\n",
  "  overscroll-behavior-y:contain;\n",
  "  -webkit-overflow-scrolling:touch;\n",
  "}\n",
  ".st-mobile-nav-toggle,.st-mobile-nav-close,.st-mobile-nav-backdrop { display:none; }\n",
  ".mobile-bottom-nav,.mobile-signout { display:none!important; }\n",
  ".st-dashboard-heading {\n",
  "  display:flex;\n",
  "  align-items:flex-start;\n",
  "  justify-content:space-between;\n",
  "  flex-wrap:nowrap!important;\n",
  "  gap:12px;\n",
  "}\n",
  ".st-dashboard-heading-text { flex:1 1 auto; min-width:0; }\n",
  ".st-dashboard-heading-text p { overflow-wrap:anywhere; }\n",
  ".st-dashboard-action { flex:0 0 auto; white-space:nowrap; align-self:flex-start; justify-content:center; }\n",
  ".st-scroll-hint { display:none; }\n",
  "\n",
  "@media(min-width:1024px) {\n",
  "  #view-dashboard .grid.grid-cols-2.xl\\:grid-cols-4 { grid-template-columns:repeat(4,minmax(0,1fr)); }\n",
  "}\n",
  "@media(min-width:768px) and (max-width:1023px) {\n",
  "  .st-sidebar { flex-basis:220px; width:220px; }\n",
  "  .st-sidebar-brand { padding-left:16px; padding-right:12px; }\n",
  "  .st-sidebar-nav { padding-left:12px; padding-right:12px; }\n",
  "  .st-sidebar-nav button { padding-left:12px; padding-right:10px; }\n",
  "  .st-sidebar-nav button i { margin-right:10px; }\n",
  "  .st-sidebar-profile { padding:12px; }\n",
  "}\n",
  "@media(max-width:767px) {\n",
  "  body { width:100%; }\n",
  "  body.st-mobile-nav-open { overflow:hidden; }\n",
  "\n",
  "  .st-sidebar {\n",
  "    position:fixed;\n",
  "    inset:0 auto 0 0;\n",
  "    z-index:50;\n",
  "    flex:none;\n",
  "    width:min(288px,86vw);\n",
  "    max-width:86vw;\n",
  "    height:100vh;\n",
  "    height:100dvh;\n",
  "    transform:translateX(-105%);\n",
  "    visibility:hidden;\n",
  "    transition:transform .24s ease,visibility .24s ease,box-shadow .24s ease;\n",
  "    box-shadow:none;\n",
  "  }\n",
  "  body.st-mobile-nav-open .st-sidebar {\n",
  "    transform:translateX(0);\n",
  "    visibility:visible;\n",
  "    box-shadow:12px 0 34px rgba(15,23,42,.24);\n",
  "  }\n",
  "  .st-mobile-nav-backdrop {\n",
  "    display:block;\n",
  "    position:fixed;\n",
  "    inset:0;\n",
  "    z-index:40;\n",
  "    width:100%;\n",
  "    height:100%;\n",
  "    padding:0;\n",
  "    border:0;\n",
  "    background:rgba(15,23,42,.48);\n",
  "    opacity:0;\n",
  "    visibility:hidden;\n",
  "    pointer-events:none;\n",
  "    transition:opacity .24s ease,visibility .24s ease;\n",
  "  }\n",
  "  body.st-mobile-nav-open .st-mobile-nav-backdrop {\n",
  "    opacity:1;\n",
  "    visibility:visible;\n",
  "    pointer-events:auto;\n",
  "  }\n",
  "\n",
  "  .st-mobile-nav-toggle {\n",
  "    display:inline-flex;\n",
  "    flex:0 0 40px;\n",
  "    width:40px;\n",
  "    height:40px;\n",
  "    align-items:center;\n",
  "    justify-content:center;\n",
  "    border:1px solid #E2E8F0;\n",
  "    border-radius:10px;\n",
  "    background:#fff;\n",
  "    color:#1E293B;\n",
  "  }\n",
  "  .st-mobile-nav-toggle:active { background:#F1F5F9; }\n",
  "  .st-mobile-nav-close {\n",
  "    display:inline-flex;\n",
  "    flex:0 0 36px;\n",
  "    width:36px;\n",
  "    height:36px;\n",
  "    align-items:center;\n",
  "    justify-content:center;\n",
  "    border:1px solid #475569;\n",
  "    border-radius:9px;\n",
  "    color:#E2E8F0;\n",
  "    background:rgba(255,255,255,.06);\n",
  "  }\n",
  "\n",
  "  .st-sidebar-brand {\n",
  "    height:64px;\n",
  "    min-height:64px;\n",
  "    padding:0 16px;\n",
  "    gap:12px;\n",
  "    justify-content:space-between;\n",
  "  }\n",
  "  .st-sidebar-brand span { font-size:18px; letter-spacing:-.3px; }\n",
  "  .st-sidebar-brand i { font-size:23px; margin-right:8px; }\n",
  "  .st-sidebar-nav { padding:16px 12px; }\n",
  "  .st-sidebar-nav button {\n",
  "    min-height:48px;\n",
  "    padding:12px 14px;\n",
  "    border-radius:9px;\n",
  "    font-size:14px;\n",
  "    line-height:1.35;\n",
  "    gap:0;\n",
  "    align-items:center;\n",
  "  }\n",
  "  .st-sidebar-nav button i { font-size:20px; margin-right:12px; flex:0 0 20px; }\n",
  "  .st-nav-label { overflow-wrap:normal; }\n",
  "  .st-sidebar-profile { padding:15px 12px; }\n",
  "  .st-sidebar-profile .ml-3 { margin-left:10px; min-width:0; }\n",
  "  .st-sidebar-profile #displayUserName {\n",
  "    font-size:13px;\n",
  "    max-width:150px;\n",
  "    overflow:hidden;\n",
  "    text-overflow:ellipsis;\n",
  "    white-space:nowrap;\n",
  "  }\n",
  "  .st-sidebar-profile #displayUserRole { font-size:12px; }\n",
  "  .st-sidebar-profile #profilInisial {\n",
  "    width:32px;\n",
  "    height:32px;\n",
  "    flex:0 0 32px;\n",
  "    font-size:13px;\n",
  "  }\n",
  "  .st-sidebar-profile button { margin-left:8px; flex:0 0 24px; }\n",
  "\n",
  "  .st-main { width:100%; min-width:0; height:100vh; height:100dvh; }\n",
  "  .st-main>header {\n",
  "    flex:0 0 60px;\n",
  "    min-height:60px;\n",
  "    padding:8px 12px;\n",
  "    gap:10px;\n",
  "  }\n",
  "  .st-header-search { flex:1 1 auto; width:auto; min-width:0; max-width:none; }\n",
  "  .st-main>.flex-1.overflow-y-auto { padding:16px 14px 28px; }\n",
  "  .st-dashboard-heading { gap:8px; }\n",
  "  .st-dashboard-heading h1 { font-size:19px; line-height:1.25; }\n",
  "  .st-dashboard-heading p { font-size:12px; line-height:1.45; }\n",
  "  .st-dashboard-action { padding:9px 11px; font-size:12px; line-height:1.25; }\n",
  "  .st-dashboard-action i { margin-right:5px; }\n",
  "\n",
  "  #view-dashboard { max-width:100%; min-width:0; }\n",
  "  #view-dashboard .grid.grid-cols-2 { gap:9px; }\n",
  "  #view-dashboard .grid.grid-cols-2>div { min-width:0; padding:13px 11px; }\n",
  "  #view-dashboard .grid.grid-cols-2>div p:first-child {\n",
  "    font-size:12px;\n",
  "    line-height:1.4;\n",
  "    overflow-wrap:anywhere;\n",
  "  }\n",
  "  #view-dashboard .grid.grid-cols-2>div p.text-3xl { font-size:25px; }\n",
  "  #view-dashboard .bg-white.rounded-xl.shadow-sm,\n",
  "  #view-archive .bg-white.rounded-xl { padding:13px; }\n",
  "  #view-dashboard .st-data-table table { min-width:700px; }\n",
  "  #view-archive .st-data-table table { min-width:550px; }\n",
  "  .st-data-table { overflow-x:auto; -webkit-overflow-scrolling:touch; max-width:100%; }\n",
  "  .st-scroll-hint { display:block; font-size:11px; color:#64748b; margin:4px 0 8px; }\n",
  "  #view-dashboard select,#view-reports select,#view-reports input { max-width:100%; min-width:0; }\n",
  "  #view-form-laporan>.bg-white,#detailMainCard,#detailLeaderColumn>div { padding:13px; }\n",
  "  #detailTitle { overflow-wrap:anywhere; font-size:18px; }\n",
  "  #detailEvidence .flex { flex-wrap:wrap; }\n",
  "  #view-dashboard button,#view-form-laporan button,#view-reports button { min-height:36px; }\n",
  "  #inputFile,#extraEvidenceFile { max-width:100%; min-width:0; }\n",
  "  input,textarea,select { font-size:16px!important; }\n",
  "  .swal2-popup { max-width:calc(100vw - 20px)!important; }\n",
  "}\n",
  "@media(max-width:390px) {\n",
  "  .st-dashboard-heading { flex-wrap:wrap!important; }\n",
  "  .st-dashboard-heading-text { flex-basis:100%; }\n",
  "  .st-dashboard-action { align-self:flex-start; }\n",
  "  .st-main>.flex-1.overflow-y-auto { padding-left:12px; padding-right:12px; }\n",
  "}\n",
  "@media(prefers-reduced-motion:reduce) {\n",
  "  .st-sidebar,.st-mobile-nav-backdrop { transition:none!important; }\n",
  "}\n",
  "@media print {\n",
  "  .st-sidebar,.st-mobile-nav-backdrop,.st-mobile-nav-toggle,.st-scroll-hint { display:none!important; }\n",
  "}\n",
  "/* Login remains original neutral card on slate background, with a tiny rose marker. */\n",
  "body:has(#loginForm){background:#F8FAFC!important}\n",
  "body:has(#loginForm)>div{border:1px solid #E2E8F0;box-shadow:0 12px 32px rgba(30,41,59,.055)}\n",
  "body:has(#loginForm) .text-blue-400{color:#60A5FA!important}\n",
  "body:has(#loginForm) #btnLogin{background:var(--st-navy)!important}\n",
  "body:has(#loginForm) #btnLogin:hover{background:#334155!important}\n",
  "body:has(#loginForm) input:focus{border-color:var(--st-rose);box-shadow:0 0 0 2px rgba(182,87,120,.14)}\n",
  "@media print{.st-scroll-hint{display:none!important}}\n",
  "\n",
  "/* Forced temporary password: navigation hidden until renewed. RLS protects underlying data. */\n",
  "body.st-password-required .st-sidebar-nav button:not([data-nav-view=\"account\"]){display:none!important}\n",
  "body.st-password-required #view-account{display:block!important}\n",
  "body.st-password-required #view-account .bg-white{border-color:#F59E0B}\n",
  "\n",
  "/* V2.1 — use original neutral cards and navy/blue CTAs; leave dashboard untouched. */\n",
  ".st-field{display:block;width:100%;padding:10px 12px;border:1px solid #CBD5E1;border-radius:9px;background:white;color:#1E293B;min-width:0}\n",
  ".st-field-label{display:block;font-size:12px;font-weight:600;color:#475569;margin-bottom:6px}\n",
  ".st-primary-btn{border-radius:9px;padding:10px 16px;background:#2563EB;color:white;font-size:13px;font-weight:600}\n",
  ".st-primary-btn:disabled{opacity:.55;cursor:wait}\n",
  ".st-secondary-btn{border-radius:9px;padding:9px 12px;border:1px solid #CBD5E1;background:white;color:#334155;font-size:13px}\n",
  ".st-entry-table{min-width:740px;border-collapse:collapse;text-align:left}\n",
  ".st-entry-table th{padding:11px 10px;white-space:nowrap;font-size:11px;color:#64748B;border-bottom:1px solid #E2E8F0;font-weight:600}\n",
  ".st-entry-table td{padding:10px;vertical-align:top;border-bottom:1px solid #F1F5F9}\n",
  ".st-entry-table tbody tr:hover{background:#F8FAFC}\n",
  ".st-kpi{background:white;border:1px solid #E2E8F0;border-radius:12px;padding:14px}\n",
  ".st-kpi p{font-size:11px;color:#64748B}\n",
  ".st-kpi strong{display:block;font-size:25px;line-height:1.3;margin-top:5px;color:#0F172A}\n",
  ".st-detail-box{background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;padding:15px;overflow-wrap:anywhere}\n",
  ".st-inline-action{color:#1D4ED8;text-decoration:underline;font-size:12px;font-weight:600}\n",
  "@media(max-width:767px){.st-entry-table{min-width:650px}.st-kpi{padding:10px}.st-kpi strong{font-size:22px}}\n",
  "\n",
  "\n",
  "/* StockTrace V2.1 mobile usability correction — November 2026.\n",
  "   Hamburger uses one click handler only; content is spaced for touch use. */\n",
  ".st-mobile-nav-toggle {\n",
  "  position:relative;\n",
  "  z-index:12;\n",
  "  touch-action:manipulation;\n",
  "  -webkit-tap-highlight-color:transparent;\n",
  "  cursor:pointer;\n",
  "}\n",
  "@media(max-width:767px) {\n",
  "  .st-main>header {\n",
  "    position:relative;\n",
  "    z-index:15;\n",
  "    min-height:64px;\n",
  "    flex-basis:64px;\n",
  "    padding:9px 14px;\n",
  "    gap:12px;\n",
  "  }\n",
  "  .st-mobile-nav-toggle {\n",
  "    flex:0 0 44px;\n",
  "    width:44px;\n",
  "    height:44px;\n",
  "    border-radius:12px;\n",
  "  }\n",
  "  .st-header-search {\n",
  "    min-height:44px;\n",
  "    border-radius:12px;\n",
  "  }\n",
  "  .st-main>.flex-1.overflow-y-auto {\n",
  "    padding:20px 16px calc(40px + env(safe-area-inset-bottom, 0px));\n",
  "  }\n",
  "\n",
  "  #view-dashboard {\n",
  "    gap:20px;\n",
  "  }\n",
  "  #view-dashboard .grid.grid-cols-2 {\n",
  "    gap:12px;\n",
  "  }\n",
  "  #view-dashboard .grid.grid-cols-2>div {\n",
  "    padding:15px 13px;\n",
  "    border-radius:15px;\n",
  "  }\n",
  "  #view-dashboard .bg-white.rounded-xl.shadow-sm {\n",
  "    padding:16px;\n",
  "    border-radius:16px;\n",
  "  }\n",
  "\n",
  "  #view-form-laporan {\n",
  "    max-width:760px;\n",
  "    margin-left:auto;\n",
  "    margin-right:auto;\n",
  "    gap:18px !important;\n",
  "  }\n",
  "  #view-form-laporan>h1 {\n",
  "    font-size:22px;\n",
  "    line-height:1.3;\n",
  "    margin:0;\n",
  "    padding:3px 2px 0;\n",
  "    overflow-wrap:anywhere;\n",
  "  }\n",
  "  #view-form-laporan>.bg-white {\n",
  "    padding:19px !important;\n",
  "    border-radius:16px;\n",
  "  }\n",
  "  #formLaporanLengkap {\n",
  "    display:flex;\n",
  "    flex-direction:column;\n",
  "    gap:25px !important;\n",
  "  }\n",
  "  #formLaporanLengkap>.st-form-section {\n",
  "    display:flex;\n",
  "    flex-direction:column;\n",
  "    gap:15px;\n",
  "  }\n",
  "  #formLaporanLengkap>.st-form-section>:not([hidden])~:not([hidden]) {\n",
  "    margin-top:0;\n",
  "  }\n",
  "  #formLaporanLengkap .st-form-field {\n",
  "    display:flex;\n",
  "    flex-direction:column;\n",
  "    gap:7px;\n",
  "    min-width:0;\n",
  "  }\n",
  "  #formLaporanLengkap .st-form-label {\n",
  "    display:block;\n",
  "    color:#475569;\n",
  "    font-size:13px;\n",
  "    font-weight:600;\n",
  "    line-height:1.35;\n",
  "  }\n",
  "  #formLaporanLengkap h3 {\n",
  "    font-size:16px;\n",
  "    line-height:1.35;\n",
  "    padding-bottom:11px;\n",
  "    margin-bottom:2px;\n",
  "  }\n",
  "  #formLaporanLengkap input[type=\"text\"],\n",
  "  #formLaporanLengkap input[type=\"number\"],\n",
  "  #formLaporanLengkap select,\n",
  "  #formLaporanLengkap textarea {\n",
  "    width:100%;\n",
  "    min-width:0;\n",
  "    min-height:49px;\n",
  "    padding:12px 13px;\n",
  "    border:1px solid #CBD5E1;\n",
  "    border-radius:11px;\n",
  "    background:#fff;\n",
  "    color:#1E293B;\n",
  "    font-size:16px !important;\n",
  "    line-height:1.4;\n",
  "  }\n",
  "  #formLaporanLengkap .st-stock-fields {\n",
  "    display:flex;\n",
  "    gap:12px;\n",
  "  }\n",
  "  #formLaporanLengkap .st-stock-field {\n",
  "    display:flex;\n",
  "    flex:1 1 0;\n",
  "    flex-direction:column;\n",
  "    gap:7px;\n",
  "    min-width:0;\n",
  "  }\n",
  "  #formLaporanLengkap .st-stock-field>label {\n",
  "    font-size:12px;\n",
  "    font-weight:600;\n",
  "    line-height:1.35;\n",
  "  }\n",
  "  #formLaporanLengkap #inputSistem,\n",
  "  #formLaporanLengkap #inputFisik {\n",
  "    text-align:center;\n",
  "    padding-left:8px;\n",
  "    padding-right:8px;\n",
  "  }\n",
  "  #formLaporanLengkap #inputKronologi {\n",
  "    min-height:126px;\n",
  "    resize:vertical;\n",
  "  }\n",
  "  #formLaporanLengkap #inputFile {\n",
  "    display:block;\n",
  "    width:100%;\n",
  "    min-width:0;\n",
  "    min-height:52px;\n",
  "    padding:10px;\n",
  "    border:1px dashed #CBD5E1;\n",
  "    border-radius:11px;\n",
  "    background:#F8FAFC;\n",
  "    font-size:14px !important;\n",
  "  }\n",
  "  #formLaporanLengkap .st-file-help {\n",
  "    color:#64748B;\n",
  "    font-size:12px;\n",
  "    line-height:1.55;\n",
  "    margin-top:2px;\n",
  "  }\n",
  "  #formLaporanLengkap>.st-form-actions {\n",
  "    display:flex;\n",
  "    flex-direction:column-reverse;\n",
  "    gap:10px;\n",
  "    padding-top:4px;\n",
  "  }\n",
  "  #formLaporanLengkap>.st-form-actions button {\n",
  "    width:100%;\n",
  "    min-height:48px;\n",
  "    margin:0 !important;\n",
  "    border-radius:11px;\n",
  "    font-size:14px;\n",
  "    font-weight:600;\n",
  "  }\n",
  "}\n",
  "@media(max-width:390px) {\n",
  "  .st-main>.flex-1.overflow-y-auto {\n",
  "    padding-left:14px;\n",
  "    padding-right:14px;\n",
  "  }\n",
  "  #view-form-laporan>.bg-white {\n",
  "    padding:16px !important;\n",
  "  }\n",
  "}\n",
  "\n",
  "\n",
  "/* StockTrace final safety actions + consistent responsive behavior. */\n",
  ".st-archive-action,.st-restore-action{\n",
  "  display:inline-flex;align-items:center;justify-content:center;gap:6px;\n",
  "  min-height:36px;padding:8px 11px;border:1px solid #CBD5E1;border-radius:9px;\n",
  "  background:#fff;color:#334155;font-size:12px;font-weight:650;line-height:1.25;\n",
  "  white-space:normal;touch-action:manipulation;\n",
  "}\n",
  ".st-archive-action{border-color:#F1C7A8;color:#9A3412;background:#FFF7ED}\n",
  ".st-archive-action:hover{background:#FFEDD5}\n",
  ".st-restore-action{border-color:#BFDBFE;color:#1D4ED8;background:#EFF6FF}\n",
  ".st-restore-action:hover{background:#DBEAFE}\n",
  ".st-archive-action:disabled,.st-restore-action:disabled{opacity:.55;cursor:wait}\n",
  "#view-archive .st-data-table table{min-width:760px}\n",
  "#view-archive .st-data-table td{vertical-align:top;overflow-wrap:anywhere}\n",
  "#view-intake,#view-cashier,#view-reports,#view-archive,#view-detail-kasus{min-width:0;max-width:100%}\n",
  "#view-intake .st-detail-box,#view-cashier .st-detail-box{min-width:0}\n",
  "#view-intake .st-detail-box .flex,#view-cashier .st-detail-box .flex{min-width:0}\n",
  "@media(max-width:767px){\n",
  "  #view-archive .bg-white{padding:13px}\n",
  "  #view-archive h1,#view-intake h1,#view-cashier h1,#view-reports h1{font-size:20px;line-height:1.3}\n",
  "  #view-archive .st-data-table table{min-width:720px}\n",
  "  #view-intake .st-entry-table,#view-cashier .st-entry-table{min-width:650px}\n",
  "  #view-intake .st-primary-btn,#view-intake .st-secondary-btn,\n",
  "  #view-cashier .st-primary-btn,#view-cashier .st-secondary-btn{min-height:44px}\n",
  "  #detailEvidence .st-archive-action,#intakeDetail .st-archive-action,\n",
  "  #cashierDetail .st-archive-action{min-height:40px}\n",
  "}\n",
  "@media(max-width:390px){\n",
  "  .st-archive-action,.st-restore-action{padding:8px 9px;font-size:11px}\n",
  "  #view-archive .st-data-table table{min-width:680px}\n",
  "}\n",
  "\n",
  "\n",
  "/* Mobile detail actions: clear, reliable touch targets in horizontally-scrolled tables. */\n",
  ".st-open-detail-action{\n",
  "  display:inline-flex!important;\n",
  "  align-items:center;\n",
  "  justify-content:center;\n",
  "  min-width:64px;\n",
  "  min-height:40px;\n",
  "  padding:8px 12px;\n",
  "  border:1px solid #BFDBFE;\n",
  "  border-radius:8px;\n",
  "  background:#EFF6FF;\n",
  "  color:#1D4ED8;\n",
  "  text-decoration:none;\n",
  "  font-size:12px;\n",
  "  font-weight:700;\n",
  "  line-height:1.2;\n",
  "  cursor:pointer;\n",
  "  touch-action:manipulation;\n",
  "  -webkit-tap-highlight-color:transparent;\n",
  "  position:relative;\n",
  "  z-index:1;\n",
  "}\n",
  ".st-open-detail-action:active{background:#DBEAFE}\n",
  "@media(max-width:767px){\n",
  "  #view-intake .st-open-detail-action,\n",
  "  #view-cashier .st-open-detail-action{\n",
  "    min-width:68px;\n",
  "    min-height:44px;\n",
  "    padding:10px 13px;\n",
  "  }\n",
  "}\n",
  "\n",
  "\n",
  "/* StockTrace V2.2.2 — persistent mobile toolbar, compact layout, plain detail links. */\n",
  "@media(max-width:767px) {\n",
  "  html,body {\n",
  "    width:100%;\n",
  "    height:100%;\n",
  "    min-height:0;\n",
  "    overflow:hidden!important;\n",
  "  }\n",
  "  body {\n",
  "    height:100vh;\n",
  "    height:100dvh;\n",
  "    max-height:100dvh;\n",
  "  }\n",
  "  .st-main {\n",
  "    display:flex!important;\n",
  "    flex:1 1 0%;\n",
  "    width:100%;\n",
  "    height:100vh;\n",
  "    height:100dvh;\n",
  "    min-height:0!important;\n",
  "    max-height:100dvh;\n",
  "    overflow:hidden!important;\n",
  "  }\n",
  "  #appToolbar,\n",
  "  .st-main>header {\n",
  "    display:flex!important;\n",
  "    position:relative;\n",
  "    inset:auto;\n",
  "    z-index:60!important;\n",
  "    flex:0 0 56px!important;\n",
  "    width:100%;\n",
  "    height:56px;\n",
  "    min-height:56px!important;\n",
  "    max-height:56px;\n",
  "    box-sizing:border-box;\n",
  "    padding:7px 10px!important;\n",
  "    gap:8px;\n",
  "    visibility:visible!important;\n",
  "    opacity:1!important;\n",
  "    transform:none!important;\n",
  "    background:#fff;\n",
  "    border-bottom:1px solid #E2E8F0;\n",
  "    box-shadow:0 2px 7px rgba(15,23,42,.06);\n",
  "  }\n",
  "  .st-main>.flex-1.overflow-y-auto {\n",
  "    display:block;\n",
  "    flex:1 1 auto!important;\n",
  "    width:100%;\n",
  "    height:0;\n",
  "    min-height:0!important;\n",
  "    max-height:calc(100dvh - 56px);\n",
  "    box-sizing:border-box;\n",
  "    overflow-x:hidden!important;\n",
  "    overflow-y:auto!important;\n",
  "    overscroll-behavior-y:contain;\n",
  "    -webkit-overflow-scrolling:touch;\n",
  "    scroll-padding-top:10px;\n",
  "    padding:11px 11px calc(20px + env(safe-area-inset-bottom, 0px))!important;\n",
  "  }\n",
  "  .st-mobile-nav-toggle {\n",
  "    flex:0 0 38px!important;\n",
  "    width:38px;\n",
  "    height:38px;\n",
  "    min-height:38px;\n",
  "    border-radius:9px;\n",
  "  }\n",
  "  .st-header-search {\n",
  "    flex:1 1 auto;\n",
  "    min-width:0;\n",
  "    min-height:38px;\n",
  "    height:38px;\n",
  "    padding:6px 9px;\n",
  "    border-radius:9px;\n",
  "  }\n",
  "  .st-header-search input { font-size:14px!important; }\n",
  "\n",
  "  /* Scale rem-based spacing and type down slightly on phones only. */\n",
  "  html { font-size:14px; }\n",
  "  .st-main h1 { font-size:18px!important; line-height:1.28!important; }\n",
  "  .st-main h2 { font-size:15px!important; line-height:1.32!important; }\n",
  "  .st-main h3 { font-size:14px!important; line-height:1.35!important; }\n",
  "  .st-main p,\n",
  "  .st-main label,\n",
  "  .st-main th,\n",
  "  .st-main td { line-height:1.4; }\n",
  "  .st-main .bg-white.border.rounded-xl,\n",
  "  .st-main .bg-white.rounded-xl,\n",
  "  #detailMainCard,\n",
  "  #detailLeaderColumn>div {\n",
  "    padding:11px!important;\n",
  "    border-radius:11px;\n",
  "  }\n",
  "  .st-main .st-detail-box {\n",
  "    padding:11px;\n",
  "    border-radius:10px;\n",
  "    gap:9px;\n",
  "  }\n",
  "  .st-main .st-field {\n",
  "    min-height:40px;\n",
  "    padding:8px 10px;\n",
  "    border-radius:8px;\n",
  "    font-size:14px!important;\n",
  "  }\n",
  "  .st-main textarea.st-field { min-height:76px; }\n",
  "  .st-main .st-primary-btn,\n",
  "  .st-main .st-secondary-btn,\n",
  "  .st-main .st-archive-action,\n",
  "  .st-main .st-restore-action {\n",
  "    min-height:36px;\n",
  "    padding:7px 10px;\n",
  "    border-radius:8px;\n",
  "    font-size:12px;\n",
  "  }\n",
  "  .st-main .st-kpi { padding:10px; border-radius:10px; }\n",
  "  .st-main .st-kpi strong { font-size:20px; }\n",
  "  .st-main .st-kpi p { font-size:11px; }\n",
  "  .st-main .space-y-5>:not([hidden])~:not([hidden]) { margin-top:12px; }\n",
  "  .st-main .space-y-4>:not([hidden])~:not([hidden]) { margin-top:10px; }\n",
  "  .st-main .space-y-3>:not([hidden])~:not([hidden]) { margin-top:8px; }\n",
  "\n",
  "  /* Plain blue-underlined text actions, matching the reference screenshot. */\n",
  "  .st-open-detail-action {\n",
  "    display:inline-flex!important;\n",
  "    align-items:center;\n",
  "    justify-content:flex-start;\n",
  "    min-width:0!important;\n",
  "    min-height:38px!important;\n",
  "    padding:6px 0!important;\n",
  "    border:0!important;\n",
  "    border-radius:0!important;\n",
  "    background:transparent!important;\n",
  "    box-shadow:none!important;\n",
  "    color:#1D4ED8!important;\n",
  "    text-decoration:underline!important;\n",
  "    text-decoration-thickness:1px;\n",
  "    text-underline-offset:2px;\n",
  "    font-size:12px!important;\n",
  "    font-weight:600!important;\n",
  "    line-height:1.3;\n",
  "    white-space:nowrap;\n",
  "  }\n",
  "  .st-open-detail-action:hover,\n",
  "  .st-open-detail-action:active {\n",
  "    background:transparent!important;\n",
  "    color:#1D4ED8!important;\n",
  "    text-decoration:underline!important;\n",
  "  }\n",
  "  .st-open-detail-action:focus-visible {\n",
  "    outline:2px solid #60A5FA!important;\n",
  "    outline-offset:3px;\n",
  "  }\n",
  "  #intakeDetail,#cashierDetail { scroll-margin-top:10px; }\n",
  "}\n",
  "\n",
  "\n",
  "/* V2.2.3 — keep the restore action on one line in narrow archive table columns. */\n",
  ".st-restore-action{\n",
  "  white-space:nowrap!important;\n",
  "  word-break:keep-all;\n",
  "  overflow-wrap:normal;\n",
  "  flex:0 0 auto;\n",
  "  width:max-content;\n",
  "  min-width:max-content;\n",
  "}\n",
  "@media(max-width:767px){\n",
  "  #view-archive #archiveBody td:last-child{min-width:88px}\n",
  "  #view-archive #archiveBody td:last-child>div{align-items:flex-start}\n",
  "  #view-archive #archiveBody .st-restore-action{\n",
  "    min-height:34px;\n",
  "    padding:6px 8px;\n",
  "    font-size:11px!important;\n",
  "    line-height:1.2;\n",
  "  }\n",
  "}\n",
  "\n",
  "\n",
  "/* StockTrace V2.3.1 — plain text actions on every viewport.\n",
  "   Keep the controls as buttons for their existing click handlers, but render them as links. */\n",
  "button.st-open-detail-action,\n",
  "#view-intake button[data-open-intake],\n",
  "#view-cashier button[data-open-cashier] {\n",
  "  appearance:none!important;\n",
  "  -webkit-appearance:none!important;\n",
  "  display:inline-flex!important;\n",
  "  align-items:center!important;\n",
  "  justify-content:flex-start!important;\n",
  "  min-width:0!important;\n",
  "  min-height:38px!important;\n",
  "  padding:6px 0!important;\n",
  "  margin:0!important;\n",
  "  border:0!important;\n",
  "  border-radius:0!important;\n",
  "  background:transparent!important;\n",
  "  box-shadow:none!important;\n",
  "  color:#1D4ED8!important;\n",
  "  text-decoration:underline!important;\n",
  "  text-decoration-thickness:1px;\n",
  "  text-underline-offset:2px;\n",
  "  font-size:12px!important;\n",
  "  font-weight:600!important;\n",
  "  line-height:1.3!important;\n",
  "  white-space:nowrap!important;\n",
  "  cursor:pointer;\n",
  "  touch-action:manipulation;\n",
  "  -webkit-tap-highlight-color:transparent;\n",
  "}\n",
  "button.st-open-detail-action:hover,\n",
  "button.st-open-detail-action:active,\n",
  "#view-intake button[data-open-intake]:hover,\n",
  "#view-intake button[data-open-intake]:active,\n",
  "#view-cashier button[data-open-cashier]:hover,\n",
  "#view-cashier button[data-open-cashier]:active {\n",
  "  background:transparent!important;\n",
  "  box-shadow:none!important;\n",
  "  color:#1D4ED8!important;\n",
  "  text-decoration:underline!important;\n",
  "}\n",
  "button.st-open-detail-action:focus-visible,\n",
  "#view-intake button[data-open-intake]:focus-visible,\n",
  "#view-cashier button[data-open-cashier]:focus-visible {\n",
  "  outline:2px solid #60A5FA!important;\n",
  "  outline-offset:3px;\n",
  "}\n",
  "\n",
  "\n",
  "/* StockTrace V2.4.4 — independent action-button styling.\n",
  "   Keeps essential save/upload/submit controls visible even when Tailwind's CDN\n",
  "   or its custom color configuration is delayed/unavailable. */\n",
  "\n",
  "#formLaporanLengkap > .st-form-actions {\n",
  "  display: flex;\n",
  "  align-items: center;\n",
  "  justify-content: flex-end;\n",
  "  flex-wrap: wrap;\n",
  "  width: 100%;\n",
  "  min-width: 0;\n",
  "  height: auto !important;\n",
  "  min-height: 0;\n",
  "  gap: 10px;\n",
  "  margin: 0;\n",
  "  padding-top: 12px;\n",
  "}\n",
  "\n",
  "#formLaporanLengkap #btnSubmitLaporan {\n",
  "  -webkit-appearance: none;\n",
  "  appearance: none;\n",
  "  display: inline-flex !important;\n",
  "  align-items: center;\n",
  "  justify-content: center;\n",
  "  min-width: 160px;\n",
  "  min-height: 48px;\n",
  "  padding: 12px 20px;\n",
  "  border: 1px solid #1e293b;\n",
  "  border-radius: 10px;\n",
  "  background: #1e293b !important;\n",
  "  background-color: #1e293b !important;\n",
  "  color: #ffffff !important;\n",
  "  -webkit-text-fill-color: #ffffff !important;\n",
  "  font-size: 14px;\n",
  "  font-weight: 650;\n",
  "  line-height: 1.25;\n",
  "  text-align: center;\n",
  "  white-space: normal;\n",
  "  cursor: pointer;\n",
  "  touch-action: manipulation;\n",
  "  opacity: 1;\n",
  "  visibility: visible !important;\n",
  "}\n",
  "\n",
  "#formLaporanLengkap #btnSubmitLaporan:hover:not(:disabled) {\n",
  "  background: #334155 !important;\n",
  "  background-color: #334155 !important;\n",
  "  border-color: #334155;\n",
  "}\n",
  "#formLaporanLengkap #btnSubmitLaporan:disabled {\n",
  "  opacity: .65;\n",
  "  cursor: wait;\n",
  "}\n",
  "#formLaporanLengkap #btnSubmitLaporan:focus-visible {\n",
  "  outline: 3px solid #60a5fa;\n",
  "  outline-offset: 3px;\n",
  "}\n",
  "\n",
  "#formLaporanLengkap > .st-form-actions > button[type=\"button\"] {\n",
  "  display: inline-flex;\n",
  "  align-items: center;\n",
  "  justify-content: center;\n",
  "  min-height: 48px;\n",
  "  padding: 12px 20px;\n",
  "  background: #ffffff;\n",
  "  color: #334155;\n",
  "  border: 1px solid #cbd5e1;\n",
  "  border-radius: 10px;\n",
  "  font-size: 14px;\n",
  "  font-weight: 600;\n",
  "  cursor: pointer;\n",
  "}\n",
  "\n",
  "/* Other essential actions that also used Tailwind utility colors. */\n",
  "#btnExtraEvidence,\n",
  "#savePasswordButton {\n",
  "  background: #1e293b !important;\n",
  "  background-color: #1e293b !important;\n",
  "  color: #ffffff !important;\n",
  "  -webkit-text-fill-color: #ffffff !important;\n",
  "  border: 1px solid #1e293b;\n",
  "  border-radius: 10px;\n",
  "  min-height: 44px;\n",
  "  padding: 10px 16px;\n",
  "  font-size: 14px;\n",
  "  font-weight: 600;\n",
  "  cursor: pointer;\n",
  "}\n",
  "#btnExtraEvidence:hover:not(:disabled),\n",
  "#savePasswordButton:hover:not(:disabled) {\n",
  "  background: #334155 !important;\n",
  "  background-color: #334155 !important;\n",
  "}\n",
  "#btnExtraEvidence:disabled,\n",
  "#savePasswordButton:disabled { opacity: .65; cursor: wait; }\n",
  "\n",
  "/* Existing intake/cashier actions already use a local .st-primary-btn rule.\n",
  "   Keep those controls independent of utility colors as well. */\n",
  "#btnSaveIntake,\n",
  "#btnCaseCorrection {\n",
  "  display: inline-flex;\n",
  "  align-items: center;\n",
  "  justify-content: center;\n",
  "  min-height: 44px;\n",
  "  background-color: #2563eb !important;\n",
  "  color: #fff !important;\n",
  "  -webkit-text-fill-color: #fff !important;\n",
  "}\n",
  "#btnSaveIntake:disabled,\n",
  "#btnCaseCorrection:disabled { opacity: .65; }\n",
  "\n",
  "@media (max-width: 767px) {\n",
  "  #formLaporanLengkap > .st-form-actions {\n",
  "    display: flex !important;\n",
  "    flex-direction: column-reverse;\n",
  "    align-items: stretch;\n",
  "    gap: 10px;\n",
  "    padding: 8px 0 0;\n",
  "  }\n",
  "  #formLaporanLengkap > .st-form-actions > button {\n",
  "    display: inline-flex !important;\n",
  "    width: 100%;\n",
  "    min-height: 50px;\n",
  "    margin: 0 !important;\n",
  "  }\n",
  "}\n",
  "\n",
  "\n",
  "/* StockTrace V2.4.5: focused visual fix for the final three screenshots.\n",
  "   No database or JavaScript behavior is changed. */\n",
  "\n",
  "/* 1) Rekap & Ekspor: dark CSV action with visible white text, even when Tailwind theme fails. */\n",
  "#view-reports button[onclick=\"exportCasesCSV()\"] {\n",
  "  -webkit-appearance: none;\n",
  "  appearance: none;\n",
  "  display: inline-flex;\n",
  "  align-items: center;\n",
  "  justify-content: center;\n",
  "  min-height: 44px;\n",
  "  padding: 10px 16px;\n",
  "  border: 1px solid #1e293b !important;\n",
  "  border-radius: 9px;\n",
  "  background: #1e293b !important;\n",
  "  background-color: #1e293b !important;\n",
  "  color: #ffffff !important;\n",
  "  -webkit-text-fill-color: #ffffff !important;\n",
  "  font-size: 14px;\n",
  "  font-weight: 600;\n",
  "  cursor: pointer;\n",
  "}\n",
  "#view-reports button[onclick=\"exportCasesCSV()\"]:hover:not(:disabled) {\n",
  "  background: #334155 !important;\n",
  "  background-color: #334155 !important;\n",
  "  border-color: #334155 !important;\n",
  "}\n",
  "#view-reports button[onclick=\"exportCasesCSV()\"]:focus-visible {\n",
  "  outline: 3px solid #60a5fa;\n",
  "  outline-offset: 3px;\n",
  "}\n",
  "#view-reports button[onclick=\"exportCasesCSV()\"]:disabled { opacity: .65; cursor: wait; }\n",
  "\n",
  "/* 2) Penerimaan Barang: center numeric inputs and derived results only. */\n",
  "#intakeItemsBody input[data-field=\"qty_document\"],\n",
  "#intakeItemsBody input[data-field=\"qty_received\"],\n",
  "#intakeItemsBody input[data-field=\"qty_rejected\"],\n",
  "#intakeItemsBody strong[data-field=\"qty_accepted\"],\n",
  "#intakeItemsBody strong[data-field=\"accepted_difference\"],\n",
  "#intakeItemsBody strong[data-field=\"difference\"] {\n",
  "  text-align: center !important;\n",
  "}\n",
  "#intakeItemsBody td:nth-child(6),\n",
  "#intakeItemsBody td:nth-child(7),\n",
  "#intakeItemsBody td:nth-child(9) {\n",
  "  text-align: center !important;\n",
  "  vertical-align: middle;\n",
  "}\n",
  "\n",
  "/* 3) Akun Saya: center only the help sentence below the password form. */\n",
  "#view-account > .bg-white > p:last-child {\n",
  "  width: 100%;\n",
  "  text-align: center !important;\n",
  "}\n",
  "\n",
  "/* Mobile: enlarge and widen the SKU/product fields within the horizontally scrolling table. */\n",
  "@media (max-width: 767px) {\n",
  "  #intakeItemsBody input[data-field=\"sku\"],\n",
  "  #intakeItemsBody input[data-field=\"product_name\"] {\n",
  "    box-sizing: border-box;\n",
  "    width: 170px !important;\n",
  "    min-width: 170px !important;\n",
  "    min-height: 46px;\n",
  "    padding: 11px 12px !important;\n",
  "    font-size: 16px !important;\n",
  "    line-height: 1.35;\n",
  "    color: #1e293b;\n",
  "  }\n",
  "  #intakeItemsBody input[data-field=\"sku\"]::placeholder,\n",
  "  #intakeItemsBody input[data-field=\"product_name\"]::placeholder {\n",
  "    font-size: 15px;\n",
  "    color: #64748b;\n",
  "    opacity: 1;\n",
  "  }\n",
  "  #intakeItemsBody input[data-field=\"qty_document\"],\n",
  "  #intakeItemsBody input[data-field=\"qty_received\"],\n",
  "  #intakeItemsBody input[data-field=\"qty_rejected\"] {\n",
  "    font-size: 16px !important;\n",
  "  }\n",
  "}\n",
  "\n",
  "\n",
  ".st-retail-panel{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:20px;display:flex;flex-direction:column;gap:12px;min-width:0}\n",
  ".st-retail-actions{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap}.st-retail-actions button{min-height:44px}.st-retail-panel label,.st-retail-dialog label{display:block;font-size:13px;font-weight:600;color:#334155;margin-bottom:4px}.st-retail-panel .st-primary-btn,.st-retail-dialog .st-primary-btn{background:#1e293b!important;color:#fff!important;min-height:44px}.st-retail-panel .st-secondary-btn,.st-retail-dialog .st-secondary-btn{background:#fff!important;color:#334155!important;min-height:44px;border:1px solid #cbd5e1}.st-retail-panel button:disabled,.st-retail-dialog button:disabled{opacity:.6;cursor:wait}.st-retail-dialog{width:min(94vw,520px);max-height:88vh;overflow:auto;border:1px solid #cbd5e1;border-radius:14px;padding:20px;background:white;color:#1e293b;box-shadow:0 20px 70px #0f172a44}.st-retail-dialog::backdrop{background:#0f172a99}.st-retail-dialog video{width:100%;max-height:40vh;object-fit:contain;background:#0f172a;border-radius:8px}.st-retail-dialog input,.st-retail-dialog select,.st-retail-dialog textarea{font-size:16px!important}.st-retail-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}.st-retail-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.st-retail-kpis>div{border:1px solid #e2e8f0;border-radius:9px;padding:12px}.st-retail-kpis strong{display:block;font-size:18px;overflow-wrap:anywhere}.st-retail-panel td input{min-width:100px;text-align:center}.st-retail-panel td button{white-space:nowrap;color:#1d4ed8;text-decoration:underline;min-height:36px}.st-retail-panel [role=status],.st-retail-dialog [role=status]{font-size:13px;color:#475569}.st-retail-panel [hidden],.st-retail-dialog [hidden]{display:none!important}@media(max-width:767px){.st-retail-panel{padding:14px}.st-retail-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.st-retail-actions>div{flex:1 1 130px}.st-retail-actions>button{flex:1 1 auto}.st-retail-panel input,.st-retail-panel select{font-size:16px!important}}@media print{#view-products,#view-sales{display:none!important}}\n",
  "\n",
  "/* Keep restricted or inactive controls hidden independently of utility CSS. */\n",
  ".hidden, .st-retail-panel[hidden], .st-retail-dialog[hidden] { display: none !important; }\n",
  "\n",
  ".st-section-heading,.st-field-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;min-width:0}\n",
  ".st-section-heading h1,.st-section-heading h2,.st-field-heading label{margin:0}\n",
  ".st-field-heading{margin-bottom:8px}\n",
  ".st-field-heading button{flex:0 0 auto;min-height:42px}\n",
  ".st-field-heading label{flex:1 1 auto}\n",
  "#view-cases,#caseCorrectionDetail,#cashierHistoryDetail{min-width:0;max-width:100%}\n",
  "#retailOpeningDetails summary{margin-bottom:10px}\n",
  "#retailBalanceRows td:last-child button{margin:3px;white-space:normal}\n",
  "#view-intake .st-entry-table input[data-field=\"sku\"],#view-intake .st-entry-table input[data-field=\"product_name\"]{min-width:150px}\n",
  "#view-form-laporan input[readonly],#view-intake input[readonly],#retailOpeningSku[readonly]{background:#f8fafc;color:#334155}\n",
  "@media(max-width:767px){.st-field-heading{gap:8px}.st-field-heading button{font-size:13px;min-height:44px}.st-section-heading button{min-height:44px}.st-section-heading h1{font-size:20px}#caseCorrectionDetail .st-detail-box{padding:12px}}\n",
  "#btnCaseCorrection[hidden],#btnCaseSourceIntake[hidden],#caseIntakeSource[hidden]{display:none!important}\n",
  "\n",
  "/* V4 operational workspace */\n",
  ".st-workspace-nav {display:flex;flex-wrap:wrap;gap:8px;margin-bottom:18px;border-bottom:1px solid #e2e8f0;padding-bottom:10px;}\n",
  ".st-workspace-nav[hidden],.st-workspace-nav button[hidden],#retailBalancePanel[hidden],#retailDetailEdit[hidden]{display:none!important;}\n",
  ".st-workspace-nav button {border:1px solid #cbd5e1;border-radius:9px;padding:9px 13px;background:#fff;color:#334155;font-size:13px;font-weight:600;}\n",
  ".st-workspace-nav .st-workspace-active {background:#1e293b;color:white;border-color:#1e293b;}\n",
  ".st-detail-report {display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid #e2e8f0;font-size:13px;}\n",
  "#retailBalancePanel {margin-top:14px;border-top:1px solid #e2e8f0;padding-top:14px;}\n",
  "#retailProductDetail {scroll-margin-top:12px;}\n",
  "#retailProductDetail .st-retail-kpis {margin:12px 0;}\n",
  "@media(max-width:767px){.st-workspace-nav button {flex:1 1 42%;min-height:44px;}.st-sidebar-profile .ml-3{max-width:112px;}}\n",
  "#caseEvidenceFields[hidden]{display:none!important;}\n",
  "\n",
  "#retailDetailHistory[hidden]{display:none!important;}\n",
  "\n",
  "/* Shared scan entry point; keeps the header search usable on small screens. */\n",
  ".st-top-scan{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:0 0 auto;margin-left:8px;min-height:40px;padding:8px 12px;border:1px solid #1e293b;border-radius:10px;background:#1e293b;color:#fff;font-size:13px;font-weight:600;cursor:pointer;touch-action:manipulation;}\n",
  ".st-top-scan:hover{background:#334155}.st-top-scan:focus-visible{outline:3px solid #60a5fa;outline-offset:2px}.st-top-scan:disabled{opacity:.4;cursor:not-allowed}body.st-password-required .st-top-scan{display:none!important}\n",
  "@media(max-width:767px){.st-top-scan{margin-left:0;width:40px;height:40px;min-height:40px;padding:7px;}.st-top-scan span{display:none;}}\n",
  "\n",
  "/* Bulk import: compact, mobile-safe dialog. */\n",
  "#bulkDialog{width:min(94vw,780px);max-height:88dvh}#bulkDialog #bulkMap>div{min-width:0}#bulkDialog select,#bulkDialog input{max-width:100%}#bulkDialog .st-data-table{max-height:35vh;overflow:auto}#bulkDialog td{overflow-wrap:anywhere}#bulkDialog #bulkMap{gap:12px}@media(max-width:520px){#bulkDialog{padding:14px}#bulkDialog #bulkMap{grid-template-columns:1fr}}\n",
  "\n",
  "/* StockTrace: grouped sidebar profile actions */\n",
  ".st-sidebar-profile .st-profile-row{display:flex;align-items:center;gap:6px;min-width:0}\n",
  ".st-sidebar-profile .st-profile-identity{display:flex;align-items:flex-start;gap:9px;flex:1 1 0;min-width:0}\n",
  ".st-sidebar-profile .st-profile-avatar{display:grid;place-items:center;width:32px;height:32px;flex:0 0 32px;border-radius:50%;background:#475569;color:#fff;font-weight:700;font-size:14px;margin-top:1px}\n",
  ".st-sidebar-profile .st-profile-text{min-width:0;flex:1 1 0}\n",
  ".st-sidebar-profile .st-profile-text #displayUserName{margin:0;font-size:14px;line-height:19px;max-width:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n",
  ".st-sidebar-profile .st-profile-text #displayUserRole{margin:0;font-size:12px;line-height:17px;white-space:nowrap}\n",
  ".st-sidebar-profile .st-profile-actions{display:flex;align-items:center;gap:2px;flex:0 0 auto;margin-left:auto}\n",
  ".st-sidebar-profile .st-profile-actions button{display:grid;place-items:center;flex:0 0 36px;width:36px;height:44px;min-width:0;margin:0;padding:0;border:0;border-radius:8px;background:transparent;cursor:pointer}\n",
  ".st-sidebar-profile .st-profile-actions button i{font-size:20px;line-height:1}\n",
  ".st-sidebar-profile .st-profile-actions button:hover,.st-sidebar-profile .st-profile-actions button.st-active-nav{background:#334155;color:#fff}\n",
  ".st-sidebar-profile .st-profile-actions button[aria-label=\"Keluar\"]:hover{color:#fca5a5}\n",
  "@media(max-width:767px){.st-sidebar-profile .st-profile-actions button{width:44px;flex-basis:44px}.st-sidebar-profile .st-profile-row{gap:4px}.st-sidebar-profile .st-profile-identity{gap:8px}}\n",
  "\n",
  "/* Contextual return navigation: stays in normal document flow. */\n",
  "#retailBackToReports{min-height:44px;max-width:100%;white-space:normal;text-align:left;overflow-wrap:anywhere}\n",
  "#retailBackToReports[hidden]{display:none!important}\n",
  "#retailSalesHistoryTitle{scroll-margin-top:12px}\n",
  "@media(max-width:767px){#retailBackToReports{font-size:13px}}\n",
  "\n/* StockTrace operational UI: shared typography, flat surfaces, compact controls. */\n:root{--st-ui-ink:#1e293b;--st-ui-muted:#475569;--st-ui-line:#dbe1e8;--st-ui-bg:#f5f6f8;--st-ui-navy:#1e293b}\nbody{background:var(--st-ui-bg);color:var(--st-ui-ink);font-size:14px}\n.st-main>header{box-shadow:none!important;border-bottom:1px solid var(--st-ui-line)}\n.st-main h1{font-size:25px;line-height:1.25;font-weight:700;letter-spacing:-.025em}\n.st-main h2,.st-retail-dialog h2{font-size:17px;line-height:1.35;font-weight:650;letter-spacing:-.01em}\n.st-main h3,.st-retail-dialog h3{font-size:14px;line-height:1.4;font-weight:650}\n.st-main .st-section-heading{gap:12px}\n.st-main .st-retail-panel,.st-main .bg-white.border.rounded-xl,.st-main .bg-white.rounded-xl,#detailMainCard,#detailLeaderColumn>div{border-radius:8px;box-shadow:none!important;border-color:var(--st-ui-line)}\n.st-main .st-retail-panel{padding:20px;gap:16px}\n.st-main .st-retail-panel>.st-section-heading{padding-bottom:12px;border-bottom:1px solid var(--st-ui-line)}\n.st-main .st-retail-panel>.st-section-heading h2{margin:0}\n.st-main .st-retail-panel h3{margin-top:8px}\n.st-main .st-primary-btn,.st-retail-dialog .st-primary-btn,.st-main .st-dashboard-action{background:var(--st-ui-navy)!important;color:#fff!important;border:1px solid var(--st-ui-navy);font-weight:600;border-radius:7px;padding:10px 14px;min-height:44px;box-shadow:none!important;line-height:1.3;white-space:normal}\n.st-main .st-primary-btn:hover:not(:disabled),.st-retail-dialog .st-primary-btn:hover:not(:disabled),.st-main .st-dashboard-action:hover:not(:disabled){background:#334155!important;border-color:#334155}\n.st-main .st-secondary-btn,.st-retail-dialog .st-secondary-btn{background:#fff!important;color:var(--st-ui-ink)!important;border:1px solid #cbd5e1;border-radius:7px;padding:10px 14px;font-weight:500;min-height:44px;line-height:1.3;box-shadow:none!important}\n.st-main .st-secondary-btn:hover:not(:disabled),.st-retail-dialog .st-secondary-btn:hover:not(:disabled){background:#f1f5f9!important;border-color:#94a3b8}\n.st-main .st-field,.st-retail-dialog .st-field{border-radius:6px;border-color:#cbd5e1;min-height:42px;line-height:1.4;font-size:14px}\n.st-main textarea.st-field,.st-retail-dialog textarea.st-field{min-height:76px}\n.st-main .st-field-label,.st-main .st-form-label,.st-retail-panel label,.st-retail-dialog label{font-size:13px;font-weight:600;color:#334155;line-height:1.4;margin-bottom:5px}\n.st-main .st-header-search{border:1px solid var(--st-ui-line);background:#f8fafc;border-radius:7px}\n.st-top-scan{border-radius:7px}\n.st-main .st-data-table{border:1px solid var(--st-ui-line);border-radius:6px;background:#fff;max-width:100%;overflow-x:auto}\n.st-main .st-data-table table{border-collapse:collapse}\n.st-main .st-data-table th,.st-main .st-entry-table th{background:#f1f3f6;color:#334155;font-weight:600;font-size:12px;padding:11px 12px;border-bottom:1px solid var(--st-ui-line);text-transform:none;letter-spacing:0}\n.st-main .st-data-table td,.st-main .st-entry-table td{padding:11px 12px;border-bottom:1px solid #e8ecf0;font-size:13px;line-height:1.5;vertical-align:top}\n.st-main .st-data-table tbody tr:last-child td{border-bottom:0}\n.st-main .st-data-table tbody tr:hover{background:#f8fafc}\n.st-main .st-retail-kpis{gap:0;border:1px solid var(--st-ui-line);border-radius:7px;background:#fff;overflow:hidden}\n.st-main .st-retail-kpis>div{border:0;border-right:1px solid var(--st-ui-line);border-radius:0;padding:14px 16px;min-width:0}\n.st-main .st-retail-kpis>div:last-child{border-right:0}\n.st-main .st-retail-kpis strong{font-size:22px;line-height:1.3;font-weight:650;margin-top:4px; font-variant-numeric:tabular-nums}\n.st-main .st-retail-kpis small{color:var(--st-ui-muted);font-size:12px}\n.st-main .st-retail-kpis:empty{display:none}\n.st-main .st-kpi,.st-main .st-detail-box{border-radius:7px;box-shadow:none;border-color:var(--st-ui-line)}\n.st-main .st-workspace-nav{gap:0;border-bottom:1px solid var(--st-ui-line);padding-bottom:0;margin-bottom:18px}\n.st-main .st-workspace-nav button{border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:#475569;font-weight:500;padding:12px 16px}\n.st-main .st-workspace-nav button.st-workspace-active{background:transparent;color:#1e293b;border-bottom-color:#1e293b;font-weight:700}\n.st-main .st-workspace-nav button:hover{background:#e9edf2}\n.st-sidebar-nav>button{border-radius:6px!important;font-weight:500}\n#appSidebar.st-sidebar .st-sidebar-nav>button.st-active-nav{border-color:transparent!important;box-shadow:inset 3px 0 #93c5fd!important}\n.st-sidebar-brand span{letter-spacing:-.02em}\n.st-retail-dialog{border-radius:9px;box-shadow:0 12px 36px #0f172a25}\n.st-main [role=status]:empty,.st-retail-dialog [role=status]:empty{margin:0!important;padding:0!important;display:none}\n.st-main details>summary,.st-retail-dialog details>summary{cursor:pointer;font-weight:500;color:#475569}\n.st-main details>p{margin-top:6px}\n.st-report-limit{flex-basis:100%;padding-top:4px}\n#reportCenter>.grid{margin-top:0}\n#reportSalesShortcut{align-self:flex-start}\n#retailBackToReports{font-weight:600;text-align:center;position:static;flex:0 1 auto}\n#retailBackToReports[hidden]{display:none!important}\n.st-sale-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}\n.st-sale-footer{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding-top:12px;border-top:1px solid var(--st-ui-line)}\n.st-sale-footer #retailCartTotal{font-size:20px;font-variant-numeric:tabular-nums;margin-left:6px}\n.st-operator{font-size:12px;color:#475569;margin-top:4px}\n.st-sales-filters{display:grid;grid-template-columns:minmax(132px,1fr) minmax(120px,1fr) minmax(200px,2fr);gap:12px;align-items:end}\n.st-sales-filter-actions{display:flex;flex-wrap:wrap;gap:8px;grid-column:1/-1}\n.st-sale-search{min-width:0}\n@media(max-width:767px){\n .st-main h1{font-size:20px!important}.st-main h2{font-size:16px!important}.st-main h3{font-size:14px!important}\n .st-main .st-retail-panel{padding:14px;gap:12px}\n .st-main .st-primary-btn,.st-main .st-secondary-btn,.st-retail-dialog .st-primary-btn,.st-retail-dialog .st-secondary-btn{min-height:44px;font-size:13px;padding:10px 12px}\n .st-main .st-field,.st-retail-dialog .st-field{font-size:16px!important;min-height:44px}\n .st-sale-fields{grid-template-columns:1fr;gap:12px}\n .st-sales-filters{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}\n .st-sale-search,.st-sales-filter-actions{grid-column:1/-1}\n .st-sales-filter-actions>button{flex:1 1 auto}\n .st-main .st-retail-kpis>div{padding:12px;border-bottom:1px solid var(--st-ui-line)}\n .st-main .st-retail-kpis>div:nth-child(2n){border-right:0}\n .st-main .st-retail-kpis>div:last-child{border-bottom:0}\n .st-main .st-retail-kpis strong{font-size:19px}\n #retailBackToReports{max-width:100%;min-height:44px}\n .st-main .st-workspace-nav button{padding:10px 8px;font-size:12px}\n}\n@media print{.st-main .st-data-table{overflow:visible}.st-main .st-retail-panel{box-shadow:none!important}}\n",
].join('');

// ===== Public asset: assets/app-bundle.js =====
const asset_5 = [
  "// --- xlsx-export.js ---\n",
  "/* StockTrace V2.1 — minimal OpenXML .xlsx writer, no third-party CDN or macros.\n",
  " * ZIP stored entries + CRC32; uses inline strings; Excel formulas are NEVER emitted.\n",
  " * Exposes window.StockTraceXlsx = {create,save}; supports multiple worksheets. */\n",
  "(function(root){\n",
  " 'use strict';\n",
  " const enc=new TextEncoder();\n",
  " const xml=s=>String(s??'').replace(/[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\ufffe\\uffff]/g,'')\n",
  "  .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;').replace(/'/g,'&apos;');\n",
  " const alpha=index=>{let out='';for(let n=index;n>0;n=Math.floor((n-1)/26))out=String.fromCharCode(65+(n-1)%26)+out;return out;};\n",
  " const crcTable=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?0xEDB88320^(c>>>1):c>>>1;crcTable[n]=c>>>0;}\n",
  " function crc32(bytes){let c=0xFFFFFFFF;for(let i=0;i<bytes.length;i++)c=crcTable[(c^bytes[i])&255]^(c>>>8);return(c^0xFFFFFFFF)>>>0;}\n",
  " function sheetXml(rows,report=false){\n",
  "  const maxCol=rows.reduce((n,r)=>Math.max(n,r.length),1);\n",
  "  const dimension='A1:'+alpha(maxCol)+Math.max(1,rows.length);\n",
  "  const widths=Array.from({length:maxCol},(_,i)=>rows.reduce((w,r)=>Math.max(w,Math.min(42,String(r[i]??'').length+2)),12));\n",
  "  const lines=rows.map((r,ri)=>'<row r=\"'+(ri+1)+'\"'+(report&&ri===0?' ht=\"28\" customHeight=\"1\"':'')+'>'+r.map((v,ci)=>{\n",
  "   if(v===null||v===undefined||v==='')return '';\n",
  "   const ref=alpha(ci+1)+(ri+1);\n",
  "   const money=typeof v==='number'&&(/\\(Rp\\)/.test(String(rows[0]?.[ci]||''))||(ci===1&&rows[0]?.[0]==='Keterangan'&&/\\(Rp\\)/.test(String(r[0]||''))));\n",
  "   const style=report?' s=\"'+(ri===0?1:money?4:(typeof v==='number'&&v<0&&/Selisih|Perubahan Stok|Estimasi Stok/i.test(String(rows[0]?.[ci]||''))?3:2))+'\"':'';\n",
  "   // Only finite numeric input becomes a numeric cell. Other input is inert literal text.\n",
  "   if(typeof v==='number'&&Number.isFinite(v))return '<c r=\"'+ref+'\"'+style+'><v>'+v+'</v></c>';\n",
  "   return '<c r=\"'+ref+'\"'+style+' t=\"inlineStr\"><is><t xml:space=\"preserve\">'+xml(String(v).slice(0,32767))+'</t></is></c>';\n",
  "  }).join('')+'</row>').join('');\n",
  "  return '<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>'+\n",
  "   '<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><dimension ref=\"'+dimension+'\"/><sheetViews><sheetView workbookViewId=\"0\">'+(report?'<pane ySplit=\"1\" topLeftCell=\"A2\" activePane=\"bottomLeft\" state=\"frozen\"/><selection pane=\"bottomLeft\" activeCell=\"A2\" sqref=\"A2\"/>':'')+'</sheetView></sheetViews><sheetFormatPr defaultRowHeight=\"15\"/>'+ (report?'<cols>'+widths.map((w,i)=>'<col min=\"'+(i+1)+'\" max=\"'+(i+1)+'\" width=\"'+w+'\" customWidth=\"1\"/>').join('')+'</cols>':'')+'<sheetData>'+lines+'</sheetData>'+(report&&rows.length?'<autoFilter ref=\"'+dimension+'\"/>':'')+'</worksheet>';\n",
  " }\n",
  " function u16(arr,x){arr.push(x&255,(x>>>8)&255);}\n",
  " function u32(arr,x){arr.push(x&255,(x>>>8)&255,(x>>>16)&255,(x>>>24)&255);}\n",
  " function packageZip(entries){\n",
  "  const all=[],central=[];let offset=0;\n",
  "  const append=(dest,bytes)=>{for(const v of bytes)dest.push(v);};\n",
  "  for(const [name,body] of entries){\n",
  "   const filename=enc.encode(name),bytes=enc.encode(body),crc=crc32(bytes),header=[];\n",
  "   u32(header,0x04034b50);u16(header,20);u16(header,0x0800);u16(header,0);u16(header,0);u16(header,0);\n",
  "   u32(header,crc);u32(header,bytes.length);u32(header,bytes.length);u16(header,filename.length);u16(header,0);\n",
  "   append(all,header);append(all,filename);append(all,bytes);\n",
  "   const c=[];u32(c,0x02014b50);u16(c,20);u16(c,20);u16(c,0x0800);u16(c,0);u16(c,0);u16(c,0);\n",
  "   u32(c,crc);u32(c,bytes.length);u32(c,bytes.length);u16(c,filename.length);u16(c,0);u16(c,0);\n",
  "   u16(c,0);u16(c,0);u32(c,0);u32(c,offset);append(c,filename);append(central,c);\n",
  "   offset+=header.length+filename.length+bytes.length;\n",
  "  }\n",
  "  const centralOffset=all.length;append(all,central);\n",
  "  const end=[];u32(end,0x06054b50);u16(end,0);u16(end,0);u16(end,entries.length);u16(end,entries.length);\n",
  "  u32(end,central.length);u32(end,centralOffset);u16(end,0);append(all,end);\n",
  "  return new Uint8Array(all);\n",
  " }\n",
  " function create(sheets){\n",
  "  if(!Array.isArray(sheets)||!sheets.length||sheets.length>10)throw Error('Dibutuhkan 1–10 lembar kerja.');\n",
  "  const names=new Set();\n",
  "  sheets.forEach(s=>{if(!s?.name||!/^[^\\[\\]\\*\\/\\\\?:]{1,31}$/.test(s.name)||names.has(s.name))throw Error('Nama worksheet duplikat/tidak valid.');names.add(s.name);if(!Array.isArray(s.rows))throw Error('Baris worksheet tidak valid.');});\n",
  "  const list=sheets.map((s,i)=>'<sheet name=\"'+xml(s.name)+'\" sheetId=\"'+(i+1)+'\" r:id=\"rId'+(i+1)+'\"/>').join('');\n",
  "  const links=sheets.map((_,i)=>'<Relationship Id=\"rId'+(i+1)+'\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet'+(i+1)+'.xml\"/>').join('');\n",
  "  const types=sheets.map((_,i)=>'<Override PartName=\"/xl/worksheets/sheet'+(i+1)+'.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>').join('');\n",
  "  const entries=[\n",
  "   ['[Content_Types].xml','<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>'+types+'</Types>'],\n",
  "   ['_rels/.rels','<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>'],\n",
  "   ['xl/workbook.xml','<?xml version=\"1.0\" encoding=\"UTF-8\"?><workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets>'+list+'</sheets></workbook>'],\n",
  "   ['xl/_rels/workbook.xml.rels','<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">'+links+'<Relationship Id=\"rIdStyle\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>'],\n",
  "   ['xl/styles.xml','<?xml version=\"1.0\" encoding=\"UTF-8\"?><styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><numFmts count=\"1\"><numFmt numFmtId=\"164\" formatCode=\"&quot;Rp&quot; #,##0;[Red]-&quot;Rp&quot; #,##0\"/></numFmts><fonts count=\"3\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font><font><b/><sz val=\"11\"/><color rgb=\"FFFFFFFF\"/><name val=\"Calibri\"/></font><font><sz val=\"11\"/><color rgb=\"FFB91C1C\"/><name val=\"Calibri\"/></font></fonts><fills count=\"3\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF1E293B\"/><bgColor indexed=\"64\"/></patternFill></fill></fills><borders count=\"1\"><border/></borders><cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs><cellXfs count=\"5\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/><xf numFmtId=\"0\" fontId=\"1\" fillId=\"2\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyFill=\"1\" applyAlignment=\"1\"><alignment vertical=\"center\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf><xf numFmtId=\"0\" fontId=\"2\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf><xf numFmtId=\"164\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf></cellXfs><cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles></styleSheet>']\n",
  "  ];\n",
  "  sheets.forEach((s,i)=>entries.push(['xl/worksheets/sheet'+(i+1)+'.xml',sheetXml(s.rows,s.report===true)]));\n",
  "  return packageZip(entries);\n",
  " }\n",
  " function save(sheets,filename){\n",
  "  const bytes=create(sheets),url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));\n",
  "  const a=document.createElement('a');a.href=url;a.download=filename.endsWith('.xlsx')?filename:filename+'.xlsx';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),12000);\n",
  " }\n",
  " root.StockTraceXlsx={create,save};\n",
  "})(globalThis);\n",
  ";\n",
  "\n",
  "// --- app.js ---\n",
  "/* StockTrace Integrated — disesuaikan dengan Supabase: status_kasus/waktu_aksi/waktu_unggah.\n",
  " * Hanya publishable key di frontend; seluruh OAuth secret harus tetap di Vercel.\n",
  " */\n",
  "let sb=null; // initialized from server-side public config; preview cannot silently hit production\n",
  "const el=id=>document.getElementById(id);\n",
  "const toText=v=>v===null||v===undefined?'':String(v);\n",
  "const htmlEscape=v=>toText(v).replace(/[&<>\"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[ch]));\n",
  "const allowedExtensions=new Set(['jpg','jpeg','png','pdf','mp4','webm','doc','docx','xls','xlsx','csv','txt']);\n",
  "const statuses=['Baru Dilaporkan','Dalam Pemeriksaan','Menunggu Tindak Lanjut IT/MD','Dalam Penyelesaian','Selesai'];\n",
  "const picProgressStatuses=['Sedang Diperiksa','Menunggu Informasi','Selesai Diperiksa'];\n",
  "let activeUser=null,activeRole='Staff',cachedCases=[],selectedCase=null,staffDirectory=[],mustChangePassword=false;\n",
  "let retailSalesDirectory=[];\n",
  "let casesLoadedAt=0,casesLoadedOnce=false,casesLoadPromise=null;\n",
  "const directoryNameById=new Map();\n",
  "function displayPerson(id){return directoryNameById.get(String(id||''))||(id===activeUser?.id?'Saya':'Pengguna tercatat');}\n",
  "async function loadStaffDirectory(){\n",
  " const {data,error}=await sb.rpc('stocktrace_staff_directory');\n",
  " if(error)throw new Error('Daftar Staff belum siap: '+error.message);\n",
  " staffDirectory=Array.isArray(data)?data:[];directoryNameById.clear();\n",
  " staffDirectory.forEach(u=>directoryNameById.set(String(u.id_user),u.nama_lengkap||'Nama belum diisi'));\n",
  " const select=el('selectPIC');if(!select)return;\n",
  " const previous=select.value;select.replaceChildren(new Option('Belum ditugaskan',''));\n",
  " staffDirectory.filter(u=>String(u.role||'').toLowerCase().trim()==='staff')\n",
  "  .forEach(u=>select.add(new Option(u.nama_lengkap,String(u.id_user))));\n",
  " select.value=[...select.options].some(o=>o.value===previous)?previous:'';\n",
  "}\n",
  "\n",
  "function notice(title,message,icon='info'){\n",
  " if(window.Swal?.fire)return window.Swal.fire({title,text:toText(message),icon,confirmButtonColor:'#1E293B'});\n",
  " window.alert(`${title}\\n${message}`);return Promise.resolve();\n",
  "}\n",
  "function redirectLogin(){window.location.replace('login.html');}\n",
  "function finishAuthBoot(){\n",
  " document.body.classList.remove('st-auth-pending','st-auth-error');\n",
  " const boot=el('authBootScreen');if(boot)boot.setAttribute('aria-hidden','true');\n",
  "}\n",
  "function showAuthBootError(message){\n",
  " document.body.classList.add('st-auth-pending','st-auth-error');\n",
  " const boot=el('authBootScreen');if(boot)boot.setAttribute('aria-hidden','false');\n",
  " const text=el('authBootMessage');if(text)text.textContent=message||'Aplikasi belum dapat memverifikasi sesi. Periksa koneksi lalu coba lagi.';\n",
  " const retry=el('authBootRetry');if(retry)retry.hidden=false;\n",
  "}\n",
  "function canManageCases(){return activeRole.toLowerCase().trim()==='leader';}\n",
  "function niceDate(value){if(!value)return 'Waktu belum dicatat';let d=new Date(value);if(isNaN(d.getTime()))return 'Waktu tidak valid';return new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Makassar',dateStyle:'medium',timeStyle:'short'}).format(d)+' WITA';}\n",
  "let salesReportReturn=null;\n",
  "function showView(view, reportReturn=null){\n",
  " if(view==='archive'&&!canManageCases()){\n",
  "  notice('Akses terbatas','Menu Arsip & Sampah hanya dapat dibuka oleh Leader.','warning');\n",
  "  view='dashboard';\n",
  " }\n",
  " if(mustChangePassword&&view!=='account'){view='account';}\n",
  " salesReportReturn=view==='sales'?reportReturn:null;\n",
  " el('retailBackToReports').hidden=!salesReportReturn;\n",
  " if(view==='sales'&&!salesReportReturn){const scroller=reportScroller();if(scroller)scroller.scrollTop=0;}\n",
  " for(const name of ['dashboard','cases','form-laporan','detail-kasus','archive','reports','intake','cashier','account','products','sales']){\n",
  "  const node=el('view-'+name); if(node){node.classList.toggle('hidden',view!==name);node.classList.toggle('block',view===name);}\n",
  " }\n",
  " // Jaga penanda menu aktif sama di sidebar laptop dan nav HP.\n",
  " el('retailTopScan').disabled=mustChangePassword||(view==='form-laporan'&&el('inputSKU').readOnly);\n",
  " const section=['cases','form-laporan','detail-kasus','reports','cashier','archive','products'].includes(view);\n",
  " const activeView=section?'products':view;\n",
  " el('inventoryNav').hidden=!section;\n",
  " const subview=['form-laporan','detail-kasus'].includes(view)?'cases':view==='cashier'?'reports':view;\n",
  " document.querySelectorAll('[data-workspace-view]').forEach(button=>{const selected=button.dataset.workspaceView===subview;button.classList.toggle('st-workspace-active',selected);if(selected)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');});\n",
  " el('inventoryNav').querySelector('[data-workspace-view=\"archive\"]').hidden=!canManageCases();\n",
  " document.querySelectorAll('[data-nav-view]').forEach(button=>{\n",
  "  const selected=button.dataset.navView===(button.closest('#appSidebar')?activeView:view);\n",
  "  button.classList.toggle('st-active-nav',selected);\n",
  "  if(selected)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');\n",
  " });\n",
  " if(['dashboard','cases'].includes(view)&&activeUser)loadCases();\n",
  " if(view!=='detail-kasus'&&view!=='cashier')v21SelectedCashier=null;\n",
  " if(view==='cashier'){el('cashierHistoryDetail').append(el('cashierDetail'));el('cashierDetail').replaceChildren();v21SelectedCashier=null;}\n",
  " if(view==='archive'&&activeUser)loadArchive();\n",
  " if(view==='reports'&&activeUser){loadCases().then(renderReports);globalThis.StockTraceReportCenter?.refresh();}\n",
  " if(view==='intake'&&activeUser)loadIntakes();\n",
  " if(view==='cashier'&&activeUser)loadCashier();\n",
  " if(typeof retailView==='function')retailView(view);\n",
  " if(view==='account'&&activeUser){const p=el('passwordChangeForm');if(p)p.reset();}\n",
  "}\n",
  "async function checkAuth(){\n",
  " if(!sb){showAuthBootError('Koneksi Supabase gagal dimuat. Periksa koneksi lalu coba lagi.');return;}\n",
  " try{\n",
  "  const {data:{user},error}=await sb.auth.getUser();\n",
  "  if(error||!user)return redirectLogin();\n",
  "  activeUser=user;\n",
  "  const {data:{session:secureSession},error:sessionError}=await sb.auth.getSession();\n",
  "  if(sessionError||!secureSession?.access_token)return redirectLogin();\n",
  "  // Profile and account-security checks must pass before any application view is revealed.\n",
  "  const [profileResult,securityResponse]=await Promise.all([\n",
  "   sb.from('users').select('role,nama_lengkap,login_id').eq('id_user',user.id).single(),\n",
  "   fetch('/api/account-password',{headers:{Authorization:`Bearer ${secureSession.access_token}`}})\n",
  "  ]);\n",
  "  const {data:profile,error:profileError}=profileResult;\n",
  "  if(profileError||!profile)throw new Error('Profil akun belum dapat diverifikasi: '+(profileError?.message||'profil tidak ditemukan'));\n",
  "  const securityData=await securityResponse.json().catch(()=>({}));\n",
  "  if(!securityResponse.ok||typeof securityData.must_change_password!=='boolean')throw new Error(securityData.error||'Keamanan akun belum dapat diverifikasi.');\n",
  "  activeRole=profile.role||'Staff';\n",
  "  const name=profile.nama_lengkap||'Pengguna';\n",
  "  el('displayUserName').textContent=name;\n",
  "  el('displayUserRole').textContent=activeRole;\n",
  "  el('profilInisial').textContent=name.slice(0,1).toUpperCase();\n",
  "  el('accountLoginId').textContent=profile.login_id||'Belum diaktifkan';\n",
  "  mustChangePassword=securityData.must_change_password;\n",
  "  document.body.classList.toggle('st-password-required',mustChangePassword);\n",
  "  el('panelTindakLanjutLeader').style.display=canManageCases()?'':'none';\n",
  "  const archiveNav=document.querySelector('[data-workspace-view=\"archive\"]');\n",
  "  if(archiveNav)archiveNav.hidden=!canManageCases();\n",
  "  el('view-detail-kasus').classList.toggle('staff-detail-centered',!canManageCases());\n",
  "  el('btnSyncSheets').style.display=canManageCases()?'':'none';\n",
  "  if(mustChangePassword){\n",
  "   showView('account');\n",
  "   finishAuthBoot();\n",
  "   await notice('Perbarui kata sandi','Akun menggunakan kata sandi sementara. Ganti kata sandi terlebih dahulu untuk mengakses laporan.','warning');\n",
  "   return;\n",
  "  }\n",
  "  // Reveal the authenticated shell only after identity, role, and security are verified.\n",
  "  finishAuthBoot();\n",
  "  const directoryTask=loadStaffDirectory().catch(dirError=>{\n",
  "   console.warn(dirError.message);\n",
  "   el('picFormHint').textContent='Daftar Staff belum tersedia. Hubungi administrator.';\n",
  "  });\n",
  "  await Promise.all([directoryTask,loadCases({force:true})]);\n",
  " }catch(e){\n",
  "  activeUser=null;activeRole='Staff';mustChangePassword=false;\n",
  "  console.error('StockTrace authentication bootstrap failed:',e);\n",
  "  showAuthBootError(e.message||'Profil dan hak akses belum dapat diverifikasi.');\n",
  " }\n",
  "}\n",
  "async function syncSheetsNow(){\n",
  " if(!canManageCases())return notice('Akses ditolak','Hanya Leader dapat menjalankan sinkronisasi penuh.','warning');\n",
  " const btn=el('btnSyncSheets');if(btn){btn.disabled=true;btn.textContent='Sinkronisasi semua...';}\n",
  " const completed=[];\n",
  " try{\n",
  "  const {data:{session},error}=await sb.auth.getSession();\n",
  "  if(error||!session?.access_token)throw new Error('Sesi Supabase kedaluwarsa. Silakan masuk kembali.');\n",
  "  const targets=[\n",
  "   {mode:'full',label:'Laporan dan bukti'},\n",
  "   {mode:'full_penerimaan',label:'Penerimaan dan kasir'},\n",
  "   {mode:'full_penjualan',label:'Produk, penjualan dan retur'}\n",
  "  ];\n",
  "  const counts={},failed=[];\n",
  "  for(const target of targets){\n",
  "   try{\n",
  "   const response=await fetch('/api/sheets-sync',{\n",
  "    method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${session.access_token}`},\n",
  "    body:JSON.stringify({mode:target.mode})\n",
  "   });\n",
  "   const result=await response.json().catch(()=>({}));\n",
  "   if(!response.ok||!result.ok)throw new Error(`${target.label}: ${result.message||'Sinkronisasi gagal.'}`);\n",
  "   completed.push(target.label);counts[target.mode]=result.counts||{};\n",
  "   }catch(err){failed.push(target.label+\": \"+err.message);}\n",
  "  }\n",
  "  if(failed.length)throw Error(failed.join(\"; \"));\n",
  "  const r1=counts.full||{},v21=counts.full_penerimaan||{},sales=counts.full_penjualan||{};\n",
  "  await notice('Semua Google Sheets diperbarui',`Laporan: ${r1.cases||0} kasus, ${r1.evidence_files||0} bukti, ${r1.case_logs||0} riwayat. Penerimaan dan kasir: ${Object.values(v21).reduce((a,b)=>a+(Number(b)||0),0)} baris penerimaan dan kasir. Penjualan: ${Object.values(sales).reduce((a,b)=>a+(Number(b)||0),0)} baris.`,'success');\n",
  " }catch(e){\n",
  "  const partial=completed.length?`Berhasil: ${completed.join('; ')}. `:'';\n",
  "  await notice('Sinkronisasi belum lengkap',partial+e.message,'error');\n",
  " }finally{if(btn){btn.disabled=false;btn.textContent='Sinkronkan Google Sheets';}}\n",
  "}\n",
  "async function logout(){try{await sb?.auth.signOut();}catch(e){console.warn(e)}try{sessionStorage.removeItem('user_role');sessionStorage.removeItem('user_name');}catch(_){}redirectLogin();}\n",
  "function displayCases(){\n",
  " const q=el('searchCases').value.toLowerCase().trim(), filter=el('filterCaseStatus').value, picFilter=el('filterCasePIC').value;\n",
  " const list=cachedCases.filter(c=>(!filter||toText(c.status_kasus||statuses[0])===filter)&&(!picFilter||(picFilter==='mine'?c.pic_id===activeUser?.id:picFilter==='reported'?c.id_pelapor===activeUser?.id:picFilter==='unassigned'?!c.pic_id:true))&&[c.id_kasus,c.sku_produk,c.nama_produk].some(x=>toText(x).toLowerCase().includes(q)));\n",
  "  el('dashboardCasesBody').innerHTML=list.map(c=>`<tr class=\"border-b\"><td class=\"py-3 pr-4\"><button type=\"button\" data-case-id=\"${htmlEscape(c.id_kasus)}\" class=\"text-blue-600 font-semibold underline\">${htmlEscape(c.id_kasus)}</button></td><td class=\"py-3 pr-4\">${htmlEscape(c.nama_produk)}<span class=\"text-xs text-slate-400 block\">${htmlEscape(c.sku_produk)}</span></td><td class=\"py-3 pr-4\">${htmlEscape(c.selisih)}</td><td class=\"py-3 pr-4 text-xs\"><span class=\"block\">Pelapor: ${htmlEscape(displayPerson(c.id_pelapor))}</span><span class=\"block mt-1 text-slate-500\">PIC: ${htmlEscape(c.pic_nama||'Belum ditugaskan')}</span></td><td class=\"py-3\"><span class=\"status-chip\">${htmlEscape(c.status_kasus||statuses[0])}</span></td></tr>`).join('');\n",
  " el('dashboardNotice').textContent=list.length?'':(q||filter?'Tidak ada kasus yang cocok.':'Belum ada kasus yang dapat diakses.');\n",
  "}\n",
  "async function loadCases(options={}){\n",
  " if(!sb||!activeUser)return;\n",
  " const force=options?.force===true;\n",
  " if(!force&&casesLoadedOnce&&Date.now()-casesLoadedAt<12000){displayCases();return;}\n",
  " if(casesLoadPromise)return casesLoadPromise;\n",
  " const task=(async()=>{\n",
  "  el('dashboardNotice').textContent='Memuat laporan...';\n",
  "  const {data,error}=await sb.from('cases')\n",
  "   .select('id_kasus,id_pelapor,sku_produk,nama_produk,stok_sistem,stok_fisik,selisih,dugaan_penyebab,kronologi,status_kasus,created_at,pic_id,pic_nama,pic_ditetapkan_pada,deleted_at,source_intake_id')\n",
  "   .is('deleted_at',null).order('created_at',{ascending:false}).limit(500);\n",
  "  if(error){el('dashboardNotice').textContent='Gagal membaca kasus: '+error.message;return;}\n",
  "  cachedCases=data||[];casesLoadedAt=Date.now();casesLoadedOnce=true;\n",
  "  el('countTotal').textContent=cachedCases.length;\n",
  "  el('countClosed').textContent=cachedCases.filter(c=>(c.status_kasus||statuses[0])==='Selesai').length;\n",
  "  el('countOpen').textContent=cachedCases.filter(c=>(c.status_kasus||statuses[0])!=='Selesai').length;\n",
  "  el('countEscalated').textContent=cachedCases.filter(c=>c.status_kasus==='Menunggu Tindak Lanjut IT/MD').length;\n",
  "  displayCases();\n",
  " })();\n",
  " casesLoadPromise=task;\n",
  " try{return await task;}finally{if(casesLoadPromise===task)casesLoadPromise=null;}\n",
  "}\n",
  "async function openCase(id){\n",
  " selectedCase=cachedCases.find(c=>c.id_kasus===id)||null;\n",
  " if(!selectedCase){const {data,error}=await sb.from('cases').select('*').eq('id_kasus',id).is('deleted_at',null).maybeSingle();if(error||!data)return notice('Laporan tidak ditemukan','Muat ulang daftar pemeriksaan.','warning');selectedCase=data;}\n",
  " const c=selectedCase;el('caseCorrectionDetail').append(el('cashierDetail'));el('cashierDetail').replaceChildren();v21SelectedCashier=null;el('detailTitle').textContent='Pemeriksaan: '+c.id_kasus;el('btnCaseSourceIntake').hidden=!c.source_intake_id;\n",
  "  const archiveButton=el('btnArchiveCase');if(archiveButton){const canArchive=canManageCases()||(c.id_pelapor===activeUser?.id&&c.status_kasus==='Baru Dilaporkan'&&!c.pic_id);archiveButton.style.display=canArchive?'':'none';}\n",
  " const pairs=[['ID kasus',c.id_kasus],['Produk',c.nama_produk],['SKU',c.sku_produk],['Stok kasir',c.stok_sistem],['Stok fisik',c.stok_fisik],['Selisih fisik − kasir',c.selisih],['Dugaan penyebab',c.dugaan_penyebab],['Kronologi',c.kronologi],...(c.source_intake_id?[['Penerimaan',c.source_intake_id]]:[]),['Pelapor',displayPerson(c.id_pelapor)],['PIC penanganan',c.pic_nama||'Belum ditugaskan'],['Penugasan PIC',c.pic_ditetapkan_pada?niceDate(c.pic_ditetapkan_pada):'—'],['Status',c.status_kasus||statuses[0]],['Dibuat',niceDate(c.created_at)]];\n",
  " el('detailInfo').innerHTML='<dl class=\"grid grid-cols-1 sm:grid-cols-2 gap-3\">'+pairs.map(([k,v])=>`<div class=\"bg-slate-50 p-3 rounded\"><dt class=\"text-xs uppercase text-slate-500\">${htmlEscape(k)}</dt><dd class=\"text-sm whitespace-pre-wrap break-words mt-1\">${htmlEscape(v)}</dd></div>`).join('')+'</dl>';\n",
  " el('selectStatus').value=statuses.includes(c.status_kasus)?c.status_kasus:statuses[0];el('inputStatusNote').value='';\n",
  " if(canManageCases()){\n",
  "  const picSelect=el('selectPIC');const exists=[...picSelect.options].some(o=>o.value===toText(c.pic_id));\n",
  "  picSelect.value=exists?toText(c.pic_id):'';\n",
  "  el('inputPICNote').value='';\n",
  "  el('picFormHint').textContent=c.pic_id&&!exists?'PIC lama tidak ada dalam daftar Staff aktif. Pilih Staff pengganti jika diperlukan.':'';\n",
  " }\n",
  " el('detailEvidence').textContent='Memuat bukti...';el('detailHistory').textContent='Memuat riwayat...';\n",
  " showView('detail-kasus');\n",
  " await Promise.all([loadEvidence(id),loadHistory(id),loadPICProgress(id,c),loadLinkedCorrection(id),loadCaseWordDocuments(id)]);\n",
  "}\n",
  "async function loadCaseWordDocuments(id){\n",
  " const status=el('caseWordStatus'),list=el('caseWordDocuments');if(!status||!list)return;\n",
  " status.textContent='Memuat dokumen...';list.replaceChildren();\n",
  " try{\n",
  "  const {data,error}=await sb.from('stocktrace_report_documents').select('id,version,file_name,drive_file_id,drive_view_url,created_at,created_by').eq('case_id',id).order('version',{ascending:false});\n",
  "  if(error)throw error;\n",
  "  if(!data?.length){status.textContent='Belum ada dokumen Word untuk laporan ini.';el('btnGenerateCaseWord').textContent='Buat dokumen Word';return;}\n",
  "  status.textContent=`${data.length} dokumen tersimpan.`;el('btnGenerateCaseWord').textContent='Buat ulang dokumen Word';\n",
  "  list.innerHTML=data.map(d=>`<div class=\"flex flex-wrap items-center justify-between gap-2 border rounded-lg p-3\"><span><strong>Versi ${Number(d.version)||1}</strong><br><span class=\"text-xs text-slate-500\">${htmlEscape(d.file_name)} · ${htmlEscape(niceDate(d.created_at))}</span></span><span class=\"flex flex-wrap gap-2\"><button type=\"button\" class=\"st-secondary-btn\" data-report-download data-report-case=\"${htmlEscape(id)}\" data-report-file=\"${htmlEscape(d.id?d.drive_file_id:'')}\" data-report-name=\"${htmlEscape(d.file_name)}\">Unduh Word</button><a class=\"st-secondary-btn\" href=\"${htmlEscape(d.drive_view_url)}\" target=\"_blank\" rel=\"noopener noreferrer\">Buka Drive</a></span></div>`).join('');\n",
  " }catch(error){\n",
  "  status.textContent='Riwayat dokumen belum tersedia. Pastikan migrasi V4.3 sudah diterapkan di staging.';el('btnGenerateCaseWord').textContent='Buat dokumen Word';\n",
  "  console.warn('StockTrace report documents:',error.message);\n",
  " }\n",
  "}\n",
  "async function generateCaseWordReport(){\n",
  " if(!selectedCase?.id_kasus)return notice('Laporan belum dipilih','Buka detail laporan terlebih dahulu.','warning');\n",
  " const button=el('btnGenerateCaseWord'),status=el('caseWordStatus');button.disabled=true;button.textContent='Membuat dokumen...';status.textContent='Mengambil data laporan dan menyiapkan dokumen Word...';\n",
  " try{\n",
  "  const {data:{session},error}=await sb.auth.getSession();if(error||!session?.access_token)throw Error('Sesi login berakhir. Silakan masuk kembali.');\n",
  "  const response=await fetch('/api/report-docx',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${session.access_token}`},body:JSON.stringify({case_id:selectedCase.id_kasus})});\n",
  "  const result=await response.json().catch(()=>({}));\n",
  "  if(!response.ok||!result.ok)throw Error(result.message||'Dokumen Word belum berhasil dibuat.');\n",
  "  await loadCaseWordDocuments(selectedCase.id_kasus);\n",
  "  status.textContent=`Dokumen Word versi ${result.version} berhasil disimpan di Google Drive.`;\n",
  " }catch(error){status.textContent=error.message;await notice('Dokumen Word belum berhasil dibuat',error.message,'error');}\n",
  " finally{button.disabled=false;button.textContent='Buat dokumen Word';}\n",
  "}\n",
  "\n",
  "async function downloadCaseWordDocument(button){\n",
  " const caseId=button.dataset.reportCase,fileId=button.dataset.reportFile,fileName=button.dataset.reportName||'Laporan_Selisih_Stok.docx';\n",
  " if(!caseId||!fileId)return notice('Dokumen tidak valid','Muat ulang detail laporan lalu coba lagi.','warning');\n",
  " button.disabled=true;button.textContent='Mengunduh...';\n",
  " try{\n",
  "  const {data:{session},error}=await sb.auth.getSession();if(error||!session?.access_token)throw Error('Sesi login berakhir. Silakan masuk kembali.');\n",
  "  const url=`/api/report-download?case_id=${encodeURIComponent(caseId)}&file_id=${encodeURIComponent(fileId)}`;\n",
  "  const response=await fetch(url,{headers:{Authorization:`Bearer ${session.access_token}`}});\n",
  "  if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(data.error||'Dokumen tidak dapat diunduh.');}\n",
  "  const blob=await response.blob(),objectUrl=URL.createObjectURL(blob),a=document.createElement('a');a.href=objectUrl;a.download=fileName;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(objectUrl),1500);\n",
  " }catch(error){await notice('Unduhan gagal',error.message,'error');}\n",
  " finally{button.disabled=false;button.textContent='Unduh Word';}\n",
  "}\n",
  "el('btnGenerateCaseWord')?.addEventListener('click',generateCaseWordReport);\n",
  "el('caseWordDocuments')?.addEventListener('click',e=>{const button=e.target.closest('[data-report-download]');if(button)downloadCaseWordDocument(button);});\n",
  "async function loadPICProgress(id,c=selectedCase){\n",
  " const panel=el('panelPICProgress'),editor=el('picProgressEditor');\n",
  " const isLeader=canManageCases();\n",
  " const isPIC=Boolean(c?.pic_id)&&String(c.pic_id)===String(activeUser?.id);\n",
  " const canView=Boolean(c?.pic_id)&&(isLeader||isPIC);\n",
  " panel.classList.toggle('hidden',!canView);\n",
  " if(!canView)return;\n",
  " const canEdit=isPIC&&c.status_kasus!=='Selesai';\n",
  " editor.classList.toggle('hidden',!canEdit);\n",
  " el('picProgressStatus').textContent='Memuat...';\n",
  " el('picProgressNoteCurrent').textContent='';\n",
  " el('picProgressMeta').textContent='';\n",
  " try{\n",
  "  const {data,error}=await sb.from('stocktrace_pic_progress')\n",
  "   .select('progress_status,progress_note,updated_by,updated_at')\n",
  "   .eq('id_kasus',id).maybeSingle();\n",
  "  if(error)throw new Error(error.message);\n",
  "  el('picProgressStatus').textContent=data?.progress_status||'Belum Dimulai';\n",
  "  el('picProgressNoteCurrent').textContent=data?.progress_note||'Belum ada catatan progres.';\n",
  "  el('picProgressMeta').textContent=data\n",
  "   ?`Diperbarui ${niceDate(data.updated_at)} · ${displayPerson(data.updated_by)}`\n",
  "   :'Belum ada pembaruan.';\n",
  "  if(isPIC&&c.status_kasus!=='Selesai'){\n",
  "   el('picProgressSelect').value=picProgressStatuses.includes(data?.progress_status)?data.progress_status:picProgressStatuses[0];\n",
  "   el('picProgressNote').value='';\n",
  "  }\n",
  "  el('picProgressHint').textContent='';\n",
  " }catch(error){\n",
  "  el('picProgressStatus').textContent='Belum tersedia';\n",
  "  el('picProgressNoteCurrent').textContent='Fitur progres PIC belum aktif.';\n",
  "  console.warn('PIC progress could not be loaded:',error.message);\n",
  "  el('picProgressMeta').textContent='Fitur belum aktif. Hubungi admin.';\n",
  "  editor.classList.add('hidden');\n",
  " }\n",
  "}\n",
  "async function loadEvidence(id){\n",
  "  const {data,error}=await sb.from('evidence_files').select('id_file,id_kasus,nama_file_asli,drive_file_id,drive_view_url,waktu_unggah,uploaded_by,deleted_at').eq('id_kasus',id).order('waktu_unggah',{ascending:false}).limit(150);\n",
  " if(selectedCase?.id_kasus!==id)return;\n",
  " if(error){el('detailEvidence').textContent='Gagal membaca bukti: '+error.message;return;}\n",
  "  const activeFiles=(data||[]).filter(f=>!f.deleted_at);\n",
  "  if(!activeFiles.length){el('detailEvidence').textContent='Belum ada berkas aktif.';return;}\n",
  "  el('detailEvidence').innerHTML=activeFiles.map(f=>{const canArchive=canManageCases()||(f.uploaded_by===activeUser?.id&&selectedCase?.id_pelapor===activeUser?.id&&selectedCase?.status_kasus==='Baru Dilaporkan'&&!selectedCase?.pic_id);return `<div class=\"bg-slate-50 rounded border p-3 mb-2 flex gap-3 justify-between items-center flex-wrap\"><div class=\"break-all min-w-0\"><strong>${htmlEscape(f.nama_file_asli||'Berkas')}</strong><p class=\"text-xs text-slate-400\">${htmlEscape(niceDate(f.waktu_unggah))}</p></div><div class=\"flex gap-3 items-center\"><button type=\"button\" class=\"text-blue-700 underline text-xs\" data-download-case=\"${htmlEscape(id)}\" data-download-id=\"${htmlEscape(f.drive_file_id)}\" data-download-name=\"${htmlEscape(f.nama_file_asli)}\">Unduh aman</button>${canArchive?`<button type=\"button\" class=\"st-archive-action\" data-archive-record=\"evidence\" data-archive-id=\"${htmlEscape(f.id_file)}\">Arsipkan</button>`:''}</div></div>`;}).join('');\n",
  "}\n",
  "async function loadHistory(id){\n",
  " const {data,error}=await sb.from('case_logs').select('id_user,aksi,catatan,waktu_aksi').eq('id_kasus',id).order('waktu_aksi',{ascending:false}).limit(150);\n",
  " if(selectedCase?.id_kasus!==id)return;\n",
  " if(error){el('detailHistory').textContent='Gagal membaca riwayat: '+error.message;return;}\n",
  " if(!data?.length){el('detailHistory').textContent='Belum ada catatan tindak lanjut.';return;}\n",
  " if(selectedCase?.id_kasus!==id)return;\n",
  " el('detailHistory').innerHTML=data.map(log=>`<div class=\"border-l-2 border-blue-300 pl-4 pb-3\"><strong>${htmlEscape(log.aksi)}</strong><p class=\"text-xs text-slate-400\">${htmlEscape(niceDate(log.waktu_aksi))} • ${htmlEscape(displayPerson(log.id_user))}</p><p class=\"mt-1 break-words whitespace-pre-wrap\">${htmlEscape(log.catatan)}</p></div>`).join('');\n",
  "}\n",
  "async function saveStatus(){\n",
  " if(!canManageCases())return notice('Akses tidak diizinkan','Hanya Leader.','warning');\n",
  " if(!selectedCase)return notice('Kasus belum dipilih','Buka kasus dari daftar.','warning');\n",
  " const status=el('selectStatus').value,note=el('inputStatusNote').value.trim(),id=selectedCase.id_kasus;\n",
  " if(!statuses.includes(status)||note.length<8)return notice('Data belum lengkap','Pilih status dan isi catatan minimal 8 karakter.','warning');\n",
  " const btn=el('btnSimpanStatus');btn.disabled=true;btn.textContent='Menyimpan...';\n",
  " try{\n",
  "  const {data,error}=await sb.rpc('stocktrace_update_case_status',{p_case_id:id,p_status:status,p_note:note});\n",
  "  if(error)throw new Error(error.message);\n",
  "  if(!data?.ok)throw new Error('Database tidak mengonfirmasi perubahan.');\n",
  "  await loadCases({force:true});await openCase(id);await notice('Berhasil','Status kasus berhasil diperbarui.','success');\n",
  " }catch(e){await notice('Belum dapat memperbarui',e.message,'error');}\n",
  " finally{btn.disabled=false;btn.textContent='Simpan status & catatan';}\n",
  "}\n",
  "async function savePIC(){\n",
  " if(!canManageCases())return notice('Akses ditolak','Hanya Leader dapat menetapkan PIC.','warning');\n",
  " if(!selectedCase)return notice('Kasus belum dipilih','Buka kasus dari dashboard.','warning');\n",
  " const btn=el('btnSimpanPIC'),id=selectedCase.id_kasus,pic=el('selectPIC').value||null,note=el('inputPICNote').value.trim();\n",
  " if(note.length<8||note.length>2000)return notice('Catatan wajib','Isi alasan penugasan minimal 8 karakter (maksimal 2000).','warning');\n",
  " if(toText(selectedCase.pic_id)===toText(pic))return notice('PIC belum berubah','Pilih Staff berbeda atau kosongkan PIC jika ingin membatalkan penugasan.','warning');\n",
  " btn.disabled=true;btn.textContent='Menyimpan penugasan...';\n",
  " try{\n",
  "  const {data,error}=await sb.rpc('stocktrace_assign_pic',{p_case_id:id,p_pic_user_id:pic,p_note:note});\n",
  "  if(error)throw new Error(error.message);\n",
  "  if(!data?.ok)throw new Error('Database tidak mengonfirmasi penugasan.');\n",
  "  await loadCases({force:true});await openCase(id);\n",
  "  await notice('PIC berhasil diperbarui',pic?`PIC ${data.pic_name||displayPerson(pic)} berhasil ditetapkan.`:'Penugasan PIC berhasil dilepas.','success');\n",
  " }catch(e){await notice('Gagal memperbarui PIC',e.message,'error');}\n",
  " finally{btn.disabled=false;btn.textContent='Simpan penugasan PIC';}\n",
  "}\n",
  "async function savePICProgress(){\n",
  " const c=selectedCase;\n",
  " if(!c||!Boolean(c.pic_id)||String(c.pic_id)!==String(activeUser?.id))\n",
  "  return notice('Akses ditolak','Hanya PIC yang ditugaskan pada kasus ini yang dapat memperbarui progres.','warning');\n",
  " if(c.status_kasus==='Selesai')\n",
  "  return notice('Kasus sudah selesai','Progres tidak dapat diubah setelah Leader menyelesaikan kasus.','warning');\n",
  " const status=el('picProgressSelect').value,note=el('picProgressNote').value.trim(),id=c.id_kasus;\n",
  " if(!picProgressStatuses.includes(status)||note.length<8||note.length>2000)\n",
  "  return notice('Catatan belum lengkap','Pilih progres dan isi catatan minimal 8 karakter.','warning');\n",
  " const btn=el('btnSavePICProgress');btn.disabled=true;btn.textContent='Menyimpan...';\n",
  " try{\n",
  "  const {data,error}=await sb.rpc('stocktrace_update_pic_progress',{\n",
  "   p_case_id:id,p_progress_status:status,p_note:note\n",
  "  });\n",
  "  if(error)throw new Error(error.message);\n",
  "  if(!data?.ok)throw new Error('Database tidak mengonfirmasi pembaruan progres.');\n",
  "  await loadCases({force:true});await openCase(id);\n",
  "  await notice('Progres tersimpan','Progres pemeriksaan berhasil disimpan.','success');\n",
  " }catch(error){await notice('Gagal menyimpan progres',error.message,'error');}\n",
  " finally{btn.disabled=false;btn.textContent='Simpan progres';}\n",
  "}\n",
  "\n",
  "function validateFiles(files){\n",
  " if(!files.length){notice('Bukti belum dipilih','Pilih foto, PDF, atau berkas lain dahulu.','warning');return false;}\n",
  " for(const f of files){\n",
  "  const ext=toText(f.name).split('.').pop().toLowerCase();\n",
  "  if(!allowedExtensions.has(ext)){notice('Tipe berkas tidak didukung',f.name,'warning');return false;}\n",
  "  if(f.size<=0||f.size>100*1024*1024){notice('Ukuran berkas tidak sesuai',`${f.name}: Maks. 100 MB per file; file tidak boleh kosong.`,'warning');return false;}\n",
  " }\n",
  " return true;\n",
  "}\n",
  "function makeCaseId(){const d=new Date();const s=String(d.getFullYear()).slice(-2)+String(d.getMonth()+1).padStart(2,'0')+String(d.getDate()).padStart(2,'0');const r=globalThis.crypto?.randomUUID?.()||('fallback'+Math.random().toString(36).slice(2)+Date.now());return 'ST-'+s+'-'+r.replaceAll('-','').slice(0,12);}\n",
  "// Upload larger media directly browser -> Google Drive using a short-lived, restricted session.\n",
  "// Only the two small start/verify JSON requests reach Vercel. Never log/share session_url.\n",
  "const DIRECT_CHUNK_BYTES=8*1024*1024;\n",
  "const directWait=ms=>new Promise(resolve=>setTimeout(resolve,ms));\n",
  "async function driveControl(action,details,token){\n",
  " const resp=await fetch('/api/drive-upload',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},\n",
  "  body:JSON.stringify({action,...details})});\n",
  " const result=await resp.json().catch(()=>({}));\n",
  "  if(!resp.ok||!result.success)throw new Error(result.error||`Drive ${action} gagal (HTTP ${resp.status}).`);\n",
  " return result;\n",
  "}\n",
  "function parseDriveRange(resp){\n",
  " const h=resp.headers.get('range');const m=/^bytes=0-(\\d+)$/i.exec(h||'');\n",
  " return m?Number(m[1])+1:null;\n",
  "}\n",
  "function isDriveSessionUrl(url){\n",
  " try{const u=new URL(url);return u.protocol==='https:'&&u.hostname==='www.googleapis.com'&&u.pathname.startsWith('/upload/drive/');}\n",
  " catch{return false;}\n",
  "}\n",
  "async function queryDriveProgress(url,file){\n",
  " const r=await fetch(url,{method:'PUT',headers:{'Content-Range':`bytes */${file.size}`},body:new Blob([]),\n",
  "   credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'});\n",
  " if(r.ok)return {complete:await r.json()};\n",
  " if(r.status===308){const offset=parseDriveRange(r);if(offset===null)throw new Error('Google belum mengekspos posisi upload. Hindari unggah ulang sebelum memeriksa Drive.');return {offset};}\n",
  " if(r.status===404||r.status===410)throw new Error('Sesi upload Google kedaluwarsa. Mulai unggah ulang setelah memeriksa Drive.');\n",
  " throw new Error('Tidak bisa mengecek kelanjutan upload Google (HTTP '+r.status+').');\n",
  "}\n",
  "async function uploadToBackend(file,id,token,onProgress=()=>{}){\n",
  " if(location.protocol==='file:')throw new Error('Upload hanya bisa dari alamat website HTTPS Vercel.');\n",
  " const details={case_id:id,filename:file.name,size:file.size,type:file.type||'application/octet-stream'};\n",
  " const start=await driveControl('start',details,token);\n",
  " const url=start.session_url;\n",
  " if(!isDriveSessionUrl(url))throw new Error('URL sesi Google tidak valid.');\n",
  " let offset=0,completed=null;\n",
  " while(offset<file.size&&!completed){\n",
  "  const end=Math.min(offset+DIRECT_CHUNK_BYTES,file.size);\n",
  "  const chunk=file.slice(offset,end);\n",
  "  let retry=0;\n",
  "  while(true){\n",
  "   try{\n",
  "    const r=await fetch(url,{method:'PUT',headers:{'Content-Type':details.type,'Content-Range':`bytes ${offset}-${end-1}/${file.size}`},\n",
  "      body:chunk,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'});\n",
  "    if(r.ok){completed=await r.json();offset=file.size;onProgress(100);break;}\n",
  "    if(r.status===308){\n",
  "     const fromHeader=parseDriveRange(r);\n",
  "     if(fromHeader!==null){offset=fromHeader;onProgress(Math.floor(100*offset/file.size));break;}\n",
  "     const state=await queryDriveProgress(url,file);\n",
  "     if(state.complete){completed=state.complete;offset=file.size;onProgress(100);break;}\n",
  "     offset=state.offset;onProgress(Math.floor(100*offset/file.size));break;\n",
  "    }\n",
  "    if(![429,500,502,503,504].includes(r.status))throw Object.assign(new Error('Google menolak chunk (HTTP '+r.status+').'),{fatal:true});\n",
  "    throw new Error('Google sementara gagal (HTTP '+r.status+').');\n",
  "   }catch(err){\n",
  "    if(err.fatal)throw err;\n",
  "    if(++retry>3)throw new Error('Upload langsung ke Drive terputus atau ditolak browser (CORS/jaringan). Periksa Drive sebelum mengulangi. '+err.message);\n",
  "    await directWait(500*2**(retry-1));\n",
  "    try{\n",
  "     const state=await queryDriveProgress(url,file);\n",
  "     if(state.complete){completed=state.complete;offset=file.size;onProgress(100);break;}\n",
  "     if(state.offset>=end){offset=state.offset;onProgress(Math.floor(100*offset/file.size));break;}\n",
  "     if(state.offset!==offset){offset=state.offset;break;}\n",
  "    }catch(probeErr){\n",
  "     if(retry===3)throw new Error('Tidak dapat memastikan posisi upload. Periksa Google Drive sebelum mencoba ulang. '+probeErr.message);\n",
  "    }\n",
  "   }\n",
  "  }\n",
  " }\n",
  " if(!completed?.id)throw new Error('Google Drive belum mengonfirmasi file. Periksa Drive sebelum mencoba ulang.');\n",
  " // Verify server-side owner, case, folder, name, and exact file size before writing metadata.\n",
  " const verified=await driveControl('verify',{...details,file_id:completed.id},token);\n",
  " return verified;\n",
  "}\n",
  "async function uploadFileBatch(files,id,session,progress,options={}){\n",
  " const table=options.table||'evidence_files',idField=options.idField||'id_kasus';\n",
  " const includeUploader=options.includeUploader===true;\n",
  " const states=files.map(file=>({file,status:'Menunggu',pct:0}));\n",
  " const errors=[];let count=0;\n",
  " const paint=()=>{\n",
  "  if(!progress)return;\n",
  "  const active=states.filter(x=>x.status==='Mengunggah').map(x=>`${x.file.name} ${x.pct}%`).slice(0,2);\n",
  "  const failed=states.filter(x=>x.status==='Gagal').length;\n",
  "  const saved=states.filter(x=>x.status==='Tersimpan').length;\n",
  "  progress.textContent=`${saved}/${files.length} tersimpan${active.length?' · '+active.join(' | '):''}${failed?' · '+failed+' gagal':''}`;\n",
  " };\n",
  " // Dua file berjalan bersamaan agar upload multi-bukti lebih cepat tanpa membebani HP/jaringan.\n",
  " for(let start=0;start<files.length;start+=2){\n",
  "  const batch=files.slice(start,start+2);\n",
  "  const results=await Promise.all(batch.map(async(file,index)=>{\n",
  "   const fileIndex=start+index,state=states[fileIndex];\n",
  "   state.status='Mengunggah';state.pct=0;paint();\n",
  "   try{\n",
  "    const data=await uploadToBackend(file,id,session.access_token,pct=>{state.pct=pct;paint();});\n",
  "    return {file,fileIndex,data};\n",
  "   }catch(error){\n",
  "    state.status='Gagal';state.message=error?.message||'Upload gagal';\n",
  "    errors.push(file.name+': '+state.message);paint();return null;\n",
  "   }\n",
  "  }));\n",
  "  const completed=results.filter(Boolean);\n",
  "  if(completed.length){\n",
  "   const records=completed.map(({file,data})=>({\n",
  "    [idField]:id,nama_file_asli:file.name,drive_file_id:data.drive_file_id,drive_view_url:data.drive_link,\n",
  "    ...(includeUploader?{uploaded_by:activeUser.id}:{}),\n",
  "    ...(options.extraFields&&typeof options.extraFields==='object'?options.extraFields:{})\n",
  "   }));\n",
  "   const bulk=await sb.from(table).insert(records);\n",
  "   if(!bulk.error){\n",
  "    completed.forEach(({fileIndex})=>{states[fileIndex].status='Tersimpan';count++;});\n",
  "   }else{\n",
  "    // Jika insert batch ditolak, coba satu per satu agar satu metadata bermasalah\n",
  "    // tidak menggagalkan bukti lain yang sudah berhasil diunggah ke Drive.\n",
  "    const fallback=await Promise.all(completed.map(async(item,i)=>{\n",
  "     const result=await sb.from(table).insert([records[i]]);\n",
  "     return {item,error:result.error};\n",
  "    }));\n",
  "    for(const result of fallback){\n",
  "     if(result.error){\n",
  "      states[result.item.fileIndex].status='Gagal';\n",
  "      states[result.item.fileIndex].message='File mungkin sudah masuk Drive, tetapi metadata gagal: '+result.error.message;\n",
  "      errors.push(result.item.file.name+': '+states[result.item.fileIndex].message);\n",
  "     }else{\n",
  "      states[result.item.fileIndex].status='Tersimpan';count++;\n",
  "     }\n",
  "    }\n",
  "   }\n",
  "  }\n",
  "  paint();\n",
  " }\n",
  " if(progress)progress.textContent=`Selesai ${count}/${files.length} berkas tersimpan.${errors.length?' Periksa berkas yang gagal sebelum mencoba ulang.':''}`;\n",
  " return {count,errors};\n",
  "}\n",
  "async function uploadFiles(files,id,session,button){\n",
  " const progress=button?.id==='btnSubmitLaporan'?el('uploadProgressReport'):el('uploadProgressExtra');\n",
  " if(button)button.textContent=`Mengunggah ${files.length} berkas...`;\n",
  " return uploadFileBatch(files,id,session,progress,{table:'evidence_files',idField:'id_kasus',includeUploader:true});\n",
  "}\n",
  "async function submitReport(ev){\n",
  " ev.preventDefault();if(!activeUser)return redirectLogin();if(el('btnSubmitLaporan').disabled)return;\n",
  " const sys=v21Int(el('inputSistem')),fis=v21Int(el('inputFisik'));\n",
  " if(sys===null||fis===null)return notice('Stok tidak valid','Masukkan stok kasir dan stok fisik.','warning');\n",
  " if(!Number.isSafeInteger(sys)||!Number.isSafeInteger(fis)||sys<0||fis<0)return notice('Stok tidak valid','Masukkan bilangan bulat tidak negatif.','warning');\n",
  " if(sys===fis){el('formLaporanLengkap').reset();showView('products');return notice('Stok sesuai','Tidak perlu membuat laporan selisih.','success');}\n",
  " const files=[...el('inputFile').files];if(!validateFiles(files))return;\n",
  " const sku=el('inputSKU').value.trim(),name=el('inputNama').value.trim(),chrono=el('inputKronologi').value.trim();\n",
  " if(!sku||!name||chrono.length<8)return notice('Form belum lengkap','SKU, produk dan kronologi minimal 8 karakter wajib diisi.','warning');\n",
  " const {data:{session},error:authError}=await sb.auth.getSession();if(authError||!session)return redirectLogin();\n",
  " const id=makeCaseId(),btn=el('btnSubmitLaporan');let saved=false;btn.disabled=true;btn.textContent='Menyimpan kasus...';\n",
  " try{\n",
  "  const {error}=await sb.from('cases').insert([{id_kasus:id,id_pelapor:activeUser.id,sku_produk:sku,nama_produk:name,stok_sistem:sys,stok_fisik:fis,selisih:fis-sys,dugaan_penyebab:el('inputPenyebab').value,kronologi:chrono,status_kasus:'Baru Dilaporkan',source_intake_id:caseSourceIntake||null}]);\n",
  "  if(error)throw new Error('Kasus gagal disimpan: '+error.message);\n",
  "  saved=true;\n",
  "  // Trigger database mencatat pembuatan laporan secara otomatis.\n",
  "  const result=await uploadFiles(files,id,session,btn);\n",
  "  el('formLaporanLengkap').reset();await loadCases({force:true});\n",
  "  await notice(result.errors.length?'Sebagian bukti belum tersimpan':'Laporan berhasil',`Kasus ${id} tersimpan. ${result.count}/${files.length} bukti berhasil diunggah.${result.errors.length?' '+result.errors.join('; ')+' — Periksa Drive sebelum mengulangi unggah.':''}`,result.errors.length?'warning':'success');\n",
  "  await openCase(id);\n",
  "  await generateCaseWordReport();\n",
  " }catch(e){await notice(saved?'Kasus tersimpan; bukti perlu dilengkapi':'Kasus belum disimpan',`${e.message}. ${saved?'ID kasus: '+id+'. Tambahkan bukti melalui Detail Kasus.':''}`,'error');if(saved){await loadCases({force:true});await openCase(id);await generateCaseWordReport();}}\n",
  " finally{btn.disabled=false;btn.textContent='Kirim Laporan';}\n",
  "}\n",
  "async function addEvidenceToCase(ev){\n",
  " ev.preventDefault();if(!selectedCase||!activeUser)return notice('Pilih kasus','Buka detail kasus dahulu.','warning');\n",
  " const files=[...el('extraEvidenceFile').files];if(!validateFiles(files))return;\n",
  " const {data:{session},error:authErr}=await sb.auth.getSession();if(authErr||!session)return redirectLogin();\n",
  " const id=selectedCase.id_kasus,btn=el('btnExtraEvidence');btn.disabled=true;\n",
  " try{const r=await uploadFiles(files,id,session,btn);el('formExtraEvidence').reset();await Promise.all([loadEvidence(id),loadHistory(id)]);await notice(r.errors.length?'Upload sebagian':'Bukti berhasil ditambahkan',`${r.count}/${files.length} bukti tersimpan. ${r.errors.join('; ')} ${r.errors.length?'Periksa Drive sebelum unggah ulang.':''}`,r.errors.length?'warning':'success');}\n",
  " finally{btn.disabled=false;btn.textContent='Unggah bukti tambahan';}\n",
  "}\n",
  "async function downloadEvidence(id,fileId,filename){\n",
  " if(!fileId)return notice('File belum memiliki ID Drive','Periksa metadata bukti.','warning');\n",
  " const {data:{session},error:authError}=await sb.auth.getSession();if(authError||!session)return redirectLogin();\n",
  " try{\n",
  "  const resp=await fetch('/api/evidence?case_id='+encodeURIComponent(id)+'&file_id='+encodeURIComponent(fileId),{headers:{Authorization:`Bearer ${session.access_token}`}});\n",
  "  if(!resp.ok){const obj=await resp.json().catch(()=>({}));throw new Error(obj.error||`HTTP ${resp.status}`);}\n",
  "  const data=await resp.blob();const u=URL.createObjectURL(data);const a=document.createElement('a');a.href=u;a.download=filename||'bukti';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),10000);\n",
  " }catch(e){await notice('Download gagal',e.message,'error');}\n",
  "}\n",
  "async function loadArchive(){\n",
  " if(!activeUser)return;\n",
  " if(!canManageCases()){el('archiveNotice').textContent='Arsip & Sampah hanya dapat dibuka oleh Leader.';return;}\n",
  " el('archiveNotice').textContent='Memuat data yang diarsipkan...';\n",
  " try{\n",
  "  const [casesRes,evidenceRes,intakesRes,intakeEvidenceRes,cashierRes]=await Promise.all([\n",
  "   sb.from('cases').select('id_kasus,nama_produk,sku_produk,deleted_at,delete_reason,archive_batch_id').not('deleted_at','is',null).order('deleted_at',{ascending:false}).limit(300),\n",
  "   sb.from('evidence_files').select('id_file,id_kasus,nama_file_asli,drive_file_id,waktu_unggah,deleted_at,delete_reason,archive_batch_id').not('deleted_at','is',null).order('deleted_at',{ascending:false}).limit(500),\n",
  "   sb.from('stocktrace_intakes').select('id_intake,document_no,supplier,deleted_at,delete_reason,archive_batch_id').not('deleted_at','is',null).order('deleted_at',{ascending:false}).limit(300),\n",
  "   sb.from('stocktrace_intake_evidence').select('id_file,id_intake,nama_file_asli,drive_file_id,waktu_unggah,deleted_at,delete_reason,archive_batch_id').not('deleted_at','is',null).order('deleted_at',{ascending:false}).limit(500),\n",
  "   sb.from('stocktrace_cashier_requests').select('id_request,sku,product_name,status_request,deleted_at,delete_reason').not('deleted_at','is',null).order('deleted_at',{ascending:false}).limit(300)\n",
  "  ]);\n",
  "  const firstError=[casesRes.error,evidenceRes.error,intakesRes.error,intakeEvidenceRes.error,cashierRes.error].find(Boolean);\n",
  "  if(firstError)throw new Error(firstError.message);\n",
  "  const cases=casesRes.data||[],intakes=intakesRes.data||[];\n",
  "  const archivedCaseIds=new Set(cases.map(x=>String(x.id_kasus)));\n",
  "  const archivedIntakeIds=new Set(intakes.map(x=>String(x.id_intake)));\n",
  "  const rows=[\n",
  "   ...cases.map(x=>({type:'case',id:x.id_kasus,label:'Laporan kasus',detail:`${x.sku_produk||''} · ${x.nama_produk||''}`,when:x.deleted_at,reason:x.delete_reason})),\n",
  "   ...(evidenceRes.data||[]).filter(x=>!archivedCaseIds.has(String(x.id_kasus))).map(x=>({type:'evidence',id:x.id_file,label:'Bukti kasus',detail:`${x.id_kasus} · ${x.nama_file_asli}`,when:x.deleted_at,reason:x.delete_reason,download:{caseId:x.id_kasus,fileId:x.drive_file_id,name:x.nama_file_asli}})),\n",
  "   ...intakes.map(x=>({type:'intake',id:x.id_intake,label:'Dokumen penerimaan',detail:`${x.document_no} · ${x.supplier}`,when:x.deleted_at,reason:x.delete_reason})),\n",
  "   ...(intakeEvidenceRes.data||[]).filter(x=>!archivedIntakeIds.has(String(x.id_intake))).map(x=>({type:'intake_evidence',id:x.id_file,label:'Bukti penerimaan',detail:`${x.id_intake} · ${x.nama_file_asli}`,when:x.deleted_at,reason:x.delete_reason,download:{caseId:x.id_intake,fileId:x.drive_file_id,name:x.nama_file_asli}})),\n",
  "   ...(cashierRes.data||[]).map(x=>({type:'cashier_request',id:x.id_request,label:'Permintaan kasir',detail:`${x.sku} · ${x.product_name} · ${x.status_request}`,when:x.deleted_at,reason:x.delete_reason}))\n",
  "  ].sort((a,b)=>toText(b.when).localeCompare(toText(a.when)));\n",
  "  el('archiveBody').innerHTML=rows.map(x=>`<tr class=\"border-b\"><td class=\"py-3 pr-3\">${htmlEscape(x.label)}</td><td class=\"py-3 pr-3 break-all\"><strong>${htmlEscape(x.id)}</strong><span class=\"block text-xs text-slate-500\">${htmlEscape(x.detail)}</span></td><td class=\"py-3 pr-3 whitespace-nowrap\">${htmlEscape(niceDate(x.when))}</td><td class=\"py-3 pr-3\">${htmlEscape(x.reason||'—')}</td><td class=\"py-3\"><div class=\"flex flex-wrap gap-3\">${x.download?`<button type=\"button\" class=\"text-blue-700 underline text-xs\" data-download-case=\"${htmlEscape(x.download.caseId)}\" data-download-id=\"${htmlEscape(x.download.fileId)}\" data-download-name=\"${htmlEscape(x.download.name)}\">Unduh</button>`:''}<button type=\"button\" class=\"st-restore-action\" data-restore-type=\"${htmlEscape(x.type)}\" data-restore-id=\"${htmlEscape(x.id)}\">Pulihkan</button></div></td></tr>`).join('')||'<tr><td colspan=\"5\" class=\"py-6 text-center text-slate-500\">Belum ada data di Arsip & Sampah.</td></tr>';\n",
  "  el('archiveNotice').textContent='';\n",
  " }catch(error){\n",
  "  console.error('StockTrace archive load failed:',error);\n",
  "  el('archiveNotice').textContent='Gagal memuat arsip. Coba lagi.';\n",
  " }\n",
  "}\n",
  "\n",
  "async function askArchiveReason(action,label){\n",
  " const title=action==='restore'?'Pulihkan '+label:'Arsipkan '+label;\n",
  " if(window.Swal?.fire){\n",
  "  const result=await window.Swal.fire({\n",
  "   title,input:'textarea',inputLabel:action==='restore'?'Alasan pemulihan':'Alasan pengarsipan',\n",
  "   inputPlaceholder:action==='restore'?'Contoh: Salah arsip, data perlu digunakan kembali...':'Contoh: Data duplikat atau salah input...',\n",
  "   inputAttributes:{'aria-label':'Alasan tindakan',maxlength:500},\n",
  "   showCancelButton:true,confirmButtonText:action==='restore'?'Pulihkan':'Arsipkan',\n",
  "   cancelButtonText:'Batal',confirmButtonColor:action==='restore'?'#1D4ED8':'#475569',\n",
  "   preConfirm:value=>{const text=String(value||'').trim();if(text.length<8){window.Swal.showValidationMessage('Alasan minimal 8 karakter.');return false;}return text;}\n",
  "  });\n",
  "  return result.isConfirmed?String(result.value||'').trim():null;\n",
  " }\n",
  " const value=window.prompt(title+' — alasan minimal 8 karakter:');\n",
  " return value&&value.trim().length>=8?value.trim():null;\n",
  "}\n",
  "async function archiveRecord(type,id){\n",
  " if(!activeUser||!id)return;\n",
  " const label=({case:'laporan kasus',evidence:'bukti kasus',intake:'dokumen penerimaan',intake_evidence:'bukti penerimaan',cashier_request:'permintaan kasir'})[type]||'data';\n",
  " const reason=await askArchiveReason('archive',label);if(!reason)return;\n",
  " try{\n",
  "  const {data,error}=await sb.rpc('stocktrace_archive_record',{p_entity_type:type,p_entity_id:String(id),p_reason:reason});\n",
  "  if(error)throw new Error(error.message);if(!data?.ok)throw new Error(data?.message||'Database belum mengonfirmasi pengarsipan.');\n",
  "  await Promise.all([loadCases({force:true}),loadIntakesSafe(),loadCashierSafe()]);\n",
  "  if(type==='case'&&selectedCase?.id_kasus===id){selectedCase=null;showView('cases');}\n",
  "  else if(type==='evidence'&&selectedCase)await loadEvidence(selectedCase.id_kasus);\n",
  "  else if(type==='intake')await loadIntakes({force:true});\n",
  "  else if(type==='intake_evidence')await loadIntakes({force:true});\n",
  "  else if(type==='cashier_request'){v21SelectedCashier=null;el('cashierDetail').replaceChildren();if(el('caseCorrectionDetail').contains(el('cashierDetail'))&&selectedCase)await openCase(selectedCase.id_kasus);else await loadCashier({force:true});}\n",
  "  if(canManageCases())await loadArchive();\n",
  "  await notice('Berhasil diarsipkan',`${label} berhasil diarsipkan.`,'success');\n",
  " }catch(error){await notice('Pengarsipan gagal',error.message,'error');}\n",
  "}\n",
  "async function restoreArchiveRecord(type,id){\n",
  " if(!canManageCases())return notice('Akses ditolak','Hanya Leader dapat memulihkan data.','warning');\n",
  "  const label=({case:'laporan kasus',evidence:'bukti kasus',intake:'dokumen penerimaan',intake_evidence:'bukti penerimaan',cashier_request:'permintaan kasir'})[type]||'data';\n",
  " const reason=await askArchiveReason('restore',label);if(!reason)return;\n",
  " try{\n",
  "  const {data,error}=await sb.rpc('stocktrace_restore_record',{p_entity_type:type,p_entity_id:String(id),p_reason:reason});\n",
  "  if(error)throw new Error(error.message);if(!data?.ok)throw new Error(data?.message||'Database belum mengonfirmasi pemulihan.');\n",
  "  await Promise.all([loadCases({force:true}),loadIntakesSafe(),loadCashierSafe(),loadArchive()]);\n",
  "  await notice('Berhasil dipulihkan',`${label} kembali tersedia.`, 'success');\n",
  " }catch(error){await notice('Pemulihan gagal',error.message,'error');}\n",
  "}\n",
  "async function loadIntakesSafe(){if(typeof loadIntakes==='function')await loadIntakes({force:true});}\n",
  "async function loadCashierSafe(){if(typeof loadCashier==='function')await loadCashier({force:true});}\n",
  "async function archiveCurrentCase(){if(selectedCase)await archiveRecord('case',selectedCase.id_kasus);}\n",
  "\n",
  "\n",
  "function selectedReportCases(){const from=el('reportFrom').value,to=el('reportTo').value;return cachedCases.filter(c=>{const day=globalThis.StockTraceReportCenter?.day(c.created_at)||toText(c.created_at).slice(0,10);return (!from||(day&&day>=from))&&(!to||(day&&day<=to));});}\n",
  "function reportBars(id,items,total){el(id).innerHTML=items.length?items.map(([label,n])=>`<div><div class=\"flex gap-2 justify-between text-sm\"><span>${htmlEscape(label)}</span><strong>${n}</strong></div><div class=\"bg-slate-100 rounded-full overflow-hidden\"><div class=\"bar\" style=\"width:${total?Math.max(2,Math.round(100*n/total)):0}%\"></div></div></div>`).join(''):'<p class=\"text-slate-400\">Tidak ada data</p>';}\n",
  "function renderReports(){const data=selectedReportCases();reportBars('reportStatusBars',statuses.map(s=>[s,data.filter(c=>(c.status_kasus||statuses[0])===s).length]),data.length);const map=new Map();data.forEach(c=>{const s=toText(c.sku_produk)||'(tanpa SKU)';map.set(s,(map.get(s)||0)+1);});reportBars('reportSkuBars',[...map].sort((a,b)=>b[1]-a[1]).slice(0,8),data.length);}\n",
  "function clearReportDates(){el('reportFrom').value='';el('reportTo').value='';renderReports();}\n",
  "function reportCaseNumber(value){if(value===null||value===undefined||String(value).trim()==='')return '';const n=Number(value);return Number.isFinite(n)?n:toText(value);}\n",
  "function reportCaseRows({formattedDates=false}={}){\n",
  " const header=['ID Kasus','Tanggal','SKU','Produk','Stok Sistem','Stok Fisik','Selisih','Dugaan Penyebab','Kronologi','Status','Pelapor','PIC','Waktu Penugasan PIC'];\n",
  " return [header,...selectedReportCases().map(c=>[c.id_kasus,formattedDates&&c.created_at?niceDate(c.created_at):c.created_at,c.sku_produk,c.nama_produk,reportCaseNumber(c.stok_sistem),reportCaseNumber(c.stok_fisik),reportCaseNumber(c.selisih),c.dugaan_penyebab,c.kronologi,c.status_kasus,displayPerson(c.id_pelapor),c.pic_nama||'',c.pic_ditetapkan_pada?niceDate(c.pic_ditetapkan_pada):''])];\n",
  "}\n",
  "function exportCasesXLSX(){\n",
  " try{StockTraceXlsx.save([{name:'Rekap Selisih Stok',rows:reportCaseRows({formattedDates:true}),report:true}], 'StockTrace_Rekap_'+v21DateBalikpapan()+'.xlsx');}\n",
  " catch(e){notice('Ekspor XLSX gagal',e.message,'error');}\n",
  "}\n",
  "function downloadClick(ev){const btn=ev.target.closest('button[data-download-id]');if(btn)downloadEvidence(btn.dataset.downloadCase,btn.dataset.downloadId,btn.dataset.downloadName);}\n",
  "\n",
  "async function submitPasswordChange(ev){\n",
  " ev.preventDefault();\n",
  " const form=el('passwordChangeForm'),button=el('savePasswordButton');\n",
  " const current=el('currentPassword').value,newPass=el('newPassword').value,confirm=el('confirmPassword').value;\n",
  " if(!current)return notice('Belum lengkap','Isi kata sandi yang sekarang.','warning');\n",
  " if(newPass.length<12||newPass.length>128)return notice('Kata sandi belum memenuhi syarat','Gunakan minimal 12 karakter.','warning');\n",
  " if(newPass!==confirm)return notice('Konfirmasi tidak cocok','Ulangi kata sandi baru.','warning');\n",
  " if(newPass===current)return notice('Tidak boleh sama','Gunakan kata sandi baru yang berbeda.','warning');\n",
  " button.disabled=true;button.textContent='Memperbarui...';\n",
  " try{\n",
  "  const {data:{session}}=await sb.auth.getSession();\n",
  "  if(!session?.access_token)throw new Error('Sesi berakhir. Login ulang.');\n",
  "  const response=await fetch('/api/account-password',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${session.access_token}`},body:JSON.stringify({current_password:current,new_password:newPass})});\n",
  "  const result=await response.json().catch(()=>({}));\n",
  "  if(!response.ok||!result.ok)throw new Error(result.error||'Gagal memperbarui kata sandi.');\n",
  "  form.reset();mustChangePassword=false;document.body.classList.remove('st-password-required');\n",
  "  await notice('Kata sandi diperbarui','Kata sandi berhasil diperbarui. Silakan login kembali.','success');\n",
  "  await logout();\n",
  " }catch(e){await notice('Gagal mengganti kata sandi','Periksa kata sandi saat ini atau pengaturan verifikasi Supabase: '+e.message,'error');}\n",
  " finally{button.disabled=false;button.textContent='Ganti Kata Sandi';}\n",
  "}\n",
  "\n",
  "el('formLaporanLengkap').addEventListener('submit',submitReport);\n",
  "el('formExtraEvidence').addEventListener('submit',addEvidenceToCase);\n",
  "el('btnCaseSourceIntake').addEventListener('click',async()=>{const id=selectedCase?.source_intake_id;if(!id)return;showView('intake');await loadIntakes({force:true});v21OpenIntake(id,{scroll:true});});\n",
  "el('searchCases').addEventListener('input',()=>{if(el('searchCases').value.trim()&&!el('view-cases').classList.contains('block'))showView('cases');displayCases();});\n",
  "el('filterCaseStatus').addEventListener('change',displayCases);\n",
  "el('filterCasePIC').addEventListener('change',displayCases);\n",
  "el('dashboardCasesBody').addEventListener('click',e=>{const btn=e.target.closest('button[data-case-id]');if(btn)openCase(btn.dataset.caseId);});\n",
  "el('detailEvidence').addEventListener('click',downloadClick);\n",
  "el('archiveBody').addEventListener('click',e=>{\n",
  " const restore=e.target.closest('button[data-restore-type]');\n",
  " if(restore){restoreArchiveRecord(restore.dataset.restoreType,restore.dataset.restoreId);return;}\n",
  " downloadClick(e);\n",
  "});\n",
  "el('detailEvidence').addEventListener('click',e=>{\n",
  " const archive=e.target.closest('button[data-archive-record]');\n",
  " if(archive)archiveRecord(archive.dataset.archiveRecord,archive.dataset.archiveId);\n",
  "});\n",
  "el('passwordChangeForm').addEventListener('submit',submitPasswordChange);\n",
  "async function bootstrap(){\n",
  " try{\n",
  "  const response=await fetch('/api/public-config');\n",
  "  const settings=await response.json().catch(()=>({}));\n",
  "  if(!response.ok||!settings.supabase_url||!settings.supabase_publishable_key)throw new Error(settings.error||'Konfigurasi publik tidak siap.');\n",
  "  if(!window.supabase?.createClient)throw new Error('Library Supabase tidak dapat dimuat.');\n",
  "   try{const projectRef=new URL(settings.supabase_url).hostname.split('.')[0];localStorage.removeItem(`sb-${projectRef}-auth-token`);localStorage.removeItem('user_role');localStorage.removeItem('user_name');}catch(_){}\n",
  "   sb=window.supabase.createClient(settings.supabase_url,settings.supabase_publishable_key,{\n",
  "    auth:{storage:window.sessionStorage,persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}\n",
  "   });\n",
  "  await checkAuth();\n",
  " }catch(e){\n",
  "  activeUser=null;activeRole='Staff';mustChangePassword=false;\n",
  "  console.error('StockTrace bootstrap failed:',e);\n",
  "  showAuthBootError(e.message||'Aplikasi belum siap. Periksa koneksi lalu coba lagi.');\n",
  " }\n",
  "}\n",
  "bootstrap();\n",
  ";\n",
  "\n",
  "// --- v21.js ---\n",
  "/* StockTrace V2.1 — separate academic intake & cashier request workflows.\n",
  " * Depends on app.js, xlsx-export.js; uses existing Supabase session and Drive control.\n",
  " * No official inventory/cashier integration and never mutates official stock quantities.\n",
  " */\n",
  "let v21Intakes=[],v21Items=[],v21IntakeEvidence=[],v21Cashier=[],v21SelectedIntake=null,v21SelectedCashier=null;\n",
  "let v21IntakesLoadedAt=0,v21CashierLoadedAt=0,v21IntakesPromise=null,v21CashierPromise=null;\n",
  "const cashierStatuses=['Diajukan','Diteruskan ke Kasir','Sedang Diproses','Selesai (Dikonfirmasi)','Ditolak'];\n",
  "const v21Int=id=>{const v=Number(id.value);return id.value!==''&&Number.isSafeInteger(v)&&v>=0&&v<=999999999?v:null;};\n",
  "function v21DateBalikpapan(){const ps=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Makassar',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return `${ps.year}-${ps.month}-${ps.day}`;}\n",
  "function v21Row(){\n",
  " const tr=document.createElement('tr');tr.innerHTML=`<td><input aria-label=\"SKU\" data-field=\"sku\" class=\"st-field\" maxlength=\"80\" required placeholder=\"NP-...\"/><button type=\"button\" class=\"st-secondary-btn\" data-find-intake-sku=\"1\">Cari kode</button></td>\n",
  " <td><input aria-label=\"Nama produk\" data-field=\"product_name\" class=\"st-field\" maxlength=\"150\" readonly required placeholder=\"Nama barang\"/></td>\n",
  " <td><input aria-label=\"Jumlah sesuai dokumen\" data-field=\"qty_document\" type=\"number\" class=\"st-field\" min=\"0\" max=\"999999999\" step=\"1\" value=\"0\" required/></td>\n",
  " <td><input aria-label=\"Jumlah barang datang termasuk reject\" data-field=\"qty_received\" type=\"number\" class=\"st-field\" min=\"0\" max=\"999999999\" step=\"1\" value=\"0\" required/></td>\n",
  " <td><input aria-label=\"Jumlah barang reject\" data-field=\"qty_rejected\" type=\"number\" class=\"st-field\" min=\"0\" max=\"999999999\" step=\"1\" value=\"0\" required/></td>\n",
  " <td><strong data-field=\"qty_accepted\" class=\"text-emerald-700\">0</strong></td>\n",
  " <td><strong data-field=\"accepted_difference\" class=\"text-slate-700\">0</strong></td>\n",
  " <td><input aria-label=\"Alasan barang reject\" data-field=\"reject_reason\" class=\"st-field\" maxlength=\"1000\" placeholder=\"Alasan reject\"/></td>\n",
  " <td><strong data-field=\"difference\" class=\"text-slate-700\">0</strong></td><td><button type=\"button\" class=\"st-inline-action\" data-remove-row=\"1\">Hapus</button></td>`;\n",
  " el('intakeItemsBody').appendChild(tr);return tr;\n",
  "}\n",
  "function v21UpdateRowDiff(row){\n",
  " const doc=v21Int(row.querySelector('[data-field=\"qty_document\"]'));\n",
  " const received=v21Int(row.querySelector('[data-field=\"qty_received\"]'));\n",
  " const rejected=v21Int(row.querySelector('[data-field=\"qty_rejected\"]'));\n",
  " const accepted=row.querySelector('[data-field=\"qty_accepted\"]');\n",
  " const acceptedDifference=row.querySelector('[data-field=\"accepted_difference\"]');\n",
  " const invalid=rejected===null||received===null||rejected>received;\n",
  " accepted.textContent=invalid?'—':String(received-rejected);\n",
  " acceptedDifference.textContent=invalid||doc===null?'—':String((received-rejected)-doc);\n",
  " accepted.classList.toggle('text-red-600',invalid);\n",
  " accepted.classList.toggle('text-emerald-700',!invalid);\n",
  " row.querySelector('[data-field=\"difference\"]').textContent=doc===null||received===null?'—':String(received-doc);\n",
  " row.querySelector('[data-field=\"qty_rejected\"]').setCustomValidity(invalid?'Jumlah reject tidak boleh melebihi jumlah fisik datang.':'');\n",
  "}\n",
  "async function findIntakeSku(button){\n",
  " const row=button.closest('tr'),sku=row.querySelector('[data-field=\"sku\"]'),name=row.querySelector('[data-field=\"product_name\"]'),code=sku.value.trim();\n",
  " if(!code)return notice('Kode produk','Masukkan SKU atau kode terlebih dahulu.','warning');\n",
  " if(button.disabled)return;const oldName=name.value;button.disabled=true;\n",
  " try{const p=await retailFindCode(code);if(!row.isConnected||sku.value.trim()!==code||name.value!==oldName)return;\n",
  "  if(!p){if(el('retailProductDialog').open)return;retailOpenProduct(null,code,'intake-register');retailRegistrationRow=row;el('retailEditSku').value=code.toUpperCase();return;}\n",
  "  if([...el('intakeItemsBody').rows].some(r=>r!==row&&r.querySelector('[data-field=\"sku\"]').value.trim().toUpperCase()===p.sku.toUpperCase()))return notice('SKU sudah ada','Gunakan baris produk yang sudah ada.','warning');\n",
  "  sku.value=p.sku;name.value=p.name;\n",
  " }catch(e){await notice('Pencarian gagal',e.message,'error');}finally{button.disabled=false;}\n",
  "}\n",
  "function v21CollectRows(){\n",
  " const rows=[...el('intakeItemsBody').rows].map(row=>({\n",
  "  sku:row.querySelector('[data-field=\"sku\"]').value.trim(),\n",
  "  product_name:row.querySelector('[data-field=\"product_name\"]').value.trim(),\n",
  "  qty_document:v21Int(row.querySelector('[data-field=\"qty_document\"]')),\n",
  "  qty_received:v21Int(row.querySelector('[data-field=\"qty_received\"]')),\n",
  "  qty_rejected:v21Int(row.querySelector('[data-field=\"qty_rejected\"]')),\n",
  "  reject_reason:row.querySelector('[data-field=\"reject_reason\"]').value.trim()\n",
  " }));\n",
  " if(!rows.length||rows.length>150)throw Error('Isi minimal 1, maksimal 150 SKU.');\n",
  " const keys=new Set();\n",
  " for(const r of rows){\n",
  "  const key=r.sku.toUpperCase();\n",
  "  if(!r.sku||r.sku.length>80||r.product_name.length<2||r.qty_document===null||r.qty_received===null||r.qty_rejected===null)\n",
  "   throw Error('Lengkapi SKU, nama produk, jumlah dokumen, jumlah fisik, dan jumlah reject yang valid.');\n",
  "  if(r.qty_rejected>r.qty_received)throw Error(`Jumlah reject SKU ${r.sku} melebihi jumlah fisik yang datang.`);\n",
  "  if(r.qty_rejected>0&&r.reject_reason.length<3)throw Error(`Isi alasan reject minimal 3 karakter untuk SKU ${r.sku}.`);\n",
  "  if(r.reject_reason.length>1000)throw Error(`Alasan reject SKU ${r.sku} maksimal 1.000 karakter.`);\n",
  "  if(keys.has(key))throw Error('SKU duplikat pada satu dokumen: '+r.sku+'. Gabungkan ke satu baris.');\n",
  "  keys.add(key);\n",
  " }\n",
  " return rows;\n",
  "}\n",
  "async function v21ReadPaged(table,sortKey='created_at',max=5000,columns='*'){\n",
  " const rows=[],batch=1000;\n",
  " for(let start=0;start<max;start+=batch){\n",
  "  const {data,error}=await sb.from(table).select(columns).is('deleted_at',null).order(sortKey,{ascending:false}).range(start,start+batch-1);\n",
  "  if(error)throw Error('Gagal memuat '+table+': '+error.message);\n",
  "  rows.push(...(data||[]));if(!data||data.length<batch)break;\n",
  " }\n",
  " return {rows,truncated:rows.length===max};\n",
  "}\n",
  "async function loadIntakes(options={}){\n",
  " if(!activeUser||mustChangePassword)return;\n",
  " const force=options?.force===true;\n",
  " if(!force&&v21IntakesLoadedAt&&Date.now()-v21IntakesLoadedAt<15000){\n",
  "  v21RenderIntakes();if(v21SelectedIntake)v21OpenIntake(v21SelectedIntake);return;\n",
  " }\n",
  " if(v21IntakesPromise)return v21IntakesPromise;\n",
  " const task=(async()=>{\n",
  "  el('intakeNotice').textContent='Memuat penerimaan & rincian...';\n",
  "  try{\n",
  "   const [headers,items,evid]=await Promise.all([\n",
  "    v21ReadPaged('stocktrace_intakes','created_at',5000,'id_intake,document_no,received_on,supplier,note,created_by,created_at,deleted_at'),\n",
  "    v21ReadPaged('stocktrace_intake_items','id_intake',5000,'id_intake,sku,product_name,qty_document,qty_received,qty_difference,qty_rejected,qty_accepted,qty_accepted_difference,reject_reason,deleted_at'),\n",
  "    v21ReadPaged('stocktrace_intake_evidence','waktu_unggah',5000,'id_file,id_intake,nama_file_asli,drive_file_id,drive_view_url,evidence_type,uploaded_by,waktu_unggah,deleted_at')\n",
  "   ]);\n",
  "   v21Intakes=headers.rows;v21Items=items.rows;v21IntakeEvidence=evid.rows;v21IntakesLoadedAt=Date.now();\n",
  "   v21RenderIntakes();el('intakeNotice').textContent='';\n",
  "   if(v21SelectedIntake)v21OpenIntake(v21SelectedIntake);\n",
  "  }catch(e){el('intakeNotice').textContent='Gagal memuat penerimaan: '+e.message;}\n",
  " })();\n",
  " v21IntakesPromise=task;\n",
  " try{return await task;}finally{if(v21IntakesPromise===task)v21IntakesPromise=null;}\n",
  "}\n",
  "function v21RenderIntakes(){\n",
  " const itemsByIntake=new Map();\n",
  " for(const item of v21Items){\n",
  "  const key=String(item.id_intake);\n",
  "  if(!itemsByIntake.has(key))itemsByIntake.set(key,[]);\n",
  "  itemsByIntake.get(key).push(item);\n",
  " }\n",
  " const html=v21Intakes.map(h=>{\n",
  "  const list=itemsByIntake.get(String(h.id_intake))||[];\n",
  "  const diff=list.filter(x=>x.qty_difference!==0).length;\n",
  "  const count=list.reduce((sum,x)=>sum+Math.abs(x.qty_difference||0),0);\n",
  "  const rejected=list.reduce((sum,x)=>sum+Number(x.qty_rejected||0),0);\n",
  "  return `<tr><td><strong>${htmlEscape(h.id_intake)}</strong><div class=\"text-xs text-slate-500\">${htmlEscape(h.received_on)}</div></td>\n",
  "   <td>${htmlEscape(h.document_no)}<div class=\"text-xs text-slate-500\">${htmlEscape(h.supplier)}</div></td>\n",
  "   <td>${list.length} SKU</td><td>${diff} SKU (total absolut ${count})</td><td><strong>${rejected}</strong></td><td>${htmlEscape(displayPerson(h.created_by))}</td>\n",
  "   <td><button type=\"button\" class=\"st-inline-action st-open-detail-action\" data-open-intake=\"${htmlEscape(h.id_intake)}\" aria-label=\"Buka rincian penerimaan ${htmlEscape(h.id_intake)}\">Buka</button></td></tr>`;\n",
  " }).join('');\n",
  " const tbody=el('intakesBody');\n",
  " tbody.innerHTML=html||'<tr><td colspan=\"7\" class=\"text-slate-500\">Belum ada penerimaan.</td></tr>';\n",
  " // Bind directly to each generated action for reliable mobile taps.\n",
  " tbody.querySelectorAll('button[data-open-intake]').forEach(button=>{\n",
  "  button.addEventListener('click',event=>{\n",
  "   event.preventDefault();\n",
  "   const id=button.getAttribute('data-open-intake');\n",
  "   if(id)v21OpenIntake(id,{scroll:true});\n",
  "  });\n",
  " });\n",
  "}\n",
  "function v21ScrollToDetail(id){\n",
  " const node=el(id);\n",
  " if(!node||!window.matchMedia?.('(max-width: 767px)').matches)return;\n",
  " const scroll=()=>{\n",
  "  const scroller=document.querySelector('.st-main > .flex-1.overflow-y-auto');\n",
  "  if(scroller&&scroller.contains(node)){\n",
  "   const nodeTop=node.getBoundingClientRect().top;\n",
  "   const scrollerTop=scroller.getBoundingClientRect().top;\n",
  "   const nextTop=Math.max(0,scroller.scrollTop+nodeTop-scrollerTop-10);\n",
  "   scroller.scrollTo({top:nextTop,behavior:'smooth'});\n",
  "   return;\n",
  "  }\n",
  "  // Fallback only if a future view is rendered outside the main content pane.\n",
  "  node.scrollIntoView({behavior:'smooth',block:'start'});\n",
  " };\n",
  " if(typeof requestAnimationFrame==='function')requestAnimationFrame(scroll);else scroll();\n",
  "}\n",
  "\n",
  "function v21OpenIntake(id,options={}){\n",
  " const key=String(id??'');\n",
  " const h=v21Intakes.find(x=>String(x.id_intake)===key);\n",
  " if(!h){notice('Dokumen tidak ditemukan','Muat ulang daftar penerimaan, lalu coba buka kembali.','warning');return;}\n",
  " v21SelectedIntake=String(h.id_intake);\n",
  " const items=v21Items.filter(x=>String(x.id_intake)===key);const files=v21IntakeEvidence.filter(x=>String(x.id_intake)===key);\n",
  "  const lines=items.map(x=>`<tr><td>${htmlEscape(x.sku)}</td><td>${htmlEscape(x.product_name)}</td><td>${x.qty_document}</td><td>${x.qty_received}</td><td>${Number(x.qty_rejected||0)}</td><td><strong class=\"text-emerald-700\">${Number(x.qty_accepted??(x.qty_received-(x.qty_rejected||0)))}</strong></td><td><strong>${Number(x.qty_accepted_difference??((x.qty_received-(x.qty_rejected||0))-x.qty_document))>0?'+':''}${Number(x.qty_accepted_difference??((x.qty_received-(x.qty_rejected||0))-x.qty_document))}</strong></td><td>${htmlEscape(x.reject_reason||'—')}</td><td><strong>${x.qty_difference>0?'+':''}${x.qty_difference}</strong></td><td><button type=\"button\" class=\"st-secondary-btn\" data-intake-correction=\"${htmlEscape(x.sku)}\">Periksa stok</button></td></tr>`).join('');\n",
  " const links=files.map(f=>`<div class=\"text-xs py-2 border-b flex justify-between gap-3 flex-wrap\"><span class=\"break-all\"><strong>${htmlEscape(f.evidence_type||'Bukti Penerimaan')}</strong> · ${htmlEscape(f.nama_file_asli)} · ${htmlEscape(niceDate(f.waktu_unggah))}</span><span class=\"flex gap-3\"><button type=\"button\" class=\"st-inline-action\" data-download-case=\"${htmlEscape(key)}\" data-download-id=\"${htmlEscape(f.drive_file_id)}\" data-download-name=\"${htmlEscape(f.nama_file_asli)}\">Unduh</button>${canManageCases()?`<button type=\"button\" class=\"st-archive-action\" data-archive-record=\"intake_evidence\" data-archive-id=\"${htmlEscape(f.id_file)}\">Arsipkan</button>`:''}</span></div>`).join('');\n",
  " el('intakeDetail').innerHTML=`<div class=\"st-detail-box space-y-3\"><div class=\"flex flex-wrap justify-between gap-2\"><h3 class=\"font-semibold\">Rincian ${htmlEscape(key)}</h3><button type=\"button\" class=\"st-inline-action\" data-close-intake=\"1\">Tutup</button></div>\n",
  " <p class=\"text-xs\">Dokumen: <strong>${htmlEscape(h.document_no)}</strong> · Tanggal: ${htmlEscape(h.received_on)} · Pengirim: ${htmlEscape(h.supplier)} · Dicatat: ${htmlEscape(niceDate(h.created_at))}</p>\n",
  " <p class=\"text-xs whitespace-pre-wrap\">Catatan: ${htmlEscape(h.note||'—')}</p><div class=\"st-data-table overflow-x-auto\"><table class=\"st-entry-table w-full text-sm\"><thead><tr><th>SKU</th><th>Produk</th><th>Jumlah sesuai dokumen</th><th>Jumlah barang datang</th><th>Barang reject</th><th>Diterima (layak jual)</th><th>Selisih layak vs dokumen</th><th>Alasan reject</th><th>Selisih datang vs dokumen</th><th>Aksi</th></tr></thead><tbody>${lines}</tbody></table></div>\n",
  " <h4 class=\"font-semibold text-sm\">Bukti penerimaan & barang reject (${files.length})</h4>${links||'<p class=\"text-xs text-slate-500\">Belum ada lampiran.</p>'}\n",
  " <div class=\"border-t pt-3 space-y-2\"><label class=\"st-field-label\" for=\"intakeDetailEvidenceType\">Jenis bukti</label><select id=\"intakeDetailEvidenceType\" class=\"st-field\"><option value=\"Bukti Penerimaan\">Bukti Penerimaan</option><option value=\"Bukti Barang Reject\">Bukti Barang Reject</option></select><label class=\"st-field-label\" for=\"intakeDetailFiles\">Lampiran tambahan</label><input id=\"intakeDetailFiles\" type=\"file\" multiple accept=\".jpg,.jpeg,.png,.pdf,.mp4,.webm,.doc,.docx,.xls,.xlsx,.csv,.txt\" class=\"st-field\"/><p id=\"intakeDetailProgress\" class=\"text-xs text-blue-700\" role=\"status\" aria-live=\"polite\"></p><button type=\"button\" class=\"st-secondary-btn\" data-upload-intake=\"${htmlEscape(key)}\">Unggah lampiran</button></div>\n",
  "  <div class=\"flex flex-wrap gap-2\">${canManageCases()?`<button type=\"button\" class=\"st-archive-action\" data-archive-intake=\"${htmlEscape(key)}\">Arsipkan dokumen</button>`:''}</div></div>`;\n",
  " if(options.scroll)v21ScrollToDetail('intakeDetail');\n",
  "}\n",
  "async function v21AttachFiles(files,id,progress,evidenceType='Bukti Penerimaan'){\n",
  " if(!files.length)return {count:0,errors:[]};\n",
  " if(!validateFiles(files))throw Error('Pemeriksaan berkas gagal.');\n",
  " if(!['Bukti Penerimaan','Bukti Barang Reject'].includes(evidenceType))throw Error('Jenis bukti tidak valid.');\n",
  " const {data:{session}}=await sb.auth.getSession();if(!session?.access_token)throw Error('Sesi login berakhir.');\n",
  " return uploadFileBatch(files,id,session,progress,{table:'stocktrace_intake_evidence',idField:'id_intake',extraFields:{evidence_type:evidenceType}});\n",
  "}\n",
  "let intakeRequestKey=null;\n",
  "async function v21SaveIntake(event){\n",
  " event.preventDefault();if(!activeUser||mustChangePassword)return;\n",
  " let items;try{items=v21CollectRows();}catch(e){return notice('Rincian belum lengkap',e.message,'warning');}\n",
  " const date=el('intakeDate').value,document_no=el('intakeDoc').value.trim(),supplier=el('intakeSupplier').value.trim(),note=el('intakeNote').value.trim();\n",
  " if(document_no.length<2||supplier.length<2||!/^\\d{4}-\\d{2}-\\d{2}$/.test(date))return notice('Data dokumen belum lengkap','Isi nomor dokumen, tanggal dan sumber barang.','warning');\n",
  " const files=[...el('intakeFile').files],evidenceType=el('intakeEvidenceType').value;if(files.length&&!validateFiles(files))return;\n",
  " const button=el('btnSaveIntake');if(button.disabled)return;button.disabled=true;button.textContent='Menyimpan...';let savedId=null;\n",
  " try{\n",
  "  intakeRequestKey ||= crypto.randomUUID();\n",
  "  const {data,error}=await sb.rpc('st_create_intake_once',{p_request_key:intakeRequestKey,p_document_no:document_no,p_received_on:date,p_supplier:supplier,p_note:note,p_items:items});\n",
  "  if(error)throw Error(error.message);if(!data?.ok||!data.id_intake)throw Error('Penerimaan belum dikonfirmasi database.');\n",
  "  const id=data.id_intake;savedId=id;\n",
  "  // The document is committed atomically BEFORE optional media upload. Failure cannot erase document.\n",
  "  let upload={count:0,errors:[]};if(files.length&&!data.replayed){try{upload=await v21AttachFiles(files,id,el('intakeUploadProgress'),evidenceType);}catch(e){upload.errors.push(e.message);}}else if(files.length&&data.replayed){upload.errors.push('Penerimaan sudah tercatat. Periksa lampiran sebelum mengunggah ulang.');}\n",
  "  intakeRequestKey=null;el('formIntake').reset();el('intakeItemsBody').replaceChildren();v21Row();el('intakeDate').value=v21DateBalikpapan();\n",
  "  await loadIntakes({force:true});v21OpenIntake(id);\n",
  "  await notice(upload.errors.length?'Dokumen tersimpan, sebagian bukti gagal':'Penerimaan tersimpan',`ID ${id}. ${items.length} SKU. ${files.length?`Lampiran ${upload.count}/${files.length}.`:''} ${upload.errors.join('; ')} ${upload.errors.length?'Periksa Drive sebelum mencoba ulang.':''}`,upload.errors.length?'warning':'success');\n",
  " }catch(e){await notice(savedId?'Penerimaan sudah tersimpan':'Gagal menyimpan penerimaan',savedId?`ID ${savedId}. Periksa riwayat dan lampiran. ${e.message}`:`${e.message}. Jika koneksi terputus, kirim ulang formulir yang sama tanpa mengubah isinya.`,savedId?'warning':'error');}\n",
  " finally{button.disabled=false;button.textContent='Simpan penerimaan';}\n",
  "}\n",
  "function v21Export(){\n",
  " if(!v21Intakes.length&&!v21Cashier.length)return notice('Belum ada data','Buka penerimaan dan kasir, kemudian muat data terlebih dahulu.','warning');\n",
  " if(!globalThis.StockTraceXlsx?.save)return notice('Ekspor belum siap','Modul XLSX tidak termuat.','error');\n",
  " const intakeIds=new Set(v21Intakes.map(h=>String(h.id_intake)));\n",
  " const details=v21Items.filter(x=>intakeIds.has(String(x.id_intake)));\n",
  " const sheets=[\n",
  "  {name:'Penerimaan',report:true,rows:[['ID Penerimaan','No Dokumen','Tanggal Terima','Pengirim','Catatan','Pembuat','Waktu Dibuat','Total Barang Reject'],...v21Intakes.map(h=>[h.id_intake,h.document_no,h.received_on,h.supplier,h.note,displayPerson(h.created_by),niceDate(h.created_at),details.filter(i=>String(i.id_intake)===String(h.id_intake)).reduce((sum,i)=>sum+Number(i.qty_rejected||0),0)])]},\n",
  "  {name:'Detail SKU',report:true,rows:[['ID Penerimaan','SKU','Nama Produk','Jumlah sesuai dokumen','Jumlah barang datang','Jumlah reject','Diterima (layak jual)','Selisih layak vs dokumen','Alasan Reject','Selisih datang vs dokumen','Hasil Layak'],...details.map(i=>[i.id_intake,i.sku,i.product_name,i.qty_document,i.qty_received,Number(i.qty_rejected||0),Number(i.qty_accepted??(i.qty_received-(i.qty_rejected||0))),Number(i.qty_accepted_difference??((i.qty_received-(i.qty_rejected||0))-i.qty_document)),i.reject_reason||'',i.qty_difference,Number(i.qty_accepted_difference??((i.qty_received-(i.qty_rejected||0))-i.qty_document))===0?'Sesuai':Number(i.qty_accepted_difference??((i.qty_received-(i.qty_rejected||0))-i.qty_document))<0?'Kurang':'Lebih'])]},\n",
  "  {name:'Bukti Penerimaan',report:true,rows:[['ID Penerimaan','Jenis Bukti','Nama Berkas','Google Drive File ID','Google Drive URL','Pengunggah','Waktu Unggah'],...v21IntakeEvidence.filter(f=>intakeIds.has(String(f.id_intake))).map(f=>[f.id_intake,f.evidence_type||'Bukti Penerimaan',f.nama_file_asli,f.drive_file_id,f.drive_view_url||'',displayPerson(f.uploaded_by),niceDate(f.waktu_unggah)])]},\n",
  "  {name:'Permintaan Kasir',report:true,rows:[['ID Permintaan','SKU','Nama Produk','Stok sistem','Stok fisik','Selisih','Alasan','Status','Laporan terkait','ID Penerimaan','Pemohon','Dibuat','Pembaruan'],...v21Cashier.map(r=>[r.id_request,r.sku,r.product_name,r.qty_system,r.qty_physical,r.qty_difference,r.reason,r.status_request,r.id_kasus||'',r.id_intake||'',displayPerson(r.created_by),niceDate(r.created_at),niceDate(r.updated_at)])]},\n",
  "  {name:'Keterangan',rows:[['Keterangan'],['Selisih = jumlah fisik datang termasuk reject - jumlah dokumen.'],['Diterima layak = jumlah fisik datang - jumlah barang reject.'],['Selisih layak = jumlah diterima layak - jumlah dokumen.'],['Selisih fisik tetap membandingkan seluruh barang datang dengan dokumen.'],['Barang reject dicatat per SKU dan dilengkapi alasan.'],['Update stok kasir tetap dilakukan di sistem kasir.'],['Dibuat (WITA)',niceDate(new Date().toISOString())]]}\n",
  " ];\n",
  " try{StockTraceXlsx.save(sheets,'StockTrace_Penerimaan_Kasir_'+v21DateBalikpapan()+'.xlsx');}\n",
  " catch(e){notice('Ekspor XLSX gagal',e.message,'error');}\n",
  "}\n",
  "async function loadCashier(options={}){\n",
  " if(!activeUser||mustChangePassword)return;\n",
  " const force=options?.force===true;\n",
  " if(!force&&v21CashierLoadedAt&&Date.now()-v21CashierLoadedAt<15000){\n",
  "  v21RenderCashier();if(v21SelectedCashier)await v21OpenCashier(v21SelectedCashier);return;\n",
  " }\n",
  " if(v21CashierPromise)return v21CashierPromise;\n",
  " const task=(async()=>{\n",
  "  el('cashierNotice').textContent='Memuat permintaan update stok...';\n",
  "  try{\n",
  "   const data=await v21ReadPaged('stocktrace_cashier_requests','created_at',5000,'id_request,sku,product_name,qty_system,qty_physical,qty_difference,reason,status_request,id_kasus,id_intake,created_by,created_at,updated_at,deleted_at');\n",
  "   v21Cashier=data.rows;v21CashierLoadedAt=Date.now();v21RenderCashier();\n",
  "   el('cashierNotice').textContent='';\n",
  "   if(v21SelectedCashier)await v21OpenCashier(v21SelectedCashier);\n",
  "  }catch(e){el('cashierNotice').textContent='Gagal memuat permintaan: '+e.message;}\n",
  " })();\n",
  " v21CashierPromise=task;\n",
  " try{return await task;}finally{if(v21CashierPromise===task)v21CashierPromise=null;}\n",
  "}\n",
  "function v21RenderCashier(){\n",
  " const f=el('cashierFilter').value,list=v21Cashier.filter(r=>!f||r.status_request===f);\n",
  " el('cashierTotal').textContent=v21Cashier.length;\n",
  " el('cashierWaiting').textContent=v21Cashier.filter(x=>['Diajukan','Diteruskan ke Kasir'].includes(x.status_request)).length;\n",
  " el('cashierProcess').textContent=v21Cashier.filter(x=>x.status_request==='Sedang Diproses').length;\n",
  " el('cashierDone').textContent=v21Cashier.filter(x=>x.status_request==='Selesai (Dikonfirmasi)').length;\n",
  " const tbody=el('cashierBody');\n",
  " tbody.innerHTML=list.map(r=>`<tr><td><strong>${htmlEscape(r.id_request)}</strong><div class=\"text-xs text-slate-500\">${htmlEscape(r.sku)} · ${htmlEscape(r.product_name)}</div></td><td>${r.qty_difference>0?'+':''}${r.qty_difference}</td><td><span class=\"status-chip\">${htmlEscape(r.status_request)}</span></td><td>${htmlEscape(displayPerson(r.created_by))}</td><td>${htmlEscape(niceDate(r.created_at))}</td><td><button type=\"button\" data-open-cashier=\"${htmlEscape(r.id_request)}\" class=\"st-inline-action st-open-detail-action\" aria-label=\"Buka detail permintaan ${htmlEscape(r.id_request)}\">Detail</button></td></tr>`).join('')||'<tr><td colspan=\"6\" class=\"text-slate-500\">Belum ada permintaan untuk filter ini.</td></tr>';\n",
  " // Bind directly after rendering for reliable taps on mobile.\n",
  " tbody.querySelectorAll('button[data-open-cashier]').forEach(button=>{\n",
  "  button.addEventListener('click',event=>{\n",
  "   event.preventDefault();\n",
  "   const id=button.getAttribute('data-open-cashier');\n",
  "   if(id)v21OpenCashier(id,{scroll:true}).catch(error=>notice('Gagal membuka permintaan',error.message,'error'));\n",
  "  });\n",
  " });\n",
  "}\n",
  "\n",
  "async function v21OpenCashier(id,options={}){\n",
  " const key=String(id??'');\n",
  " const r=options.record||v21Cashier.find(x=>String(x.id_request)===key);\n",
  " if(!r){notice('Permintaan tidak ditemukan','Muat ulang daftar permintaan, lalu coba buka kembali.','warning');return;}\n",
  " v21SelectedCashier=String(r.id_request);\n",
  " const host=el('cashierDetail').parentElement;\n",
  " const {data,error}=await sb.from('stocktrace_cashier_logs').select('action,note,id_user,created_at').eq('id_request',r.id_request).order('created_at',{ascending:false}).limit(150);\n",
  " if(v21SelectedCashier!==key||el('cashierDetail').parentElement!==host||(options.caseId&&selectedCase?.id_kasus!==options.caseId))return;\n",
  " const history=error?'<p class=\"text-xs text-red-700\">Gagal membaca riwayat: '+htmlEscape(error.message)+'</p>':(data||[]).map(x=>`<div class=\"border-l-2 border-blue-300 pl-3 py-1 mb-3 text-xs\"><strong>${htmlEscape(x.action)}</strong><p>${htmlEscape(niceDate(x.created_at))} · ${htmlEscape(displayPerson(x.id_user))}</p><p class=\"whitespace-pre-wrap\">${htmlEscape(x.note)}</p></div>`).join('')||'<p class=\"text-xs\">Belum ada riwayat.</p>';\n",
  "  const canArchive=canManageCases()||(r.created_by===activeUser?.id&&r.status_request==='Diajukan');\n",
  "  const archiveAction=canArchive?`<button type=\"button\" class=\"st-archive-action\" data-archive-cashier=\"${htmlEscape(r.id_request)}\">Arsipkan permintaan</button>`:'';\n",
  " const management=canManageCases()&&openCorrectionStatuses.includes(r.status_request)?`<div class=\"border-t pt-3 space-y-2\"><h4 class=\"font-semibold text-sm\">Tindak lanjut Leader</h4><label class=\"st-field-label\" for=\"cashierStatus\">Ubah status monitoring</label><select id=\"cashierStatus\" class=\"st-field\">${cashierStatuses.map(s=>`<option ${s===r.status_request?'selected':''}>${htmlEscape(s)}</option>`).join('')}</select><label class=\"st-field-label\" for=\"cashierStatusNote\">Catatan wajib (minimal 8 karakter)</label><textarea id=\"cashierStatusNote\" class=\"st-field\" rows=\"3\" maxlength=\"2000\"></textarea><button type=\"button\" class=\"st-primary-btn\" data-save-cashier=\"${htmlEscape(r.id_request)}\">Simpan status & riwayat</button></div>`:'';\n",
  " el('cashierDetail').innerHTML=`<div class=\"st-detail-box space-y-3\"><div class=\"flex flex-wrap justify-between gap-2\"><h3 class=\"font-semibold\">${htmlEscape(r.id_request)} — ${htmlEscape(r.sku)}</h3>${host.id==='caseCorrectionDetail'?'':'<button type=\"button\" data-close-cashier=\"1\" class=\"st-inline-action\">Tutup</button>'}</div>\n",
  " <div class=\"text-xs grid grid-cols-1 md:grid-cols-2 gap-3\"><p>Nama: ${htmlEscape(r.product_name)}<br>Kasir: ${r.qty_system} · Fisik: ${r.qty_physical} · Selisih: ${r.qty_difference}</p><p>Laporan terkait: ${htmlEscape(r.id_kasus||'—')}<br>Penerimaan: ${htmlEscape(r.id_intake||'—')}<br>Status: ${htmlEscape(r.status_request)}</p></div>\n",
  " ${r.id_kasus&&host.id!=='caseCorrectionDetail'?`<button type=\"button\" class=\"st-secondary-btn\" data-correction-case=\"${htmlEscape(r.id_kasus)}\">Buka laporan</button>`:''}<p class=\"text-xs whitespace-pre-wrap\">Alasan: ${htmlEscape(r.reason)}</p><h4 class=\"font-semibold text-sm\">Riwayat permintaan</h4>${history}<div class=\"flex flex-wrap gap-2\">${archiveAction}</div>${management}</div>`;\n",
  " if(options.scroll)v21ScrollToDetail('cashierDetail');\n",
  "}\n",
  "const openCorrectionStatuses=['Diajukan','Diteruskan ke Kasir','Sedang Diproses'];\n",
  "async function findOpenCorrection(sku,caseId,intakeId){\n",
  " if(!caseId&&!intakeId)return null;\n",
  " for(const [column,id] of [['id_kasus',caseId],['id_intake',intakeId]]){\n",
  "  if(!id)continue;\n",
  "  const rows=await retailRead('stocktrace_cashier_requests','id_request,sku,status_request',q=>q.eq(column,id).is('deleted_at',null).in('status_request',openCorrectionStatuses).order('id_request'));\n",
  "  const match=rows.find(r=>String(r.sku).trim().toUpperCase()===sku.trim().toUpperCase());if(match)return match;\n",
  " }\n",
  " return null;\n",
  "}\n",
  "let caseSourceIntake=null;\n",
  "async function prepareStockCorrection(source){\n",
  " if(!activeUser||mustChangePassword)return;\n",
  " try{\n",
  "  const p=await retailFindCode(source.sku);if(!p)throw Error('Produk belum terdaftar.');\n",
  "  const existing=await retailRead('cases','id_kasus',q=>q.eq('source_intake_id',source.intake).eq('sku_produk',p.sku).is('deleted_at',null).neq('status_kasus','Selesai').order('created_at',{ascending:false}).order('id_kasus'));\n",
  "  if(existing.length){await loadCases({force:true});await openCase(existing[0].id_kasus);return;}\n",
  "  if((el('inputSKU').value.trim()||el('inputKronologi').value.trim()||el('inputFile').files.length)&&!window.confirm('Ganti pemeriksaan yang belum disimpan?'))return;\n",
  "  showView('form-laporan');el('formLaporanLengkap').reset();await retailApplyProduct(p,'case');\n",
  "  caseSourceIntake=source.intake;el('caseIntakeSource').textContent='Penerimaan: '+source.intake;el('caseIntakeSource').hidden=false;\n",
  "  el('inputSKU').readOnly=true;el('retailTopScan').disabled=true;el('inputPenyebab').value='Selisih Dokumen Penerimaan';el('inputSistem').focus();\n",
  " }catch(e){await notice('Pemeriksaan belum dibuka',e.message,'error');}\n",
  "}\n",
  "el('btnCaseCorrection').addEventListener('click',async()=>{\n",
  " const c=selectedCase,btn=el('btnCaseCorrection');if(!c||btn.disabled)return;btn.disabled=true;\n",
  " try{\n",
  "  const existing=await findOpenCorrection(c.sku_produk,c.id_kasus,null);\n",
  "  if(existing){await loadLinkedCorrection(c.id_kasus);return;}\n",
  "  if(c.status_kasus==='Selesai')return;\n",
  "  const reason=await retailAskReason('Ajukan koreksi stok kasir?');if(!reason)return;\n",
  "    const data=await retailRpc('stocktrace_request_cashier_update',{p_sku:c.sku_produk,p_product:c.nama_produk,p_system_qty:c.stok_sistem,p_counted_qty:c.stok_fisik,p_reason:reason,p_case_id:c.id_kasus,p_intake_id:null});\n",
  "  if(!data?.ok)throw Error('Koreksi belum dikonfirmasi.');\n",
  "  await loadCases({force:true});await openCase(c.id_kasus);await notice('Koreksi diajukan',data.id_request,'success');\n",
  " }catch(e){await notice('Koreksi belum disimpan',e.message,'error');}finally{btn.disabled=false;}\n",
  "});\n",
  "async function loadLinkedCorrection(id){\n",
  " const status=el('caseCorrectionStatus'),btn=el('btnCaseCorrection');status.textContent='';btn.disabled=true;\n",
  " try{\n",
  "  const rows=await retailRead('stocktrace_cashier_requests','*',q=>q.eq('id_kasus',id).is('deleted_at',null).order('created_at',{ascending:false}).order('id_request'));\n",
  "  if(selectedCase?.id_kasus!==id||!el('view-detail-kasus').classList.contains('block'))return;\n",
  "  const active=rows.find(x=>openCorrectionStatuses.includes(x.status_request)),confirmed=rows.find(x=>x.status_request==='Selesai (Dikonfirmasi)'),latest=active||confirmed||rows[0];\n",
  "  status.textContent=latest?'Koreksi kasir: '+latest.status_request+' · '+latest.id_request:'';\n",
  "  btn.textContent='Ajukan koreksi stok kasir';btn.hidden=!!active||!!confirmed||selectedCase.status_kasus==='Selesai';btn.disabled=false;\n",
  "  if(latest&&selectedCase?.id_kasus===id&&el('view-detail-kasus').classList.contains('block')&&el('caseCorrectionDetail').contains(el('cashierDetail')))await v21OpenCashier(latest.id_request,{caseId:id,record:latest});\n",
  " }catch(e){if(selectedCase?.id_kasus===id){status.textContent='Status koreksi tidak dapat dimuat: '+e.message;btn.hidden=true;}}\n",
  "}\n",
  "async function v21UpdateCashier(id){\n",
  " if(!canManageCases())return notice('Akses ditolak','Hanya Leader.','warning');\n",
  " const status=el('cashierStatus').value,note=el('cashierStatusNote').value.trim();\n",
  " if(!cashierStatuses.includes(status)||note.length<8)return notice('Catatan wajib','Isi minimal 8 karakter sebelum memperbarui status.','warning');\n",
  " const btn=el('cashierDetail').querySelector('[data-save-cashier]');btn.disabled=true;\n",
  " try{\n",
  "  const {data,error}=await sb.rpc('stocktrace_update_cashier_status',{p_request_id:id,p_status:status,p_note:note});\n",
  "  if(error)throw Error(error.message);if(!data?.ok)throw Error('Perubahan belum dikonfirmasi.');\n",
  "  if(el('view-detail-kasus').classList.contains('block')&&selectedCase){await loadCases({force:true});await openCase(selectedCase.id_kasus);}else{await Promise.all([loadCashier({force:true}),loadCases({force:true})]);await v21OpenCashier(id);}await notice('Status tersimpan','Status permintaan berhasil diperbarui.','success');\n",
  " }catch(e){await notice('Gagal menyimpan status',e.message,'error');}\n",
  " finally{btn.disabled=false;}\n",
  "}\n",
  "// Independent event wiring: all menu visibility remains controlled by app.js showView().\n",
  "el('btnAddIntakeRow').addEventListener('click',()=>{if(el('intakeItemsBody').rows.length>=150)return notice('Batas SKU','Maksimal 150 SKU per dokumen.','warning');v21Row();});\n",
  "el('intakeItemsBody').addEventListener('click',async e=>{const find=e.target.closest('[data-find-intake-sku]');if(find){await findIntakeSku(find);return;}if(e.target.closest('[data-remove-row]')){e.target.closest('tr').remove();if(!el('intakeItemsBody').rows.length)v21Row();}});\n",
  "el('intakeItemsBody').addEventListener('input',e=>{const row=e.target.closest('tr');if(row)v21UpdateRowDiff(row);});\n",
  "el('formIntake').addEventListener('submit',v21SaveIntake);\n",
  "el('btnRefreshIntakes').addEventListener('click',()=>loadIntakes({force:true}));\n",
  "el('btnExportIntake').addEventListener('click',async()=>{await Promise.all([loadIntakes({force:true}),loadCashier({force:true})]);v21Export();});\n",
  "el('intakeDetail').addEventListener('click',async e=>{\n",
  " const target=e.target.closest('button');if(!target)return;\n",
  " if(target.dataset.closeIntake){v21SelectedIntake=null;el('intakeDetail').replaceChildren();return;}\n",
  " if(target.dataset.downloadId){downloadClick(e);return;}\n",
  "  if(target.dataset.archiveIntake){archiveRecord('intake',target.dataset.archiveIntake);return;}\n",
  "  if(target.dataset.archiveRecord){archiveRecord(target.dataset.archiveRecord,target.dataset.archiveId);return;}\n",
  " if(target.dataset.intakeCorrection){const item=v21Items.find(x=>String(x.id_intake)===String(v21SelectedIntake)&&x.sku===target.dataset.intakeCorrection);if(item)await prepareStockCorrection({sku:item.sku,name:item.product_name,intake:String(item.id_intake)});return;}\n",
  " if(target.dataset.uploadIntake){const files=[...el('intakeDetailFiles').files];if(!files.length)return notice('Pilih bukti','Pilih berkas dahulu.','warning');target.disabled=true;\n",
  "  try{const evidenceType=el('intakeDetailEvidenceType').value;const r=await v21AttachFiles(files,target.dataset.uploadIntake,el('intakeDetailProgress'),evidenceType);await loadIntakes({force:true});await notice(r.errors.length?'Unggah sebagian':'Bukti tersimpan',`${r.count}/${files.length} bukti dicatat. ${r.errors.join('; ')}` ,r.errors.length?'warning':'success');}\n",
  "  catch(err){await notice('Unggah gagal',err.message,'error');}finally{target.disabled=false;}\n",
  " }\n",
  "});\n",
  "el('btnRefreshCashier').addEventListener('click',()=>loadCashier({force:true}));\n",
  "el('cashierFilter').addEventListener('change',v21RenderCashier);\n",
  "el('cashierDetail').addEventListener('click',async e=>{const t=e.target.closest('button');if(!t)return;if(t.dataset.correctionCase){await loadCases({force:true});await openCase(t.dataset.correctionCase);return;}if(t.dataset.closeCashier){v21SelectedCashier=null;el('cashierDetail').replaceChildren();}else if(t.dataset.saveCashier)v21UpdateCashier(t.dataset.saveCashier);else if(t.dataset.archiveCashier)archiveRecord('cashier_request',t.dataset.archiveCashier);});\n",
  "if(!el('intakeItemsBody').rows.length)v21Row();el('intakeDate').value=v21DateBalikpapan();\n",
  ";\n",
  "\n",
  "// --- mobile-nav.js ---\n",
  "/* StockTrace V2.1 mobile navigation.\n",
  " * Deliberately isolated from app.js authentication/session lifecycle.\n",
  " */\n",
  "(function () {\n",
  "  'use strict';\n",
  "\n",
  "  const sidebar = document.getElementById('appSidebar');\n",
  "  const toggle = document.getElementById('mobileNavToggle');\n",
  "  const backdrop = document.querySelector('.st-mobile-nav-backdrop');\n",
  "  const mobileQuery = window.matchMedia('(max-width: 767px)');\n",
  "\n",
  "  if (!sidebar || !toggle || !backdrop) return;\n",
  "\n",
  "  // app.js owns view logic. Wrap only the view switch so mobile starts each\n",
  "  // screen at its heading instead of retaining the previous screen's scroll.\n",
  "  const originalShowView = window.showView;\n",
  "  if (typeof originalShowView === 'function' && !originalShowView.__stMobileScrollReset) {\n",
  "    const showViewWithScrollReset = function () {\n",
  "      const result = originalShowView.apply(this, arguments);\n",
  "      if (mobileQuery.matches) {\n",
  "        const scroller = document.querySelector('.st-main > .flex-1.overflow-y-auto');\n",
  "        if (scroller) scroller.scrollTop = 0;\n",
  "      }\n",
  "      return result;\n",
  "    };\n",
  "    showViewWithScrollReset.__stMobileScrollReset = true;\n",
  "    window.showView = showViewWithScrollReset;\n",
  "  }\n",
  "\n",
  "  function setOpen(open, restoreFocus) {\n",
  "    const isMobile = mobileQuery.matches;\n",
  "    if (!isMobile) open = false;\n",
  "\n",
  "    document.body.classList.toggle('st-mobile-nav-open', Boolean(open));\n",
  "    sidebar.setAttribute('aria-hidden', String(isMobile && !open));\n",
  "    toggle.setAttribute('aria-expanded', String(Boolean(open)));\n",
  "    toggle.setAttribute('aria-label', open ? 'Tutup menu navigasi' : 'Buka menu navigasi');\n",
  "\n",
  "    const icon = toggle.querySelector('i');\n",
  "    if (icon) {\n",
  "      icon.classList.toggle('ph-list', !open);\n",
  "      icon.classList.toggle('ph-x', Boolean(open));\n",
  "    }\n",
  "\n",
  "    if (!open && restoreFocus && isMobile) {\n",
  "      toggle.focus({ preventScroll: true });\n",
  "    }\n",
  "  }\n",
  "\n",
  "  window.toggleMobileNav = function () {\n",
  "    if (!mobileQuery.matches) return;\n",
  "    setOpen(!document.body.classList.contains('st-mobile-nav-open'), false);\n",
  "  };\n",
  "\n",
  "  window.closeMobileNav = function (options) {\n",
  "    setOpen(false, Boolean(options && options.restoreFocus));\n",
  "  };\n",
  "\n",
  "  toggle.addEventListener('click', function (event) {\n",
  "    event.preventDefault();\n",
  "    window.toggleMobileNav();\n",
  "  });\n",
  "\n",
  "  backdrop.addEventListener('click', function (event) {\n",
  "    event.preventDefault();\n",
  "    window.closeMobileNav();\n",
  "  });\n",
  "\n",
  "  sidebar.addEventListener('click', function (event) {\n",
  "    const navButton = event.target.closest('[data-nav-view]');\n",
  "    if (navButton && mobileQuery.matches) {\n",
  "      window.closeMobileNav({ restoreFocus: true });\n",
  "    }\n",
  "  });\n",
  "\n",
  "  document.addEventListener('keydown', function (event) {\n",
  "    if (event.key === 'Escape' && document.body.classList.contains('st-mobile-nav-open')) {\n",
  "      window.closeMobileNav({ restoreFocus: true });\n",
  "    }\n",
  "  });\n",
  "\n",
  "  function syncViewport() {\n",
  "    if (mobileQuery.matches) {\n",
  "      setOpen(false, false);\n",
  "    } else {\n",
  "      document.body.classList.remove('st-mobile-nav-open');\n",
  "      sidebar.setAttribute('aria-hidden', 'false');\n",
  "      toggle.setAttribute('aria-expanded', 'false');\n",
  "      toggle.setAttribute('aria-label', 'Buka menu navigasi');\n",
  "      const icon = toggle.querySelector('i');\n",
  "      if (icon) {\n",
  "        icon.classList.add('ph-list');\n",
  "        icon.classList.remove('ph-x');\n",
  "      }\n",
  "    }\n",
  "  }\n",
  "\n",
  "  if (typeof mobileQuery.addEventListener === 'function') {\n",
  "    mobileQuery.addEventListener('change', syncViewport);\n",
  "  } else if (typeof mobileQuery.addListener === 'function') {\n",
  "    mobileQuery.addListener(syncViewport);\n",
  "  }\n",
  "\n",
  "  syncViewport();\n",
  "})();\n",
  ";\n",
  "\n",
  "// --- retail.js ---\n",
  "/* Product catalog, scan-assisted intake and transaction monitoring. */\n",
  "let retailProducts=[],retailCodes=[],retailCart=[],retailSales=[],retailQueue=[],retailSaleId=null;\n",
  "let retailScanTarget='',retailEditProduct=null,retailReturnItem=null,retailReturnId=null,retailCameraControls=null,retailCameraStream=null,retailCameraTrack=null,retailCameraCapabilities=null,retailCameraReader=null,retailNativeScanTimer=null,retailCameraGeneration=0,retailDecoderPromise=null,retailLookupBusy=false,retailLookupGeneration=0,retailLastCameraCode='',retailLastCameraAt=0,retailCameraCodePresent=false,retailCameraMissingSince=0,retailTorchEnabled=false;\n",
  "let retailReportGeneration=0,retailProductGeneration=0,retailQueueGeneration=0;\n",
  "const retailRp=n=>new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(n);\n",
  "const retailEscape=htmlEscape;\n",
  "const retailVal=id=>el(id).value.trim();\n",
  "const retailStatus=(id,msg)=>{el(id).textContent=msg||'';};\n",
  "const retailDay=()=>v21DateBalikpapan();\n",
  "const retailUUID=()=>crypto.randomUUID();\n",
  "function retailInt(value,min,max){const n=Number(value);if(String(value).trim()===''||!Number.isSafeInteger(n)||n<min||n>max)throw Error('Jumlah, harga atau diskon tidak valid.');return n;}\n",
  "async function retailRpc(name,args){if(!activeUser||mustChangePassword)throw Error('Masuk terlebih dahulu.');const {data,error}=await sb.rpc(name,args);if(error)throw Error(error.message);return data;}\n",
  "async function retailRead(table,columns='*',apply=q=>q){\n",
  " const rows=[];const page=500;for(let from=0;;from+=page){\n",
  "  const {data,error}=await apply(sb.from(table).select(columns)).range(from,from+page-1);\n",
  "  if(error)throw Error(error.message);rows.push(...(data||[]));if(!data||data.length<page)return rows;\n",
  "  if(rows.length>=20000)throw Error('Data melebihi batas 20.000 baris. Gunakan periode lebih pendek.');\n",
  " }\n",
  "}\n",
  "function reportScroller(){return document.querySelector('.st-main > .flex-1.overflow-y-auto');}\n",
  "function openSalesHistory(){\n",
  " if(el('view-reports').classList.contains('hidden'))return;\n",
  " const scroller=reportScroller();\n",
  " const state={scrollTop:scroller?.scrollTop||0};\n",
  " showView('sales',state);\n",
  " if(salesReportReturn!==state)return;\n",
  " requestAnimationFrame(()=>{if(salesReportReturn!==state||el('view-sales').classList.contains('hidden'))return;el('retailSalesHistoryTitle').scrollIntoView({block:'start'});el('retailBackToReports').focus({preventScroll:true});});\n",
  "}\n",
  "function returnToReports(){\n",
  " const state=salesReportReturn;\n",
  " if(!state||el('view-sales').classList.contains('hidden'))return;\n",
  " showView('reports');\n",
  " if(mustChangePassword)return;\n",
  " requestAnimationFrame(()=>{if(el('view-reports').classList.contains('hidden'))return;const scroller=reportScroller();if(scroller)scroller.scrollTop=state?.scrollTop??0;el(state?'reportSalesShortcut':'reportsTitle').focus({preventScroll:true});});\n",
  "}\n",
  "\n",
  "function retailLoadSellerOptions(){\n",
  " const select=el('retailSellerSelect');\n",
  " if(!select)return;\n",
  "\n",
  " const previous=select.value;\n",
  " select.replaceChildren(new Option('Pilih sales',''));\n",
  "\n",
  " retailSalesDirectory\n",
  "  .filter(s=>s.is_active===true&&String(s.nama_sales||'').trim())\n",
  "  .forEach(s=>{\n",
  "   select.add(new Option(s.nama_sales,String(s.id_sales)));\n",
  "  });\n",
  "\n",
  " select.value=[...select.options].some(o=>o.value===previous)\n",
  "  ?previous:'';\n",
  "\n",
  " if(select.options.length===1){\n",
  "  retailStatus(\n",
  "   'retailSaleStatus',\n",
  "   'Daftar sales aktif belum tersedia. Hubungi Leader untuk menambahkan sales.'\n",
  "  );\n",
  " }\n",
  "}\n",
  "\n",
  "function retailRenderSalesDirectory(){\n",
  " const host=el('retailSalesDirectoryRows');\n",
  " if(!host)return;\n",
  "\n",
  " host.replaceChildren();\n",
  "\n",
  " if(!retailSalesDirectory.length){\n",
  "  const empty=document.createElement('p');\n",
  "  empty.className='text-sm text-slate-500';\n",
  "  empty.textContent='Belum ada nama sales dalam direktori.';\n",
  "  host.append(empty);\n",
  "  return;\n",
  " }\n",
  "\n",
  " for(const salesperson of retailSalesDirectory){\n",
  "  const row=document.createElement('div');\n",
  "  row.className='flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3';\n",
  "\n",
  "  const info=document.createElement('div');\n",
  "  info.className='min-w-0';\n",
  "\n",
  "  const name=document.createElement('p');\n",
  "  name.className='font-medium break-words';\n",
  "  name.textContent=salesperson.nama_sales||'Nama belum diisi';\n",
  "\n",
  "  const status=document.createElement('p');\n",
  "  status.className='text-xs text-slate-500';\n",
  "  status.textContent=salesperson.is_active===true\n",
  "   ?'Aktif · dapat dipilih untuk transaksi'\n",
  "   :'Nonaktif · tidak muncul pada transaksi baru';\n",
  "\n",
  "  info.append(name,status);\n",
  "\n",
  "  const toggle=document.createElement('button');\n",
  "  toggle.type='button';\n",
  "  toggle.className='st-secondary-btn shrink-0';\n",
  "  toggle.textContent=salesperson.is_active===true\n",
  "   ?'Nonaktifkan'\n",
  "   :'Aktifkan';\n",
  "\n",
  "  toggle.dataset.salesToggle=String(salesperson.id_sales);\n",
  "  toggle.dataset.salesActive=String(salesperson.is_active===true);\n",
  "\n",
  "  row.append(info,toggle);\n",
  "  host.append(row);\n",
  " }\n",
  "}\n",
  "\n",
  "async function retailLoadSalesDirectory(){\n",
  " const data=await retailRpc('stocktrace_sales_directory',{});\n",
  " retailSalesDirectory=Array.isArray(data)?data:[];\n",
  " retailLoadSellerOptions();retailRenderSalesDirectory();\n",
  " return retailSalesDirectory;\n",
  "}\n",
  "function retailOpenSalesManager(){\n",
  " if(!canManageCases()||mustChangePassword){notice('Akses terbatas','Hanya Leader yang dapat mengelola direktori sales.','warning');return;}\n",
  " el('retailSalesManagerForm').reset();retailStatus('retailSalesManagerStatus','Memuat direktori sales...');\n",
  " el('retailSalesManagerDialog').showModal();\n",
  " retailLoadSalesDirectory().then(()=>retailStatus('retailSalesManagerStatus','')).catch(err=>retailStatus('retailSalesManagerStatus',err.message));\n",
  "}\n",
  "async function retailSaveSalesperson(e){\n",
  " e.preventDefault();if(!canManageCases()||mustChangePassword)return;\n",
  " const button=el('retailAddSalesperson'),name=retailVal('retailNewSalesName').trim();\n",
  " if(name.length<2||name.length>80){retailStatus('retailSalesManagerStatus','Nama sales harus terdiri dari 2–80 karakter.');return;}\n",
  " button.disabled=true;\n",
  " try{\n",
  "  const id=await retailRpc('st_add_salesperson',{p_name:name});\n",
  "  await retailLoadSalesDirectory();\n",
  "  if(id)el('retailSellerSelect').value=String(id);\n",
  "  el('retailNewSalesName').value='';\n",
  "  retailStatus('retailSalesManagerStatus',`Sales ${name} berhasil ditambahkan dan siap dipilih.`);\n",
  " }catch(err){retailStatus('retailSalesManagerStatus','Gagal menambahkan sales: '+err.message);}\n",
  " finally{button.disabled=false;}\n",
  "}\n",
  "async function retailToggleSalesperson(id,isActive,button){\n",
  " if(!canManageCases()||mustChangePassword)return;\n",
  " const nextActive=!isActive;\n",
  " const action=nextActive?'mengaktifkan':'menonaktifkan';\n",
  " if(!window.confirm(`Yakin ingin ${action} nama sales ini? Riwayat transaksi lama tidak akan dihapus.`))return;\n",
  " button.disabled=true;\n",
  " try{\n",
  "  await retailRpc('st_set_salesperson_active',{p_id:id,p_active:nextActive});\n",
  "  await retailLoadSalesDirectory();\n",
  "  retailStatus('retailSalesManagerStatus',nextActive?'Sales berhasil diaktifkan.':'Sales dinonaktifkan. Riwayat transaksi tetap tersimpan.');\n",
  " }catch(err){retailStatus('retailSalesManagerStatus','Gagal mengubah status sales: '+err.message);button.disabled=false;}\n",
  "}\n",
  "function retailView(view){\n",
  " if(!activeUser||mustChangePassword)return;\n",
  " if(view==='products'){\n",
  "  el('bulkOpen').hidden=!canManageCases();el('bulkExport').hidden=!canManageCases();\n",
  "  retailDetailGeneration++;retailSelectedProduct=null;el('retailProductDetail').hidden=true;retailBalances=new Map();retailLoadProducts();\n",
  "  el('retailBalancePanel').hidden=!canManageCases();\n",
  "  if(canManageCases()){el('retailOpeningDate').max=retailDay();if(!el('retailOpeningDate').value)el('retailOpeningDate').value=retailDay();retailLoadBalances();}\n",
  " }\n",
  " if(view==='sales'){el('retailSeller').textContent=el('displayUserName').textContent;el('retailManageSales').hidden=!canManageCases();retailLoadSalesDirectory().catch(err=>retailStatus('retailSaleStatus',err.message));el('retailReturnQueue').hidden=!canManageCases();el('retailSalesFilter').disabled=!canManageCases();retailRenderCart();retailLoadSales();if(canManageCases())retailLoadQueue();}\n",
  " if(view==='reports'){el('retailMovementPanel').hidden=!canManageCases();if(canManageCases()){if(!el('retailMovementMonth').value)el('retailMovementMonth').value=retailDay().slice(0,7);retailLoadMovement();}}\n",
  "}\n",
  "let retailBalances=new Map(),retailSelectedProduct=null,retailDetailGeneration=0;\n",
  "async function retailLoadProducts(){\n",
  " const gen=++retailProductGeneration;retailStatus('retailProductStatus','Memuat produk...');\n",
  " try{const [p,c]=await Promise.all([retailRead('st_products','*',q=>q.order('sku').order('id')),retailRead('st_product_codes','*',q=>q.order('code'))]);if(gen!==retailProductGeneration)return;retailProducts=p;retailCodes=c;retailRenderProducts();retailStatus('retailProductStatus',`${p.length} produk terdaftar.`);}\n",
  " catch(e){if(gen===retailProductGeneration){retailProducts=[];retailCodes=[];retailRenderProducts();retailStatus('retailProductStatus','Gagal memuat produk: '+e.message);}}\n",
  "}\n",
  "function retailRenderProducts(){\n",
  " const q=retailVal('retailProductSearch').toLowerCase(),h=retailEscape;\n",
  " const codeByProduct=new Map();retailCodes.forEach(c=>{const a=codeByProduct.get(c.product_id)||[];a.push(c.code);codeByProduct.set(c.product_id,a);});\n",
  "  el('retailProductRows').innerHTML=retailProducts.filter(p=>[p.sku,p.name,p.color,p.size,...(codeByProduct.get(p.id)||[])].join(' ').toLowerCase().includes(q)).map(p=>`<tr><td>${h(p.sku)}</td><td>${h(p.name)}</td><td>${h([p.color,p.size].filter(Boolean).join(' / '))}</td><td>${h(retailRp(p.price))}</td><td>${canManageCases()?h(retailBalances.get(p.sku)?.estimated_qty??'—'):'Lihat detail'}</td><td><button type=\"button\" class=\"st-secondary-btn\" data-product-detail=\"${h(p.id)}\">Detail</button></td></tr>`).join('')||'<tr><td colspan=\"6\">Belum ada produk.</td></tr>';\n",
  "\n",
  "}\n",
  "let retailRegistrationRow=null;\n",
  "function retailOpenProduct(product=null,code='',target='products'){\n",
  " retailRegistrationRow=null;\n",
  " retailEditProduct=product;retailScanTarget=target;el('retailProductForm').reset();el('retailEditSku').readOnly=!!product;\n",
  " el('retailProductTitle').textContent=product?'Ubah produk / tambah kode':'Daftarkan produk';\n",
  " el('retailProductHint').textContent=product?'SKU tidak dapat diubah. Kode tambahan akan terhubung ke produk ini.':code?'Kode belum terdaftar. Isi data dari label produk. Jika SKU sudah ada, minta Leader menambahkan kode.':'Isi informasi sesuai label barang.';\n",
  " for(const [field,v] of Object.entries({Sku:product?.sku,Name:product?.name,Color:product?.color,Size:product?.size,Price:product?.price,Code:code}))el('retailEdit'+field).value=v??'';\n",
  " retailStatus('retailEditStatus','');el('retailProductDialog').showModal();\n",
  "}\n",
  "async function retailSaveProduct(e){\n",
  " e.preventDefault();const btn=el('retailSaveProduct');btn.disabled=true;\n",
  " try{const args={p_name:retailVal('retailEditName'),p_color:retailVal('retailEditColor'),p_size:retailVal('retailEditSize'),p_price:retailInt(retailVal('retailEditPrice'),0,999999999),p_code:retailVal('retailEditCode')};\n",
  "  let id;if(retailEditProduct){await retailRpc('st_update_product',{p_id:retailEditProduct.id,...args});id=retailEditProduct.id;}else{id=await retailRpc('st_register_product',{p_sku:retailVal('retailEditSku'),...args});}\n",
  "  const target=retailScanTarget;const p={id,sku:retailVal('retailEditSku').toUpperCase(),name:args.p_name,color:args.p_color,size:args.p_size,price:args.p_price};\n",
  "  el('retailProductDialog').close();try{await retailApplyProduct(p,target);}catch(err){await notice('Produk tersimpan',err.message,'warning');}\n",
  " }catch(err){retailStatus('retailEditStatus',err.message);}finally{btn.disabled=false;}\n",
  "}\n",
  "async function retailFindCode(code){\n",
  " const {data:alias,error}=await sb.from('st_product_codes').select('product_id').eq('code',code).maybeSingle();if(error)throw Error(error.message);\n",
  " let query=sb.from('st_products').select('*');query=alias?query.eq('id',alias.product_id):query.eq('sku',code.toUpperCase());const r=await query.maybeSingle();if(r.error)throw Error(r.error.message);return r.data;\n",
  "}\n",
  "function retailOpenScan(target,manual=false){\n",
  " retailStopCamera();retailScanTarget=target;retailLookupGeneration++;retailLookupBusy=false;retailLastCameraCode='';retailLastCameraAt=0;retailCameraCodePresent=false;retailCameraMissingSince=0;\n",
  " el('retailScanForm').reset();el('retailCameraControls').classList.add('hidden');el('retailZoomWrap').hidden=true;el('retailCameraTorch').hidden=true;\n",
  " retailStatus('retailScanStatus',manual?'Ketik SKU atau kode produk.':'Gunakan kamera, scanner eksternal, atau ketik kode.');\n",
  " el('retailScanDialog').showModal();el('retailScanCode').focus();\n",
  "}\n",
  "async function retailSubmitScan(e){\n",
  " e?.preventDefault();if(retailLookupBusy)return;const code=retailVal('retailScanCode').trim();if(!code||code.length>512)return;\n",
  " retailLookupBusy=true;const target=retailScanTarget,gen=retailLookupGeneration,keepOpen=['intake','sales'].includes(target);\n",
  " if(!keepOpen)retailStopCamera();\n",
  " retailStatus('retailScanStatus','Mencari produk...');\n",
  " try{\n",
  "  const p=await retailFindCode(code);\n",
  "  if(gen!==retailLookupGeneration||!el('retailScanDialog').open)return;\n",
  "  if(p){\n",
  "   await retailApplyProduct(p,target);\n",
  "   if(keepOpen){\n",
  "    el('retailScanCode').value='';el('retailScanCode').focus();\n",
  "    retailStatus('retailScanStatus',`${p.sku} · ${p.name} ditambahkan. Arahkan kamera ke produk berikutnya.`);\n",
  "   }else el('retailScanDialog').close();\n",
  "  }else{\n",
  "   retailStopCamera();el('retailScanDialog').close();\n",
  "   if(['case','inventory','lookup','sales'].includes(target))return notice('Produk belum terdaftar','Daftarkan produk melalui penerimaan barang.','warning');\n",
  "   retailOpenProduct(null,code,target);\n",
  "  }\n",
  " }catch(err){\n",
  "  if(gen===retailLookupGeneration)retailStatus('retailScanStatus',err.message);\n",
  " }finally{if(gen===retailLookupGeneration)retailLookupBusy=false;}\n",
  "}\n",
  "function retailStopCamera(){\n",
  " retailCameraGeneration++;\n",
  " if(retailNativeScanTimer){clearTimeout(retailNativeScanTimer);retailNativeScanTimer=null;}\n",
  " try{retailCameraControls?.stop?.();}catch(_){}\n",
  " try{retailCameraReader?.reset?.();}catch(_){}\n",
  " retailCameraControls=null;retailCameraReader=null;\n",
  " const video=el('retailVideo'),stream=video.srcObject||retailCameraStream;\n",
  " stream?.getTracks().forEach(t=>t.stop());retailCameraStream=null;retailCameraTrack=null;retailCameraCapabilities=null;retailTorchEnabled=false;\n",
  " video.srcObject=null;video.hidden=true;retailCameraCodePresent=false;retailCameraMissingSince=0;el('retailCamera').textContent='Aktifkan kamera';\n",
  " el('retailCameraControls').classList.add('hidden');el('retailZoomWrap').hidden=true;el('retailCameraTorch').hidden=true;el('retailCameraTorch').textContent='Senter kamera';\n",
  "}\n",
  "function retailLoadDecoder(){\n",
  " if(window.ZXingBrowser?.BrowserMultiFormatReader)return Promise.resolve(window.ZXingBrowser);\n",
  " if(!retailDecoderPromise)retailDecoderPromise=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/umd/zxing-browser.min.js';script.onload=()=>window.ZXingBrowser?.BrowserMultiFormatReader?resolve(window.ZXingBrowser):reject(Error('Pemindai tidak tersedia.'));script.onerror=()=>{script.remove();reject(Error('Library pemindai gagal dimuat.'));};document.head.appendChild(script);}).catch(e=>{retailDecoderPromise=null;throw e;});return retailDecoderPromise;\n",
  "}\n",
  "function retailCameraMarkMissing(){\n",
  " if(!retailCameraCodePresent)return;\n",
  " if(!retailCameraMissingSince)retailCameraMissingSince=Date.now();\n",
  " if(Date.now()-retailCameraMissingSince>=850)retailCameraCodePresent=false;\n",
  "}\n",
  "function retailCameraAccept(code,gen){\n",
  " const value=String(code||'').trim();if(gen!==retailCameraGeneration||!el('retailScanDialog').open||!value||retailLookupBusy)return;\n",
  " if(value.length>512){retailStatus('retailScanStatus','Kode terlalu panjang. Ketik SKU secara manual.');return;}\n",
  " const now=Date.now();if(value===retailLastCameraCode&&retailCameraCodePresent)return;if(value===retailLastCameraCode&&now-retailLastCameraAt<2200)return;\n",
  " retailLastCameraCode=value;retailLastCameraAt=now;retailCameraCodePresent=true;retailCameraMissingSince=0;el('retailScanCode').value=value;retailSubmitScan();\n",
  "}\n",
  "function retailCameraTrackReady(track){\n",
  " retailCameraTrack=track||null;\n",
  " try{\n",
  "  retailCameraCapabilities=track?.getCapabilities?.()||null;\n",
  "  const zoom=retailCameraCapabilities?.zoom,zoomWrap=el('retailZoomWrap'),zoomInput=el('retailCameraZoom');\n",
  "  if(zoom&&Number(zoom.max)>Number(zoom.min)){\n",
  "   zoomWrap.hidden=false;zoomInput.min=String(zoom.min);zoomInput.max=String(zoom.max);zoomInput.step=String(zoom.step||0.1);zoomInput.value=String(Math.min(Number(zoom.max),Math.max(Number(zoom.min),Number(zoomInput.value)||Number(zoom.min))));\n",
  "  }else zoomWrap.hidden=true;\n",
  "  el('retailCameraTorch').hidden=!retailCameraCapabilities?.torch;\n",
  "  el('retailCameraControls').classList.toggle('hidden',zoomWrap.hidden&&!retailCameraCapabilities?.torch);\n",
  "  if(retailCameraCapabilities?.focusMode?.includes('continuous'))track.applyConstraints({advanced:[{focusMode:'continuous'}]}).catch(()=>{});\n",
  " }catch(_){el('retailCameraControls').classList.add('hidden');}\n",
  "}\n",
  "async function retailSetCameraZoom(value){\n",
  " const track=retailCameraTrack||el('retailVideo').srcObject?.getVideoTracks?.()[0];if(!track||!retailCameraCapabilities?.zoom)return;\n",
  " const zoom=Number(value);if(!Number.isFinite(zoom))return;\n",
  " try{await track.applyConstraints({advanced:[{zoom}]});}catch(e){retailStatus('retailScanStatus','Zoom tidak didukung kamera ini.');}\n",
  "}\n",
  "async function retailToggleTorch(){\n",
  " const track=retailCameraTrack||el('retailVideo').srcObject?.getVideoTracks?.()[0];if(!track||!retailCameraCapabilities?.torch)return;\n",
  " try{retailTorchEnabled=!retailTorchEnabled;await track.applyConstraints({advanced:[{torch:retailTorchEnabled}]});el('retailCameraTorch').textContent=retailTorchEnabled?'Matikan senter':'Nyalakan senter';}\n",
  " catch(_){retailTorchEnabled=false;retailStatus('retailScanStatus','Senter tidak dapat diaktifkan pada kamera ini.');}\n",
  "}\n",
  "async function retailStartCamera(){\n",
  " if(!el('retailScanDialog').open)return;\n",
  " if(!el('retailVideo').hidden){retailStopCamera();return;}\n",
  " if(!navigator.mediaDevices?.getUserMedia){retailStatus('retailScanStatus','Kamera tidak tersedia. Gunakan input manual.');return;}\n",
  " const gen=++retailCameraGeneration,video=el('retailVideo');video.hidden=false;el('retailCamera').textContent='Matikan kamera';retailStatus('retailScanStatus','Mengaktifkan kamera...');\n",
  " try{\n",
  "  const stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30,max:30}}});\n",
  "  if(gen!==retailCameraGeneration){stream.getTracks().forEach(t=>t.stop());return;}\n",
  "  retailCameraStream=stream;video.srcObject=stream;await video.play();retailCameraTrackReady(stream.getVideoTracks()[0]);\n",
  "  // Prefer the browser's native detector when available; it is generally faster on supported devices.\n",
  "  let nativeReady=false;\n",
  "  if(window.BarcodeDetector){\n",
  "   try{\n",
  "    const supported=typeof BarcodeDetector.getSupportedFormats==='function'?await BarcodeDetector.getSupportedFormats():[];\n",
  "    const wanted=['qr_code','ean_13','ean_8','code_128','code_39','upc_a','upc_e','itf','codabar'];\n",
  "    const formats=supported.length?wanted.filter(x=>supported.includes(x)):undefined;\n",
  "    const detector=new BarcodeDetector(formats?{formats}:undefined);\n",
  "    if(!formats||formats.length){\n",
  "     nativeReady=true;\n",
  "     const tick=async()=>{\n",
  "      if(gen!==retailCameraGeneration||video.hidden)return;\n",
  "      try{const codes=await detector.detect(video);if(codes.length)retailCameraAccept(codes[0].rawValue,gen);else retailCameraMarkMissing();}catch(_){retailCameraMarkMissing();}\n",
  "      if(gen===retailCameraGeneration)retailNativeScanTimer=setTimeout(tick,90);\n",
  "     };\n",
  "     tick();\n",
  "    }\n",
  "   }catch(_){nativeReady=false;}\n",
  "  }\n",
  "  if(!nativeReady){\n",
  "   const lib=await retailLoadDecoder();if(gen!==retailCameraGeneration)return;\n",
  "   const reader=new lib.BrowserMultiFormatReader();retailCameraReader=reader;\n",
  "   const controls=await reader.decodeFromVideoElement(video,(result,error)=>{if(result)retailCameraAccept(result.getText(),gen);else if(error)retailCameraMarkMissing();});\n",
  "   if(gen!==retailCameraGeneration){controls?.stop?.();return;}retailCameraControls=controls;\n",
  "  }\n",
  "  if(gen===retailCameraGeneration)retailStatus('retailScanStatus',['intake','sales'].includes(retailScanTarget)?'Pemindaian berulang aktif. Produk masuk ke daftar tanpa menutup kamera.':'Arahkan kamera ke barcode atau QR Code.');\n",
  " }catch(e){\n",
  "  if(gen===retailCameraGeneration){retailStopCamera();retailStatus('retailScanStatus','Kamera tidak dapat dipakai: '+e.message+'. Gunakan input manual.');}\n",
  " }\n",
  "}\n",
  "async function retailApplyProduct(p,target){\n",
  " if(target==='lookup'){if(!activeUser||mustChangePassword)throw Error('Sesi tidak tersedia.');showView('products');target='inventory';}\n",
  " if(target==='intake-from-master'){if(mustChangePassword||!activeUser)throw Error('Sesi tidak tersedia.');showView('intake');target='intake-register';}\n",
  " if(target==='inventory'){el('retailProductSearch').value=p.sku;await retailLoadProducts();await retailOpenDetail(p);return;}\n",
  " if(target==='case'){\n",
  "  const sku=el('inputSKU'),name=el('inputNama');\n",
  "  if(sku.value.trim().toUpperCase()!==p.sku.toUpperCase()){el('inputSistem').value='';el('inputFisik').value='';}\n",
  "  sku.value=p.sku;name.value=p.name;retailPreviewDifference();await showCaseEstimate(p.sku);return;\n",
  " }\n",
  " if(target==='intake'||target==='intake-register'){\n",
  "  const rows=[...el('intakeItemsBody').rows],get=(r,f)=>r.querySelector(`[data-field=\"${f}\"]`);let row=rows.find(r=>get(r,'sku').value.trim().toUpperCase()===p.sku.toUpperCase());\n",
  "  if(target==='intake-register'&&retailRegistrationRow?.isConnected){if(row&&row!==retailRegistrationRow)throw Error('SKU sudah ada dalam penerimaan. Gunakan baris yang sudah ada.');row=retailRegistrationRow;get(row,'sku').value=p.sku;get(row,'product_name').value=p.name;retailRegistrationRow=null;}\n",
  "  if(!row){row=rows.find(r=>!get(r,'sku').value.trim()&&!get(r,'product_name').value.trim()&&['qty_document','qty_received','qty_rejected'].every(f=>Number(get(r,f).value)===0)&&!get(r,'reject_reason').value.trim());if(!row){if(rows.length>=150)throw Error('Maksimal 150 SKU per penerimaan.');row=v21Row();}get(row,'sku').value=p.sku;get(row,'product_name').value=p.name;}\n",
  "  const input=get(row,'qty_received');if(target==='intake')input.value=retailInt(input.value,0,999999998)+1;v21UpdateRowDiff(row);input.focus();\n",
  " }else if(target==='sales'){\n",
  "  const item=retailCart.find(x=>x.id===p.id);if(item){if(item.qty>=9999)throw Error('Maksimal 9.999 unit per item.');item.qty++;}else{if(retailCart.length>=150)throw Error('Maksimal 150 SKU per transaksi.');retailCart.push({...p,qty:1,unit_price:Number(p.price),discount:0});}retailRenderCart();\n",
  " }else{el('retailProductSearch').value=p.sku;await retailLoadProducts();if(retailSelectedProduct?.id===p.id)await retailOpenDetail(p);}\n",
  "}\n",
  "function retailCartTotals(cart){return cart.reduce((a,i)=>{a.qty+=i.qty;a.gross+=i.qty*i.unit_price;a.discount+=i.discount;return a;},{qty:0,gross:0,discount:0});}\n",
  "function retailRenderCart(){\n",
  " const h=retailEscape;el('retailCartRows').innerHTML=retailCart.map((p,i)=>`<tr><td>${h(p.sku)}<br>${h(p.name)} ${h(p.color)} ${h(p.size)}</td><td><input aria-label=\"Jumlah\" type=\"number\" class=\"st-field\" min=\"1\" max=\"9999\" step=\"1\" data-cart-index=\"${i}\" data-cart-field=\"qty\" value=\"${p.qty}\" required></td><td><input aria-label=\"Harga satuan\" type=\"number\" class=\"st-field\" min=\"0\" max=\"999999999\" step=\"1\" data-cart-index=\"${i}\" data-cart-field=\"unit_price\" value=\"${p.unit_price}\" required></td><td><input aria-label=\"Diskon total item\" type=\"number\" class=\"st-field\" min=\"0\" step=\"1\" data-cart-index=\"${i}\" data-cart-field=\"discount\" value=\"${p.discount}\" required></td><td data-cart-subtotal=\"${i}\">${h(retailRp(p.qty*p.unit_price-p.discount))}</td><td><button type=\"button\" data-cart-remove=\"${i}\">Hapus</button></td></tr>`).join('')||'<tr><td colspan=\"6\">Belum ada barang.</td></tr>';retailRefreshCartTotal();\n",
  "}\n",
  "function retailRefreshCartTotal(){const t=retailCartTotals(retailCart);el('retailCartTotal').textContent=retailRp(t.gross-t.discount);}\n",
  "function retailCartInput(e){const inp=e.target.closest('[data-cart-field]');if(!inp)return;const i=Number(inp.dataset.cartIndex),item=retailCart[i];if(!item)return;const field=inp.dataset.cartField;try{item[field]=retailInt(inp.value,field==='qty'?1:0,field==='qty'?9999:field==='unit_price'?999999999:9999999999999);inp.setCustomValidity('');}catch(err){inp.setCustomValidity(err.message);return;}const row=inp.closest('tr');const discount=row.querySelector('[data-cart-field=\"discount\"]');discount.setCustomValidity(item.discount>item.qty*item.unit_price?'Diskon melebihi nilai barang.':'');row.querySelector('[data-cart-subtotal]').textContent=retailRp(item.qty*item.unit_price-item.discount);retailRefreshCartTotal();}\n",
  "async function retailSaveSale(e){\n",
  " e.preventDefault();const btn=el('retailSaveSale');if(btn.disabled)return;if(!retailCart.length){retailStatus('retailSaleStatus','Tambahkan barang dahulu.');return;}\n",
  " const sellerId=retailVal('retailSellerSelect');if(!sellerId){retailStatus('retailSaleStatus','Pilih sales yang menangani transaksi.');el('retailSellerSelect').focus();return;}\n",
  " btn.disabled=true;const form=el('retailSaleForm'),controls=[...form.querySelectorAll('input,select,button')].filter(c=>c!==btn&&!c.disabled);controls.forEach(c=>c.disabled=true);\n",
  " try{\n",
  "  const posReceipt=retailVal('retailReceipt');if(posReceipt.length>100)throw Error('Nomor struk POS maksimal 100 karakter.');let receipt;\n",
  "  const items=retailCart.map(i=>({product_id:i.id,qty:retailInt(i.qty,1,9999),unit_price:retailInt(i.unit_price,0,999999999),discount:retailInt(i.discount,0,i.qty*i.unit_price)}));\n",
  "  // Keep the same transaction ID after a network interruption; seller identity is part of the retry fingerprint.\n",
  "  retailSaleId=retailSaleId||retailUUID();const id=retailSaleId;\n",
  "  let existing=await sb.from('st_sales').select('id,receipt,pos_receipt,seller,created_by,st_sale_items(product_id,qty,unit_price,discount)').eq('id',id).maybeSingle();if(existing.error)throw Error(existing.error.message);\n",
  "  if(existing.data){\n",
  "   const saved=existing.data.st_sale_items||[];\n",
  "   if(String(existing.data.pos_receipt??'')!==posReceipt||String(existing.data.seller)!==sellerId||String(existing.data.created_by)!==String(activeUser.id)||saved.length!==items.length||!items.every(i=>saved.some(x=>x.product_id===i.product_id&&Number(x.qty)===i.qty&&Number(x.unit_price)===i.unit_price&&Number(x.discount)===i.discount)))\n",
  "    throw Error('Transaksi sebelumnya sudah tersimpan dengan sales atau rincian berbeda. Periksa riwayat dan muat ulang halaman.');\n",
  "   receipt=existing.data.receipt;\n",
  "  }else receipt=await retailRpc('st_record_sale_auto',{p_id:id,p_items:items,p_seller:sellerId,p_pos_receipt:posReceipt||null});\n",
  "  if(typeof receipt!=='string'||!receipt.trim())throw Error('Nomor transaksi belum terkonfirmasi. Periksa riwayat sebelum mencoba lagi.');\n",
  "  const sellerName=retailSalesDirectory.find(u=>String(u.id_sales)===sellerId)?.nama_sales||'sales terpilih';\n",
  "  retailCart=[];retailSaleId=null;el('retailReceipt').value='';retailRenderCart();retailStatus('retailSaleStatus',`Penjualan ${receipt} untuk ${sellerName} tersimpan.`);await retailLoadSales();\n",
  " }catch(err){retailStatus('retailSaleStatus','Gagal menyimpan: '+err.message);}\n",
  " finally{btn.disabled=false;controls.forEach(c=>c.disabled=false);}\n",
  "}\n",
  "function retailMonthRange(month){if(!/^\\d{4}-(0[1-9]|1[0-2])$/.test(month))throw Error('Pilih bulan transaksi.');const [y,m]=month.split('-').map(Number);const next=m===12?`${y+1}-01`:`${y}-${String(m+1).padStart(2,'0')}`;return [new Date(`${month}-01T00:00:00+08:00`).toISOString(),new Date(`${next}-01T00:00:00+08:00`).toISOString()];}\n",
  "async function retailLoadSales(){\n",
  " const gen=++retailReportGeneration;if(!el('retailMonth').value)el('retailMonth').value=retailDay().slice(0,7);retailStatus('retailReportStatus','Memuat penjualan...');el('retailExport').disabled=true;\n",
  " try{const [from,to]=retailMonthRange(retailVal('retailMonth'));const sales=await retailRead('st_sales','*,st_sale_items(*,st_returns(*))',q=>q.gte('created_at',from).lt('created_at',to).order('created_at',{ascending:false}).order('id'));\n",
  "  if(gen!==retailReportGeneration)return;retailSales=sales;const filter=el('retailSalesFilter'),old=filter.value;filter.replaceChildren(new Option('Semua',''));if(canManageCases()){const names=new Map(sales.map(s=>[s.seller,s.seller_name]));[...names].sort((a,b)=>a[1].localeCompare(b[1])).forEach(([id,name])=>filter.add(new Option(name,id)));}filter.value=[...filter.options].some(o=>o.value===old)?old:'';retailRenderReport();retailStatus('retailReportStatus',`${sales.length} transaksi dalam periode (termasuk batal).`);el('retailExport').disabled=false;\n",
  " }catch(e){if(gen!==retailReportGeneration)return;retailSales=[];retailRenderReport();retailStatus('retailReportStatus','Gagal memuat penjualan: '+e.message);}\n",
  "}\n",
  "function retailItemTotals(i){const approved=(i.st_returns||[]).filter(r=>r.status==='approved');const pending=(i.st_returns||[]).filter(r=>r.status==='pending').reduce((a,r)=>a+Number(r.qty),0);const returned=approved.reduce((a,r)=>a+Number(r.qty),0),refund=approved.reduce((a,r)=>a+Number(r.refund),0),gross=Number(i.qty)*Number(i.unit_price),discount=Number(i.discount);return {qty:Number(i.qty),returned,pending,gross,discount,refund,net:gross-discount-refund};}\n",
  "const retailEmptyTotals=()=>({transactions:0,qty:0,returned:0,gross:0,discount:0,refund:0,net:0});\n",
  "function retailSummarize(sales){const groups=new Map(),total=retailEmptyTotals();for(const s of sales){if(s.voided_at)continue;let g=groups.get(s.seller);if(!g){g={id:s.seller,name:s.seller_name,...retailEmptyTotals()};groups.set(s.seller,g);}g.transactions++;total.transactions++;for(const i of s.st_sale_items||[]){const v=retailItemTotals(i);for(const k of ['qty','returned','gross','discount','refund','net']){g[k]+=v[k];total[k]+=v[k];}}}return {groups:[...groups.values()].sort((a,b)=>b.net-a.net),total};}\n",
  "function retailFilteredSales(){const id=retailVal('retailSalesFilter'),q=retailVal('retailReceiptSearch').toLowerCase();return retailSales.filter(s=>(!id||s.seller===id)&&(!q||String(s.receipt).toLowerCase().includes(q)||String(s.pos_receipt??'').toLowerCase().includes(q)||(s.st_sale_items||[]).some(i=>String(i.sku).toLowerCase().includes(q))));}\n",
  "function retailRenderReport(){\n",
  " const h=retailEscape,sales=retailFilteredSales(),{groups,total}=retailSummarize(sales);\n",
  " el('retailKpis').innerHTML=[['Transaksi',total.transactions],['Barang terjual setelah retur',total.qty-total.returned],['Omzet bersih',retailRp(total.net)]].map(([k,v])=>`<div><small>${h(k)}</small><strong>${h(v)}</strong></div>`).join('');\n",
  " el('retailSalesSummary').innerHTML=groups.map(g=>`<tr><td>${h(g.name)}</td><td>${g.transactions}</td><td>${g.qty}</td><td>${g.returned}</td><td>${h(retailRp(g.gross))}</td><td>${h(retailRp(g.discount))}</td><td>${h(retailRp(g.refund))}</td><td>${h(retailRp(g.net))}</td></tr>`).join('')||'<tr><td colspan=\"8\">Belum ada transaksi aktif.</td></tr>';\n",
  " el('retailHistory').innerHTML=sales.flatMap(s=>(s.st_sale_items||[]).map((i,index)=>{const t=retailItemTotals(i);const returns=(i.st_returns||[]).map(r=>`${r.qty} pcs · ${h({pending:'Menunggu',approved:'Disetujui',rejected:'Ditolak'}[r.status]||r.status)} · ${h(({layak:\"Layak jual\",reject:\"Reject\"})[r.condition]||r.condition)} · ${h(({refund:\"Pengembalian dana\",exchange:\"Tukar barang\"})[r.kind]||r.kind)} · ${h(r.reason)}`).join('<br>');return `<tr><td>${h(s.receipt)}${s.pos_receipt?`<br><small>POS: ${h(s.pos_receipt)}</small>`:''}<br>${h(niceDate(s.created_at))}${s.voided_at?'<br><strong>Batal</strong>':''}</td><td>${h(s.seller_name)}</td><td>${h(i.sku)}<br>${h(i.name)} ${h(i.color)} ${h(i.size)}</td><td>${t.qty}</td><td>${h(retailRp(i.unit_price))}<br>Diskon ${h(retailRp(t.discount))}</td><td>${returns||'—'}</td><td>${s.voided_at?'—':h(retailRp(t.net))}</td><td>${!s.voided_at&&t.qty-t.returned-t.pending>0?`<button type=\"button\" data-return-item=\"${h(i.id)}\">Ajukan retur</button>`:''}${!s.voided_at&&index===0&&canManageCases()?`<br><button type=\"button\" data-void-sale=\"${h(s.id)}\">Batalkan</button>`:''}</td></tr>`;})).join('')||'<tr><td colspan=\"8\">Belum ada penjualan.</td></tr>';\n",
  "}\n",
  "function retailExport(){const sales=retailFilteredSales(),{groups}=retailSummarize(sales);const summary=[['Sales','Transaksi','Jumlah terjual','Jumlah retur','Jumlah setelah retur','Omzet kotor','Diskon','Nilai retur','Omzet bersih'],...groups.map(g=>[g.name,g.transactions,g.qty,g.returned,g.qty-g.returned,g.gross,g.discount,g.refund,g.net])];const detail=[['No transaksi / referensi lama','Struk POS (opsional)','Waktu WITA','Sales','SKU','Produk','Warna','Ukuran','Jumlah','Harga satuan','Diskon','Jumlah retur','Nilai retur','Omzet bersih','Status'],...sales.flatMap(s=>(s.st_sale_items||[]).map(i=>{const t=retailItemTotals(i);return [s.receipt,s.pos_receipt??'',niceDate(s.created_at),s.seller_name,i.sku,i.name,i.color,i.size,t.qty,Number(i.unit_price),t.discount,t.returned,t.refund,s.voided_at?0:t.net,s.voided_at?'Batal':'Aktif'];}))];const returns=[['No transaksi / referensi lama','Struk POS (opsional)','Sales awal','SKU','Jumlah','Kondisi','Jenis','Alasan','Status','Nilai retur','Waktu permintaan','Waktu keputusan','Catatan keputusan'],...sales.flatMap(s=>(s.st_sale_items||[]).flatMap(i=>(i.st_returns||[]).map(r=>[s.receipt,s.pos_receipt??'',s.seller_name,i.sku,r.qty,r.condition,r.kind,r.reason,r.status,Number(r.refund),niceDate(r.created_at),r.decided_at?niceDate(r.decided_at):'',r.decision_note||''])))];StockTraceXlsx.save([{name:'Rekap Sales',report:true,rows:summary},{name:'Detail Item',report:true,rows:detail},{name:'Retur',report:true,rows:returns}],`StockTrace_Penjualan_${retailVal('retailMonth')}.xlsx`);}\n",
  "function retailOpenReturn(id){const i=retailSales.flatMap(s=>s.st_sale_items||[]).find(x=>x.id===id);if(!i)return;const t=retailItemTotals(i);retailReturnItem=i;retailReturnId=retailUUID();el('retailReturnForm').reset();el('retailReturnItem').textContent=`${i.sku} – ${i.name} | Batas jumlah retur ${t.qty-t.returned-t.pending}`;el('retailReturnQty').max=t.qty-t.returned-t.pending;el('retailReturnQty').value=1;retailStatus('retailReturnStatus','');el('retailReturnDialog').showModal();}\n",
  "async function retailSaveReturn(e){e.preventDefault();const btn=el('retailSaveReturn');btn.disabled=true;try{const payload={p_id:retailReturnId,p_item:retailReturnItem.id,p_qty:retailInt(retailVal('retailReturnQty'),1,Number(el('retailReturnQty').max)),p_condition:retailVal('retailReturnCondition'),p_kind:retailVal('retailReturnKind'),p_reason:retailVal('retailReturnReason')};const existing=await sb.from('st_returns').select('id,item_id,qty,condition,kind,reason').eq('id',retailReturnId).maybeSingle();if(existing.error)throw Error(existing.error.message);if(existing.data){if(existing.data.item_id!==payload.p_item||Number(existing.data.qty)!==payload.p_qty||existing.data.condition!==payload.p_condition||existing.data.kind!==payload.p_kind||existing.data.reason!==payload.p_reason)throw Error('Retur sebelumnya telah tersimpan. Periksa riwayat.');}else await retailRpc('st_request_return',payload);el('retailReturnDialog').close();await retailLoadSales();if(canManageCases())retailLoadQueue();await notice('Retur diajukan','Menunggu persetujuan Leader.','success');}catch(err){retailStatus('retailReturnStatus',err.message);}finally{btn.disabled=false;}}\n",
  "async function retailLoadQueue(){if(!canManageCases())return;const gen=++retailQueueGeneration;retailStatus('retailQueueStatus','Memuat retur...');try{const rows=await retailRead('st_returns','*,st_sale_items(sku,name,st_sales(receipt,seller_name))',q=>q.eq('status','pending').order('created_at').order('id'));if(gen!==retailQueueGeneration)return;retailQueue=rows;const h=retailEscape;el('retailQueueRows').innerHTML=rows.map(r=>`<div class=\"border rounded-lg p-3 mb-2\"><strong>${h(r.st_sale_items?.st_sales?.receipt)} – ${h(r.st_sale_items?.st_sales?.seller_name)}</strong><p>${h(r.st_sale_items?.sku)} ${h(r.st_sale_items?.name)} · ${r.qty} pcs · ${h(({layak:\"Layak jual\",reject:\"Reject\"})[r.condition]||r.condition)} · ${h(({refund:\"Pengembalian dana\",exchange:\"Tukar barang\"})[r.kind]||r.kind)}</p><p>${h(r.reason)}</p><div class=\"st-retail-actions\"><button type=\"button\" class=\"st-primary-btn\" data-return-approve=\"${h(r.id)}\">Setujui</button><button type=\"button\" class=\"st-secondary-btn\" data-return-reject=\"${h(r.id)}\">Tolak</button></div></div>`).join('')||'Tidak ada retur yang menunggu persetujuan.';retailStatus('retailQueueStatus','');}catch(e){if(gen===retailQueueGeneration){el('retailQueueRows').replaceChildren();retailStatus('retailQueueStatus',e.message);}}}\n",
  "async function retailAskReason(title){if(window.Swal?.fire){const r=await Swal.fire({title,input:'textarea',inputLabel:'Alasan / catatan (8–1000 karakter)',showCancelButton:true,confirmButtonText:'Lanjutkan',cancelButtonText:'Batal',confirmButtonColor:'#1e293b',inputValidator:v=>v.trim().length<8||v.trim().length>1000?'Isi 8–1000 karakter.':undefined});return r.isConfirmed?r.value.trim():null;}const s=window.prompt(title+' (min. 8 karakter)');return s&&s.trim().length>=8&&s.trim().length<=1000?s.trim():null;}\n",
  "async function retailDecision(id,approve){const note=await retailAskReason(approve?'Setujui retur?':'Tolak retur?');if(!note)return;try{await retailRpc('st_decide_return',{p_id:id,p_approve:approve,p_note:note});await Promise.all([retailLoadSales(),retailLoadQueue()]);}catch(e){await notice('Retur gagal',e.message,'error');}}\n",
  "async function retailVoid(id){const reason=await retailAskReason('Batalkan transaksi?');if(!reason)return;try{await retailRpc('st_void_sale',{p_id:id,p_reason:reason});await retailLoadSales();}catch(e){await notice('Pembatalan gagal',e.message,'error');}}\n",
  "function retailBind(id,event,fn){el(id).addEventListener(event,fn);}\n",
  "function retailTopScanTarget(view){return view==='intake'?'intake':view==='sales'?'sales':view==='form-laporan'?'case':view==='products'?'inventory':'lookup';}\n",
  "function retailTopScan(){\n",
  " if(!activeUser||mustChangePassword||el('retailTopScan').disabled)return;\n",
  " const view=['intake','sales','form-laporan','products'].find(v=>!el('view-'+v).classList.contains('hidden'));\n",
  " if(view==='form-laporan'&&el('inputSKU').readOnly)return;\n",
  " const target=retailTopScanTarget(view);retailOpenScan(target);retailStartCamera();\n",
  "}\n",
  "retailBind('retailTopScan','click',retailTopScan);retailBind('retailSaleManual','click',()=>retailOpenScan('sales',true));retailBind('retailNewIntakeProduct','click',()=>retailOpenProduct(null,'','intake-register'));retailBind('retailProductRefresh','click',()=>{retailLoadProducts();if(canManageCases())retailLoadBalances();});retailBind('retailProductSearch','input',retailRenderProducts);\n",
  "retailBind('retailScanForm','submit',retailSubmitScan);retailBind('retailCamera','click',retailStartCamera);retailBind('retailCameraZoom','input',e=>retailSetCameraZoom(e.target.value));retailBind('retailCameraTorch','click',retailToggleTorch);retailBind('retailCloseScan','click',()=>el('retailScanDialog').close());retailBind('retailScanDialog','close',retailStopCamera);retailBind('retailScanDialog','cancel',retailStopCamera);window.addEventListener('pagehide',retailStopCamera);document.addEventListener('visibilitychange',()=>{if(document.hidden)retailStopCamera();});\n",
  "retailBind('retailProductForm','submit',retailSaveProduct);retailBind('retailCloseProduct','click',()=>el('retailProductDialog').close());\n",
  "retailBind('retailProductRows','click',e=>{const b=e.target.closest('[data-product-detail]');if(b){const p=retailProducts.find(x=>x.id===b.dataset.productDetail);if(p)retailOpenDetail(p);}});\n",
  "retailBind('retailCartRows','input',retailCartInput);retailBind('retailCartRows','click',e=>{const b=e.target.closest('[data-cart-remove]');if(b){retailCart.splice(Number(b.dataset.cartRemove),1);retailRenderCart();}});retailBind('retailSaleForm','submit',retailSaveSale);\n",
  "retailBind('retailManageSales','click',retailOpenSalesManager);retailBind('retailSalesManagerForm','submit',retailSaveSalesperson);retailBind('retailCloseSalesManager','click',()=>el('retailSalesManagerDialog').close());retailBind('retailSalesDirectoryRows','click',e=>{const b=e.target.closest('button[data-sales-toggle]');if(b)retailToggleSalesperson(b.dataset.salesToggle,b.dataset.salesActive==='true',b);});\n",
  "retailBind('retailMonth','change',retailLoadSales);retailBind('retailSalesFilter','change',retailRenderReport);retailBind('retailReceiptSearch','input',retailRenderReport);retailBind('retailSalesRefresh','click',retailLoadSales);retailBind('retailExport','click',retailExport);retailBind('retailHistory','click',e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.returnItem)retailOpenReturn(b.dataset.returnItem);if(b.dataset.voidSale&&canManageCases())retailVoid(b.dataset.voidSale);});\n",
  "retailBind('retailReturnForm','submit',retailSaveReturn);retailBind('retailCloseReturn','click',()=>el('retailReturnDialog').close());retailBind('retailQueueRefresh','click',retailLoadQueue);retailBind('retailQueueRows','click',e=>{const b=e.target.closest('button');if(!b||!canManageCases())return;if(b.dataset.returnApprove)retailDecision(b.dataset.returnApprove,true);if(b.dataset.returnReject)retailDecision(b.dataset.returnReject,false);});\n",
  "\n",
  "let retailMovementGeneration=0;\n",
  "async function retailLoadMovement(){\n",
  " const gen=++retailMovementGeneration;retailStatus('retailMovementStatus','Memuat pergerakan...');el('retailMovementRows').replaceChildren();\n",
  " try{const rows=await retailRpc('st_monthly_movements',{p_month:retailVal('retailMovementMonth')+'-01'});if(gen!==retailMovementGeneration)return;el('retailMovementRows').innerHTML=(rows||[]).map(r=>`<tr><td>${retailEscape(r.sku)}<br>${retailEscape(r.name)}</td>${['received','intake_reject','sold','returned_good','returned_reject','movement'].map(k=>`<td>${retailEscape(r[k])}</td>`).join('')}</tr>`).join('')||'<tr><td colspan=\"7\">Belum ada pergerakan.</td></tr>';retailStatus('retailMovementStatus','');}catch(e){if(gen===retailMovementGeneration)retailStatus('retailMovementStatus',e.message);}\n",
  "}\n",
  "\n",
  "let retailBalanceGeneration=0;\n",
  "async function retailLoadBalances(){\n",
  " if(!canManageCases())return;\n",
  " const gen=++retailBalanceGeneration;retailStatus('retailBalanceStatus','Memuat estimasi stok...');\n",
  " try{const rows=await retailRpc('st_estimated_balances',{});if(gen!==retailBalanceGeneration)return;const h=retailEscape;\n",
  " retailBalances=new Map((rows||[]).map(r=>[r.sku,r]));retailRenderProducts();if(retailSelectedProduct)retailRenderDetailBalance(retailSelectedProduct);\n",
  "\n",
  " retailStatus('retailBalanceStatus',(rows||[]).some(r=>r.estimated_qty!=null&&Number(r.estimated_qty)<0)?'Ada estimasi stok negatif. Periksa kembali.':'');\n",
  " }catch(e){if(gen===retailBalanceGeneration){retailBalances=new Map();retailRenderProducts();retailStatus('retailBalanceStatus',e.message);retailStatus('retailProductStatus','Estimasi stok belum tersedia: '+e.message);}}\n",
  "}\n",
  "async function retailSaveOpening(e){\n",
  " e.preventDefault();if(!canManageCases())return;const btn=el('retailOpeningSave');btn.disabled=true;\n",
  " try{const date=retailVal('retailOpeningDate');if(!date||date>retailDay())throw Error('Tanggal tidak valid.');\n",
  " const qty=retailInt(retailVal('retailOpeningQty'),0,999999999),sku=retailVal('retailOpeningSku'),note=retailVal('retailOpeningNote');\n",
  " if(!sku||note.length<8)throw Error('Isi SKU dan catatan verifikasi.');\n",
  " const confirmed=window.Swal?.fire? (await Swal.fire({title:'Simpan stok awal?',text:`${sku}: ${qty} pcs pada awal hari ${date}. Pastikan jumlah sesuai stok fisik sebelum transaksi.`,showCancelButton:true,confirmButtonText:'Simpan',cancelButtonText:'Batal',confirmButtonColor:'#1e293b'})).isConfirmed:window.confirm(`Simpan stok awal ${sku}: ${qty} pcs pada ${date}?`);\n",
  " if(!confirmed)return;await retailRpc('st_verify_opening',{p_sku:sku,p_on:date,p_qty:qty,p_note:note});el('retailOpeningForm').reset();el('retailOpeningDetails').open=false;el('retailOpeningSku').value=sku;el('retailOpeningDate').value=retailDay();await retailLoadBalances();await notice('Stok awal tersimpan','Stok awal berhasil diperbarui.','success');\n",
  " }catch(err){retailStatus('retailBalanceStatus',err.message);}finally{btn.disabled=false;}\n",
  "}\n",
  "retailBind('retailMovementMonth','change',retailLoadMovement);retailBind('retailMovementRefresh','click',retailLoadMovement);\n",
  "retailBind('retailOpeningForm','submit',retailSaveOpening);\n",
  "retailBind('retailBalanceRefresh','click',retailLoadBalances);\n",
  ";\n",
  "\n",
  "// Stock inspection uses the official cashier count entered by the user. The estimate stays separate.\n",
  "let caseEstimateGeneration=0;\n",
  "async function showCaseEstimate(sku){\n",
  " const gen=++caseEstimateGeneration, node=el('caseEstimate');node.textContent='';if(!sku)return;\n",
  " try{const data=await retailRpc('st_stock_for_sku',{p_sku:sku});if(gen!==caseEstimateGeneration||el('inputSKU').value.trim().toUpperCase()!==sku.toUpperCase())return;\n",
  " node.textContent=data?.estimated_qty==null?'Stok awal belum ditetapkan.':'Estimasi stok: '+data.estimated_qty+' pcs';\n",
  " }catch(e){if(gen===caseEstimateGeneration)node.textContent='Estimasi tidak tersedia.';}\n",
  "}\n",
  "retailBind('inputSKU','input',()=>{caseEstimateGeneration++;el('caseEstimate').textContent='';el('inputNama').value='';el('inputSistem').value='';el('inputFisik').value='';retailPreviewDifference();});\n",
  "retailBind('formLaporanLengkap','reset',()=>{caseEstimateGeneration++;el('caseEstimate').textContent='';caseSourceIntake=null;el('caseIntakeSource').hidden=true;el('caseIntakeSource').textContent='';el('inputSKU').readOnly=false;el('retailTopScan').disabled=false;});\n",
  "for(const [skuId,nameId,target] of [['inputSKU','inputNama','case']]){\n",
  " retailBind(skuId,'change',async()=>{const code=el(skuId).value.trim();if(!code)return;\n",
  " try{const p=await retailFindCode(code);if(el(skuId).value.trim()!==code)return;if(!p){el(nameId).value='';return;}el(skuId).value=p.sku;el(nameId).value=p.name;if(target==='case')await showCaseEstimate(p.sku);}catch(e){await notice('Pencarian produk gagal',e.message,'error');}});\n",
  "}\n",
  "// A single product context links transactions, reports and opening balances.\n",
  "function retailRenderDetailBalance(p){\n",
  " const b=retailBalances.get(p.sku);if(!b)return;\n",
  " el('retailDetailStock').textContent=b.estimated_qty==null?'Stok awal belum ditetapkan.':'Estimasi stok: '+b.estimated_qty+' pcs';\n",
  " const values=[['Stok awal',b.opening_qty],['Diterima',b.received],['Terjual',b.sold],['Retur layak',b.returned_good]];\n",
  " el('retailDetailKpis').innerHTML=values.map(([label,n])=>`<div><small>${retailEscape(label)}</small><strong>${retailEscape(n??'—')}</strong></div>`).join('');\n",
  "}\n",
  "async function retailOpenDetail(p){\n",
  " if(retailSelectedProduct?.id!==p.id&&el('retailOpeningDetails').open&&(el('retailOpeningQty').value||el('retailOpeningNote').value)&&!window.confirm('Ganti stok awal yang belum disimpan?'))return;\n",
  " const gen=++retailDetailGeneration;retailSelectedProduct=p;const node=el('retailProductDetail');node.hidden=false;\n",
  " el('retailDetailTitle').textContent=[p.name,p.color,p.size,p.sku].filter(Boolean).join(' · ');\n",
  " el('retailDetailStock').textContent='Memuat estimasi stok...';el('retailDetailKpis').replaceChildren();el('retailDetailCases').textContent='Memuat laporan...';\n",
  " el('retailDetailEdit').hidden=!canManageCases();el('retailBalancePanel').hidden=!canManageCases();\n",
  " el('retailOpeningForm').reset();el('retailOpeningDetails').open=false;el('retailOpeningSku').value=p.sku;el('retailOpeningDate').value=retailDay();el('retailDetailHistory').open=false;el('retailDetailHistory').hidden=!canManageCases();el('retailDetailHistoryRows').replaceChildren();\n",
  " if(canManageCases())retailRenderDetailBalance(p);\n",
  " const current=()=>gen===retailDetailGeneration&&retailSelectedProduct?.id===p.id;\n",
  " const stock=retailRpc('st_stock_for_sku',{p_sku:p.sku}).then(b=>{if(current())el('retailDetailStock').textContent=b?.estimated_qty==null?'Stok awal belum ditetapkan.':'Estimasi stok: '+b.estimated_qty+' pcs';}).catch(e=>{if(current())el('retailDetailStock').textContent='Estimasi belum tersedia: '+e.message;});\n",
  " const cases=retailRead('cases','id_kasus,status_kasus,selisih,created_at',q=>q.eq('sku_produk',p.sku).is('deleted_at',null).order('created_at',{ascending:false}).order('id_kasus')).then(rows=>{if(current())el('retailDetailCases').innerHTML=rows.map(r=>`<div class=\"st-detail-report\"><button type=\"button\" class=\"st-secondary-btn\" data-product-case=\"${retailEscape(r.id_kasus)}\">${retailEscape(r.id_kasus)}</button><span>${retailEscape(r.status_kasus)} · Selisih ${retailEscape(r.selisih)}</span></div>`).join('')||'Belum ada laporan.';}).catch(e=>{if(current())el('retailDetailCases').textContent='Gagal membaca laporan: '+e.message;});\n",
  " node.scrollIntoView({block:'start'});await Promise.all([stock,cases]);\n",
  "}\n",
  "async function retailInspectProduct(p){\n",
  " if(!p||mustChangePassword||!activeUser)return;\n",
  " if((el('inputSKU').value.trim()||el('inputKronologi').value.trim()||el('inputFile').files.length)&&!window.confirm('Ganti pemeriksaan yang belum disimpan?'))return;\n",
  " showView('form-laporan');el('formLaporanLengkap').reset();await retailApplyProduct(p,'case');el('inputSistem').focus();\n",
  "}\n",
  "retailBind('retailDetailClose','click',()=>{retailDetailGeneration++;retailSelectedProduct=null;el('retailProductDetail').hidden=true;});\n",
  "retailBind('retailDetailCheck','click',()=>retailInspectProduct(retailSelectedProduct));\n",
  "retailBind('retailDetailReceive','click',async()=>{const p=retailSelectedProduct;if(p)try{await retailApplyProduct(p,'intake-from-master');}catch(e){await notice('Penerimaan belum diisi',e.message,'warning');}});\n",
  "retailBind('retailDetailSell','click',async()=>{const p=retailSelectedProduct;if(p)try{showView('sales');await retailApplyProduct(p,'sales');}catch(e){await notice('Penjualan belum diisi',e.message,'warning');}});\n",
  "retailBind('retailDetailEdit','click',()=>{if(retailSelectedProduct&&canManageCases())retailOpenProduct(retailSelectedProduct);});\n",
  "retailBind('retailDetailCases','click',e=>{const b=e.target.closest('[data-product-case]');if(b)openCase(b.dataset.productCase);});\n",
  "\n",
  "function retailPreviewDifference(){\n",
  " const sys=v21Int(el('inputSistem')),fis=v21Int(el('inputFisik')),known=sys!==null&&fis!==null,match=known&&sys===fis;\n",
  " el('caseDifferencePreview').textContent=known?(match?'Stok sesuai. Tidak perlu laporan.':'Selisih: '+(fis-sys)+' pcs'):'';\n",
  " el('caseEvidenceFields').hidden=match;el('inputKronologi').required=!match;el('inputFile').required=!match;\n",
  " el('btnSubmitLaporan').textContent=match?'Selesai pemeriksaan':'Kirim Laporan';\n",
  "}\n",
  "for(const id of ['inputSistem','inputFisik'])retailBind(id,'input',retailPreviewDifference);\n",
  "retailBind('formLaporanLengkap','reset',()=>queueMicrotask(retailPreviewDifference));\n",
  "\n",
  "// Ledger reads are lazy and Leader-only; no extra queries for scanning or Staff sales.\n",
  "async function retailLoadProductHistory(p){\n",
  " if(!p||!canManageCases())return;const gen=retailDetailGeneration,cur=()=>gen===retailDetailGeneration&&retailSelectedProduct?.id===p.id;\n",
  " retailStatus('retailDetailHistoryStatus','Memuat riwayat...');\n",
  " try{\n",
  " const [intake,sales]=await Promise.all([\n",
  "  retailRead('stocktrace_intake_items','id_item,id_intake,qty_accepted,qty_rejected,stocktrace_intakes(document_no,received_on,deleted_at)',q=>q.eq('sku',p.sku).is('deleted_at',null).order('id_item')),\n",
  "  retailRead('st_sale_items','id,qty,st_sales(receipt,created_at,voided_at),st_returns(id,qty,status,condition,decided_at)',q=>q.eq('product_id',p.id).order('id'))\n",
  " ]);if(!cur())return;\n",
  " const records=[];\n",
  " for(const i of intake){const h=i.stocktrace_intakes;if(!h||h.deleted_at)continue;records.push([h.received_on,'Penerimaan',`+${i.qty_accepted} layak; ${i.qty_rejected||0} reject`,h.document_no||i.id_intake]);}\n",
  " for(const i of sales){const h=i.st_sales;if(!h||h.voided_at)continue;records.push([h.created_at,'Penjualan',`−${i.qty}`,h.receipt]);for(const r of i.st_returns||[])if(r.status==='approved')records.push([r.decided_at,'Retur',r.condition==='layak'?`+${r.qty}`:`${r.qty} reject`,h.receipt]);}\n",
  " records.sort((a,b)=>String(b[0]).localeCompare(String(a[0])));el('retailDetailHistoryRows').innerHTML=records.map(r=>`<tr><td>${retailEscape(String(r[0]||'').length===10?r[0]:niceDate(r[0]))}</td><td>${retailEscape(r[1])}</td><td>${retailEscape(r[2])}</td><td>${retailEscape(r[3])}</td></tr>`).join('')||'<tr><td colspan=\"4\">Belum ada transaksi.</td></tr>';retailStatus('retailDetailHistoryStatus','');\n",
  " }catch(e){if(cur())retailStatus('retailDetailHistoryStatus','Gagal membaca riwayat: '+e.message);}\n",
  "}\n",
  "retailBind('retailDetailHistory','toggle',()=>{if(el('retailDetailHistory').open)retailLoadProductHistory(retailSelectedProduct);});\n",
  "\n",
  "// --- bulk-import.js ---\n",
  "/* Local parsing, no file upload to third party. Server independently validates every row. */\n",
  "const BULK_FILE_BYTES=100*1024*1024, BULK_MAX_ROWS=20000, BULK_BATCH_ROWS=500, BULK_XML_BYTES=128*1024*1024, BULK_TOTAL_XML_BYTES=256*1024*1024;\n",
  "const bulkFields={products:[['sku','SKU',true,['sku','kode barang','kode produk','item code','product code']],['name','Nama produk',false,['nama produk','nama barang','produk','name','product name','item name']],['color','Warna',false,['warna','color','colour']],['size','Ukuran',false,['ukuran','size']],['price','Harga jual',false,['harga','harga jual','price','harga jual rp']],['barcode','Barcode / kode 1',false,['barcode','ean','upc','kode 1','code 1']],['qr','QR Code / kode 2',false,['qr','qr code','qrcode','kode 2','code 2']]],opening:[['sku','SKU',true,['sku','kode barang','kode produk','item code','product code']],['qty','Stok awal',true,['stok awal','saldo awal','qty','jumlah','stock','quantity']]]};\n",
  "const bulkNorm=s=>String(s??'').toLowerCase().trim().replace(/[_-]+/g,' ').replace(/\\s+/g,' ');\n",
  "function bulkCsvParse(text,delimiter){\n",
  " const rows=[];let row=[],cell='',quoted=false,after=false;\n",
  " const push=()=>{row.push({text:cell,type:'text'});cell='';after=false;if(row.length>100)throw Error('Maksimal 100 kolom.');};\n",
  " const end=()=>{push();row.sourceRow=rows.length+1;rows.push(row);row=[];if(rows.length>BULK_MAX_ROWS+2)throw Error('Maksimal 20.000 baris data per file.');};\n",
  " text=text.replace(/^\\uFEFF/,'');\n",
  " for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='\"'){if(text[i+1]==='\"'){cell+='\"';i++;}else{quoted=false;after=true;}}else cell+=c;continue;}\n",
  "  if(c===delimiter){push();continue;}if(c==='\\r'||c==='\\n'){if(c==='\\r'&&text[i+1]==='\\n')i++;end();continue;}if(after)throw Error('Format kutip CSV tidak valid.');if(c==='\"'){if(cell!=='')throw Error('Format kutip CSV tidak valid.');quoted=true;}else cell+=c;\n",
  " }if(quoted)throw Error('Kutip CSV belum ditutup.');if(cell!==''||row.length||after)end();return rows;\n",
  "}\n",
  "function bulkReadCsv(text){\n",
  " // Inspect only the header first; do not allocate three copies of a large CSV.\n",
  " const counts={',':0,';':0,'\\t':0};let quoted=false;\n",
  " for(let i=0;i<text.length;i++){const c=text[i];if(c==='\"'){if(quoted&&text[i+1]==='\"')i++;else quoted=!quoted;}else if(!quoted){if(c==='\\r'||c==='\\n')break;if(c in counts)counts[c]++;}}\n",
  " const d=Object.keys(counts).sort((a,b)=>counts[b]-counts[a])[0];\n",
  " if(!counts[d])throw Error('CSV tidak valid. Gunakan CSV UTF-8 dengan judul kolom.');\n",
  " return [{name:'CSV',rows:bulkCsvParse(text,d)}];\n",
  "}\n",
  "function bulkZip(bytes){\n",
  " if(bytes.length<22||bytes.length>BULK_FILE_BYTES)throw Error('Ukuran XLSX tidak valid.');\n",
  " const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),u16=p=>v.getUint16(p,true),u32=p=>v.getUint32(p,true);let e=bytes.length-22;\n",
  " for(;e>=Math.max(0,bytes.length-65557);e--)if(u32(e)===0x06054b50&&e+22+u16(e+20)===bytes.length)break;\n",
  " if(e<0||u32(e)!==0x06054b50||u16(e+4)||u16(e+6)||u16(e+8)!==u16(e+10))throw Error('XLSX tidak valid.');\n",
  " const count=u16(e+10),entries=new Map();let p=u32(e+16);if(count>1000||p+u32(e+12)>e)throw Error('Struktur XLSX terlalu besar.');\n",
  " const decoder=new TextDecoder('utf-8',{fatal:true});let total=0;\n",
  " for(let i=0;i<count;i++){if(p+46>e||u32(p)!==0x02014b50)throw Error('ZIP XLSX tidak valid.');const flags=u16(p+8),method=u16(p+10),packed=u32(p+20),size=u32(p+24),n=u16(p+28),extra=u16(p+30),comment=u16(p+32),off=u32(p+42);if(p+46+n+extra+comment>e)throw Error('ZIP XLSX terpotong.');const name=decoder.decode(bytes.subarray(p+46,p+46+n));p+=46+n+extra+comment;if(entries.has(name)||flags&1||![0,8].includes(method)||size>512*1024*1024||(total+=size)>1024*1024*1024)throw Error('XLSX terenkripsi atau terlalu besar.');entries.set(name,{off,method,packed,size});}\n",
  " let consumed=0;const readEntries=new Set();\n",
  " return async name=>{const entry=entries.get(name);if(!entry)return null;const {off,method,packed,size}=entry;if(size>BULK_XML_BYTES||consumed+(readEntries.has(name)?0:size)>BULK_TOTAL_XML_BYTES)throw Error('Isi Excel terlalu besar untuk dibaca. Simpan sebagai CSV atau pecah file.');if(off+30>bytes.length||u32(off)!==0x04034b50)throw Error('Header XLSX tidak valid.');const start=off+30+u16(off+26)+u16(off+28);if(start+packed>bytes.length)throw Error('Data XLSX terpotong.');const input=bytes.subarray(start,start+packed);let out;\n",
  " if(method===0)out=input;else{if(typeof DecompressionStream==='undefined')throw Error('Browser tidak mendukung XLSX. Gunakan CSV.');const reader=new Blob([input]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(),parts=[];let length=0;try{while(true){const x=await reader.read();if(x.done)break;length+=x.value.length;if(length>size||length>BULK_XML_BYTES)throw Error('Ukuran XLSX tidak valid.');parts.push(x.value);}}finally{await reader.cancel().catch(()=>{});}out=new Uint8Array(length);let pos=0;for(const part of parts){out.set(part,pos);pos+=part.length;}}\n",
  " if(out.length!==size)throw Error('Ukuran XLSX tidak valid.');if(!readEntries.has(name)){consumed+=size;readEntries.add(name);}return decoder.decode(out);};\n",
  "}\n",
  "function bulkXml(text){if(!text||/<!DOCTYPE|<!ENTITY/i.test(text))throw Error('XML XLSX tidak valid.');const doc=new DOMParser().parseFromString(text,'application/xml');if(doc.getElementsByTagName('parsererror').length)throw Error('XML XLSX rusak.');return doc;}\n",
  "const bulkNodes=(node,name)=>Array.from(node.getElementsByTagNameNS('*',name));\n",
  "const bulkText=node=>bulkNodes(node,'t').map(n=>n.textContent).join('');\n",
  "async function bulkReadXlsx(bytes){\n",
  " const get=bulkZip(bytes),book=bulkXml(await get('xl/workbook.xml')),rels=bulkXml(await get('xl/_rels/workbook.xml.rels')),shared=await get('xl/sharedStrings.xml');\n",
  " const strings=shared?bulkNodes(bulkXml(shared),'si').map(bulkText):[];\n",
  " const targets=new Map(bulkNodes(rels,'Relationship').filter(n=>n.getAttribute('TargetMode')!=='External'&&n.getAttribute('Type')?.endsWith('/worksheet')).map(n=>[n.getAttribute('Id'),n.getAttribute('Target')]));\n",
  " const sheets=[];for(const s of bulkNodes(book,'sheet')){if(s.getAttribute('state')&&s.getAttribute('state')!=='visible')continue;const id=s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id')||s.getAttribute('r:id'),target=targets.get(id);if(!target)continue;const name=target.startsWith('/')?target.slice(1):'xl/'+target;if(!/^xl\\/worksheets\\/[A-Za-z0-9_.-]+\\.xml$/.test(name))throw Error('Lokasi worksheet tidak didukung.');sheets.push({name:s.getAttribute('name'),path:name});}\n",
  " if(!sheets.length||sheets.length>30)throw Error('Worksheet tidak tersedia atau terlalu banyak.');\n",
  " // Load the chosen sheet only, not every sheet in the workbook.\n",
  " return sheets.map(s=>({name:s.name,read:async()=>{const doc=bulkXml(await get(s.path)),rows=[];let last=0;for(const row of bulkNodes(doc,'row')){const rn=Number(row.getAttribute('r')||last+1);if(!Number.isInteger(rn)||rn<=last||rn>1000000)throw Error('Nomor baris Excel tidak valid.');last=rn;const cells=[];for(const c of bulkNodes(row,'c')){const ref=c.getAttribute('r')||'',m=/^([A-Z]+)(\\d+)$/.exec(ref);if(!m||Number(m[2])!==rn)throw Error('Referensi sel tidak valid.');let col=0;for(const a of m[1])col=col*26+a.charCodeAt(0)-64;if(col>100)throw Error('Maksimal 100 kolom.');const t=c.getAttribute('t')||'n',val=bulkNodes(c,'v')[0]?.textContent??'';let text=val,type=t==='n'?'number':'text';if(bulkNodes(c,'f').length||['e','b','d'].includes(t)){type='unsupported';text=val||'[rumus]';}else if(t==='s'){if(!/^\\d+$/.test(val)||strings[Number(val)]===undefined)throw Error('Shared string XLSX tidak valid.');text=strings[Number(val)];}else if(t==='inlineStr'){text=bulkText(c);}else if(t!=='n'&&t!=='str')type='unsupported';cells[col-1]={text,type};}if(cells.some(c=>c&&(c.text!==''||c.type==='unsupported'))){cells.sourceRow=rn;rows.push(cells);if(rows.length>BULK_MAX_ROWS+1)throw Error('Maksimal 20.000 baris data per lembar.');}}return rows;}}));\n",
  "}\n",
  "function bulkMapRows(rows,kind,mapping){\n",
  " if(!rows.length)throw Error('File kosong.');const fields=bulkFields[kind],selected=fields.map(([k,,required])=>{const idx=mapping[k];if(required&&idx===undefined)throw Error('Cocokkan kolom wajib.');return [k,idx];});const ids=selected.filter(x=>x[1]!==undefined).map(x=>x[1]);if(new Set(ids).size!==ids.length)throw Error('Satu kolom tidak boleh dipakai dua kali.');const data=[],source=[];\n",
  " rows.slice(1).forEach((row,i)=>{if(!row.some(c=>c&&(c.text.trim()!==''||c.type==='unsupported')))return;const item={};for(const [k,idx] of selected){if(idx===undefined)continue;const cell=row[idx];if(!cell)continue;const text=cell.text.trim();if(cell.type==='unsupported')throw Error(`Baris ${row.sourceRow||i+2}: rumus atau tipe sel tidak didukung.`);if(['sku','barcode','qr'].includes(k)&&text&&cell.type!=='text')throw Error(`Baris ${row.sourceRow||i+2}: ${k} harus teks di Excel, bukan angka. Periksa nol di depan.`);if(['price','qty'].includes(k)&&text&&!/^\\d{1,9}$/.test(text))throw Error(`Baris ${row.sourceRow||i+2}: ${k} harus bilangan bulat tanpa pemisah.`);item[k]=text;}data.push(item);source.push(row.sourceRow||i+2);});if(!data.length||data.length>BULK_MAX_ROWS)throw Error('Diperlukan 1–20.000 baris data.');return {data,source};\n",
  "}\n",
  "function bulkMappedBatch(rows,kind,mapping,batch){\n",
  " const {data,source}=bulkMapRows(rows,kind,mapping),skus=new Map(),codes=new Map();\n",
  " for(let i=0;i<data.length;i++){const sku=(data[i].sku||'').toUpperCase();if(!sku)throw Error(`Baris ${source[i]}: SKU kosong.`);if(skus.has(sku))throw Error(`Baris ${source[i]}: SKU berulang dalam file.`);skus.set(sku,i);}\n",
  " if(kind==='products')for(let i=0;i<data.length;i++)for(const code of [data[i].barcode,data[i].qr].filter(Boolean)){if((codes.has(code)&&codes.get(code)!==i)||(skus.has(code.toUpperCase())&&skus.get(code.toUpperCase())!==i))throw Error(`Baris ${source[i]}: kode bertabrakan dengan SKU lain dalam file.`);codes.set(code,i);}\n",
  " if(!Number.isInteger(batch)||batch<0||batch*BULK_BATCH_ROWS>=data.length)throw Error('Pilih bagian data yang valid.');\n",
  " const start=batch*BULK_BATCH_ROWS;return {data:data.slice(start,start+BULK_BATCH_ROWS),source:source.slice(start,start+BULK_BATCH_ROWS)};\n",
  "}\n",
  "let bulkSheets=[],bulkRows=[],bulkPrepared=null,bulkBusy=false;\n",
  "function bulkInvalidate(){bulkPrepared=null;el('bulkCommit').disabled=true;el('bulkResults').replaceChildren();el('bulkSummary').textContent='';}\n",
  "function bulkLock(busy){bulkBusy=busy;for(const x of el('bulkDialog').querySelectorAll('input,select,textarea,button'))x.disabled=busy;el('bulkSheet').disabled=busy||bulkSheets.length<2;el('bulkBatch').disabled=busy||bulkRows.length<=BULK_BATCH_ROWS+1;el('bulkValidate').disabled=busy||bulkRows.length<2;el('bulkCommit').disabled=busy||!bulkPrepared||bulkPrepared.result.invalid>0||bulkPrepared.result.added+bulkPrepared.result.updated===0;}\n",
  "function bulkBuildMapping(){bulkInvalidate();const kind=el('bulkKind').value,heads=bulkRows[0]||[];el('bulkOpeningOptions').hidden=kind!=='opening';el('bulkModeWrap').hidden=kind!=='products';el('bulkMap').replaceChildren();for(const [k,label,required,aliases] of bulkFields[kind]){const wrap=document.createElement('div'),lab=document.createElement('label'),sel=document.createElement('select');sel.id='bulkCol_'+k;sel.className='st-field';lab.htmlFor=sel.id;lab.textContent=label+(required?' *':'');sel.append(new Option('— Tidak digunakan —',''));for(let i=0;i<heads.length;i++){const text=heads[i]?.text?.trim();if(!text)continue;sel.append(new Option(`${i+1}. ${text}`,String(i)));}const matched=heads.findIndex(c=>c&&aliases.includes(bulkNorm(c.text)));if(matched>=0)sel.value=String(matched);sel.addEventListener('change',bulkInvalidate);wrap.append(lab,sel);el('bulkMap').append(wrap);} }\n",
  "function bulkResetSelection(){bulkRows=[];el('bulkMap').replaceChildren();el('bulkBatch').replaceChildren();el('bulkBatchWrap').hidden=true;bulkInvalidate();}\n",
  "function bulkResetFile(){bulkSheets=[];bulkResetSelection();el('bulkSheet').replaceChildren(new Option('Pilih file terlebih dahulu',''));el('bulkSheetWrap').hidden=true;bulkLock(false);}\n",
  "async function bulkSelectSheet(){bulkResetSelection();const sheet=bulkSheets[Number(el('bulkSheet').value)];if(!sheet)return;const rows=sheet.rows||await sheet.read();const filtered=rows.filter(r=>r.some(c=>c&&(c.text.trim()!==''||c.type==='unsupported')));if(filtered.length<2||filtered.length>BULK_MAX_ROWS+1)throw Error('Isi judul kolom dan 1–20.000 baris data.');bulkRows=filtered;const count=bulkRows.length-1;el('bulkBatch').replaceChildren();for(let i=0;i<Math.ceil(count/BULK_BATCH_ROWS);i++)el('bulkBatch').append(new Option(`${i+1}. Data ${i*BULK_BATCH_ROWS+1}–${Math.min((i+1)*BULK_BATCH_ROWS,count)}`,String(i)));el('bulkBatchWrap').hidden=count<=BULK_BATCH_ROWS;bulkBuildMapping();retailStatus('bulkStatus',`${sheet.name}: ${count} baris siap dicocokkan.${count>BULK_BATCH_ROWS?' Pilih bagian dan simpan satu per satu.':''}`);}\n",
  "async function bulkLoadFile(){if(bulkBusy)return;const f=el('bulkFile').files[0];bulkResetFile();if(!f){retailStatus('bulkStatus','Pilih file terlebih dahulu.');return;}bulkLock(true);retailStatus('bulkStatus','Membaca file…');try{if(!f.size||f.size>BULK_FILE_BYTES)throw Error('Pilih file berisi data, maksimal 100 MB (100 MiB).');if(/\\.xlsx$/i.test(f.name))bulkSheets=await bulkReadXlsx(new Uint8Array(await f.arrayBuffer()));else if(/\\.csv$/i.test(f.name))bulkSheets=bulkReadCsv(new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer()));else throw Error('Gunakan Excel .xlsx atau CSV UTF-8.');el('bulkSheet').replaceChildren(...bulkSheets.map((s,i)=>new Option(s.name,String(i))));el('bulkSheetWrap').hidden=bulkSheets.length<2;await bulkSelectSheet();}catch(e){bulkResetSelection();if(!bulkSheets.length){el('bulkSheet').replaceChildren(new Option('File belum terbaca',''));el('bulkSheetWrap').hidden=true;}retailStatus('bulkStatus','File belum siap: '+e.message);}finally{bulkLock(false);}}\n",
  "function bulkRenderResult(result,source,data){el('bulkSummary').textContent=`${result.added} baru · ${result.updated} diperbarui · ${result.skipped} dilewati · ${result.invalid} bermasalah`;el('bulkResults').replaceChildren();for(const r of result.rows){const tr=document.createElement('tr');const item=data[r.row-1]||{};const info=Object.entries(item).filter(([k,v])=>k!=='sku'&&v!=='').map(([k,v])=>({name:'Nama',color:'Warna',size:'Ukuran',price:'Harga',barcode:'Kode 1',qr:'Kode 2',qty:'Stok awal'}[k]+': '+v)).join(' · ');for(const val of [source[r.row-1],r.sku,info||'—',r.action,r.error||'—']){const td=document.createElement('td');td.textContent=val;tr.append(td);}el('bulkResults').append(tr);}}\n",
  "async function bulkPreview(){if(bulkBusy||!canManageCases())return;bulkInvalidate();bulkLock(true);try{const kind=el('bulkKind').value,mapping={};for(const [k] of bulkFields[kind]){const v=el('bulkCol_'+k)?.value;if(v!==undefined&&v!=='')mapping[k]=Number(v);}const {data,source}=bulkMappedBatch(bulkRows,kind,mapping,Number(el('bulkBatch').value));const args={p_id:retailUUID(),p_kind:kind,p_mode:kind==='opening'?'skip':el('bulkMode').value,p_filename:el('bulkFile').files[0].name,p_rows:data,p_on:kind==='opening'?el('bulkOn').value:null,p_note:kind==='opening'?el('bulkNote').value.trim():null,p_preview:true,p_expected:null};if(kind==='opening'&&(!args.p_on||!args.p_note||args.p_note.length<8))throw Error('Isi tanggal dan catatan pemeriksaan (min. 8 karakter).');const result=await retailRpc('st_bulk_import',args);bulkPrepared={args,result,source};bulkRenderResult(result,source,data);retailStatus('bulkStatus',result.invalid?'Perbaiki semua baris bermasalah, lalu validasi ulang.':'Periksa hasil validasi sebelum menyimpan.');}catch(e){retailStatus('bulkStatus',e.message);}finally{bulkLock(false);}}\n",
  "async function bulkCommit(){if(bulkBusy||!canManageCases()||!bulkPrepared||bulkPrepared.result.invalid||!bulkPrepared.result.added&&!bulkPrepared.result.updated)return;const saved=bulkPrepared;if(!window.confirm(`Simpan ${saved.result.added} data baru dan ${saved.result.updated} perubahan?`))return;bulkLock(true);try{const result=await retailRpc('st_bulk_import',{...saved.args,p_preview:false,p_expected:saved.result.snapshot});bulkInvalidate();bulkRenderResult(result,saved.source,saved.args.p_rows);retailStatus('bulkStatus','Impor tersimpan.'+(bulkRows.length>BULK_BATCH_ROWS+1?' Pilih bagian berikutnya untuk melanjutkan.':'')+' Periksa Google Sheets.');await Promise.all([retailLoadProducts(),retailLoadBalances(),bulkHistory()]);}catch(e){retailStatus('bulkStatus',e.message+' Jika koneksi terputus, coba Simpan lagi dengan pratinjau yang sama; jika data berubah, validasi ulang.');}finally{bulkLock(false);}}\n",
  "async function bulkHistory(){try{const {data,error}=await sb.from('st_import_runs').select('filename,kind,imported_at,imported_by,result').order('imported_at',{ascending:false}).limit(20);if(error)throw Error(error.message);el('bulkHistory').textContent=(data||[]).map(r=>`${niceDate(r.imported_at)} · ${r.filename} · ${r.kind==='opening'?'Stok awal':'Produk'} · ${r.result.added} baru, ${r.result.updated} diperbarui, ${r.result.skipped} dilewati · ${displayPerson(r.imported_by)}`).join('\\n')||'Belum ada impor.';}catch(e){retailStatus('bulkHistory','Riwayat belum tersedia: '+e.message);}}\n",
  "function bulkOpen(){if(!canManageCases()||mustChangePassword)return;el('bulkForm').reset();bulkResetFile();el('bulkOn').value=retailDay();el('bulkOn').max=retailDay();el('bulkOpeningOptions').hidden=true;el('bulkModeWrap').hidden=false;bulkInvalidate();retailStatus('bulkStatus','Pilih file terlebih dahulu.');el('bulkDialog').showModal();bulkHistory();}\n",
  "function bulkTemplate(){const opening=el('bulkKind').value==='opening';StockTraceXlsx.save([{name:opening?'Stok awal':'Produk',rows:opening?[['SKU','Stok awal']]:[['SKU','Nama produk','Warna','Ukuran','Harga','Barcode','QR Code']]}],opening?'Template_Stok_Awal.xlsx':'Template_Produk.xlsx');}\n",
  "async function bulkExport(){if(!canManageCases())return;const b=el('bulkExport');b.disabled=true;try{const [products,codes]=await Promise.all([retailRead('st_products','*',q=>q.order('sku').order('id')),retailRead('st_product_codes','*',q=>q.order('code'))]),map=new Map(),byId=new Map(products.map(p=>[p.id,p.sku]));for(const c of codes){const a=map.get(c.product_id)||[];a.push(c.code);map.set(c.product_id,a);}StockTraceXlsx.save([{name:'Produk',rows:[['SKU','Nama produk','Warna','Ukuran','Harga','Kode 1','Kode 2'],...products.map(p=>[p.sku,p.name,p.color,p.size,Number(p.price),...(map.get(p.id)||[]).slice(0,2)])]},{name:'Semua kode',rows:[['SKU','Kode'],...codes.map(c=>[byId.get(c.product_id),c.code])]}],'StockTrace_Produk.xlsx');}catch(e){await notice('Ekspor gagal',e.message,'error');}finally{b.disabled=false;}}\n",
  "retailBind('bulkOpen','click',bulkOpen);retailBind('bulkExport','click',bulkExport);retailBind('bulkFile','change',bulkLoadFile);retailBind('bulkSheet','change',async()=>{if(bulkBusy)return;bulkLock(true);try{await bulkSelectSheet();}catch(e){bulkResetSelection();retailStatus('bulkStatus','Lembar belum siap: '+e.message);}finally{bulkLock(false);}});retailBind('bulkBatch','change',()=>{bulkInvalidate();retailStatus('bulkStatus','Validasi bagian yang dipilih sebelum menyimpan.');});retailBind('bulkKind','change',bulkBuildMapping);for(const id of ['bulkMode','bulkOn','bulkNote'])retailBind(id,'input',bulkInvalidate);retailBind('bulkTemplate','click',bulkTemplate);retailBind('bulkValidate','click',bulkPreview);retailBind('bulkCommit','click',bulkCommit);retailBind('bulkClose','click',()=>{if(!bulkBusy)el('bulkDialog').close();});retailBind('bulkDialog','cancel',e=>{if(bulkBusy)e.preventDefault();});retailBind('bulkForm','submit',e=>e.preventDefault());\n",
  "\n",
  ";\n",
  "// --- report-center.js ---\n",
  "/* StockTrace: read-only operational reports. Uses existing authenticated client/RLS. */\n",
  "(function(root){\n",
  "'use strict';\n",
  "const kinds={intake:'Penerimaan Barang',sales:'Penjualan',returns:'Retur Pelanggan',inventory:'Persediaan',cases:'Selisih Stok',cashier:'Koreksi Stok Kasir',products:'Master Produk',monthly:'Operasional Bulanan'};\n",
  "const restricted=new Set(['inventory','products','monthly']);\n",
  "const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Makassar',year:'numeric',month:'2-digit',day:'2-digit'});\n",
  "function day(v){if(!v)return '';if(/^\\d{4}-\\d{2}-\\d{2}$/.test(v))return v;const d=new Date(v);if(!Number.isFinite(+d))return '';const p=Object.fromEntries(dayFormat.formatToParts(d).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}\n",
  "function range(from,to){const valid=v=>/^\\d{4}-\\d{2}-\\d{2}$/.test(v)&&day(new Date(v+'T00:00:00+08:00'))===v;if(!valid(from)||!valid(to)||from>to)throw Error('Periode tanggal tidak valid.');const a=new Date(from+'T00:00:00+08:00'),b=new Date(to+'T00:00:00+08:00');if((b-a)/86400000>365)throw Error('Pilih periode maksimal 366 hari.');return {from,to,start:a.toISOString(),end:new Date(+b+86400000).toISOString()};}\n",
  "const inRange=(v,r)=>{const d=day(v);return !!d&&d>=r.from&&d<=r.to;};\n",
  "const num=v=>v==null||v===''?'':Number.isFinite(Number(v))?Number(v):'';\n",
  "const sum=(rows,key)=>rows.reduce((a,x)=>a+Number(x[key]??0),0);\n",
  "const sheet=(name,headers,rows)=>({name,report:true,rows:[headers,...rows]});\n",
  "const label=(v,map)=>map[v]||v||'';\n",
  "const statusReturn={approved:'Disetujui',pending:'Menunggu',rejected:'Ditolak'};\n",
  "const date=v=>v?niceDate(v):'';\n",
  "const person=v=>v?displayPerson(v):'';\n",
  "const group=(rows,key)=>{const m=new Map();for(const x of rows){const k=key(x);if(!m.has(k))m.set(k,[]);m.get(k).push(x);}return m;};\n",
  "function summary(kind,r,metrics,notes=[]){return sheet('Ringkasan',['Keterangan','Nilai'],[['Laporan',kinds[kind]],['Lokasi','Nada Puspita — Pentacity'],['Periode',kind==='products'?'Snapshot saat ekspor':`${r.from} s.d. ${r.to} (WITA)`],['Dibuat',date(new Date().toISOString())],...metrics,...notes.map(n=>['Catatan',n])]);}\n",
  "function intakeReport(d,r){const h=d.intakes||[],i=d.intakeItems||[],b=d.intakeEvidence||[],by=group(i,x=>x.id_intake),hm=new Map(h.map(x=>[x.id_intake,x]));const detail=i.map(x=>[x.id_intake,hm.get(x.id_intake)?.document_no,hm.get(x.id_intake)?.received_on,x.sku,x.product_name,num(x.qty_document),num(x.qty_received),num(x.qty_rejected),num(x.qty_accepted),num(x.qty_accepted_difference),num(x.qty_difference),x.reject_reason]);const metrics=[['Dokumen penerimaan',h.length],['Jumlah sesuai dokumen',sum(i,'qty_document')],['Jumlah datang',sum(i,'qty_received')],['Jumlah reject',sum(i,'qty_rejected')],['Diterima layak jual',sum(i,'qty_accepted')]];const headers=['ID Penerimaan','No Dokumen','Tanggal Terima','SKU','Produk','Qty Dokumen','Qty Datang','Qty Reject','Qty Layak','Selisih Layak','Selisih Fisik','Alasan Reject'];return [summary('intake',r,metrics,['Berdasarkan tanggal terima; data arsip tidak disertakan.']),sheet('Penerimaan',['ID Penerimaan','No Dokumen','Tanggal Terima','Pengirim','Pembuat','Qty Datang','Qty Reject','Qty Layak','Catatan'],h.map(x=>[x.id_intake,x.document_no,x.received_on,x.supplier,person(x.created_by),sum(by.get(x.id_intake)||[],'qty_received'),sum(by.get(x.id_intake)||[],'qty_rejected'),sum(by.get(x.id_intake)||[],'qty_accepted'),x.note])),sheet('Detail Barang',headers,detail),sheet('Barang Reject',headers,detail.filter(x=>x[7]>0)),sheet('Bukti',['ID Penerimaan','No Dokumen','Jenis Bukti','Nama Berkas','URL Drive','Pengunggah','Waktu Unggah'],b.map(x=>[x.id_intake,hm.get(x.id_intake)?.document_no,x.evidence_type,x.nama_file_asli,x.drive_view_url,person(x.uploaded_by),date(x.waktu_unggah)]))];}\n",
  "function salesReport(d,r){const sales=d.sales||[],active=sales.filter(s=>!s.voided_at),items=active.flatMap(s=>(s.st_sale_items||[]).map(i=>({s,i,qty:Number(i.qty),gross:Number(i.qty)*Number(i.unit_price),discount:Number(i.discount)})));const totals=list=>[sum(list,'qty'),sum(list,'gross'),sum(list,'discount'),sum(list,'gross')-sum(list,'discount')];const t=totals(items),hdr=['Transaksi','Qty Terjual','Omzet Kotor (Rp)','Diskon (Rp)','Penjualan Setelah Diskon (Rp)'];const salesGroup=(key,display)=>[...group(active,key)].map(([k,ss])=>{const ids=new Set(ss.map(s=>s.id));return [display(k,ss),ss.length,...totals(items.filter(x=>ids.has(x.s.id)))];});return [summary('sales',r,[['Transaksi aktif',active.length],['Transaksi batal',sales.length-active.length],...['Qty terjual','Omzet kotor (Rp)','Diskon (Rp)','Penjualan setelah diskon (Rp)'].map((k,i)=>[k,t[i]])],['Penjualan menurut tanggal transaksi. Refund tidak dikurangkan di sini; lihat laporan retur menurut tanggal keputusan. Rekap riwayat Penjualan & Retur menggunakan bulan transaksi awal.','Batal dikeluarkan berdasarkan status terkini.']),sheet('Rekap Harian',['Tanggal',...hdr],salesGroup(s=>day(s.created_at),k=>k).sort((a,b)=>a[0].localeCompare(b[0]))),sheet('Rekap Sales',['Sales',...hdr],salesGroup(s=>s.seller,(_,ss)=>ss[0].seller_name)),sheet('Detail Transaksi',['No Transaksi','Struk POS','Waktu WITA','Sales','Operator','SKU','Produk','Warna','Ukuran','Qty','Harga Satuan (Rp)','Diskon (Rp)','Penjualan Setelah Diskon (Rp)','Status','Alasan Batal'],sales.flatMap(s=>(s.st_sale_items||[]).map(i=>[s.receipt,s.pos_receipt,date(s.created_at),s.seller_name,person(s.created_by),i.sku,i.name,i.color,i.size,num(i.qty),num(i.unit_price),num(i.discount),s.voided_at?'':Number(i.qty)*Number(i.unit_price)-Number(i.discount),s.voided_at?'Batal':'Aktif',s.void_reason]))),sheet('Produk Terjual',['SKU','Produk','Qty Terjual','Omzet Kotor (Rp)','Diskon (Rp)','Penjualan Setelah Diskon (Rp)'],[...group(items,x=>x.i.sku)].map(([k,x])=>[k,x[0].i.name,...totals(x)]))];}\n",
  "function returnReport(d,r){const all=(d.returns||[]).filter(x=>x.st_sale_items?.st_sales),approved=all.filter(x=>x.status==='approved'&&inRange(x.decided_at,r)&&!x.st_sale_items.st_sales.voided_at),requested=all.filter(x=>inRange(x.created_at,r));const hdr=['ID Retur','No Transaksi','Struk POS','Tanggal Transaksi','Sales Awal','SKU','Produk','Qty','Kondisi','Jenis','Alasan','Status','Nilai Retur (Rp)','Diajukan WITA','Diputuskan WITA','Pemohon','Penyetuju','Catatan','Status Transaksi Awal'];const row=x=>{const i=x.st_sale_items,s=i.st_sales;return [x.id,s.receipt,s.pos_receipt,date(s.created_at),s.seller_name,i.sku,i.name,num(x.qty),label(x.condition,{layak:'Layak jual',reject:'Reject'}),label(x.kind,{refund:'Refund',exchange:'Tukar barang'}),x.reason,label(x.status,statusReturn),num(x.refund),date(x.created_at),date(x.decided_at),person(x.requested_by),person(x.decided_by),x.decision_note,s.voided_at?'Batal':'Aktif'];};return [summary('returns',r,[['Pengajuan dalam periode',requested.length],['Retur disetujui dalam periode (transaksi aktif)',approved.length],['Qty retur disetujui',sum(approved,'qty')],['Nilai retur disetujui (Rp)',sum(approved,'refund')]],['Retur masuk laporan jika diajukan atau diputuskan dalam periode, termasuk transaksi awal bulan lain.','Refund dan penukaran dipisah; nilai retur mengikuti nilai tercatat pada sistem, bukan otomatis arus kas.']),sheet('Refund',hdr,approved.filter(x=>x.kind==='refund').map(row)),sheet('Penukaran',hdr,approved.filter(x=>x.kind==='exchange').map(row)),sheet('Status Persetujuan',hdr,all.map(row))];}\n",
  "function casesReport(d,r){const c=d.cases||[],e=d.caseEvidence||[],logs=d.caseLogs||[],p=d.progress||[];return [summary('cases',r,[['Total kasus',c.length],['Selesai',c.filter(x=>x.status_kasus==='Selesai').length],['Belum selesai',c.filter(x=>x.status_kasus!=='Selesai').length],['Tingkat penyelesaian',c.length?(100*c.filter(x=>x.status_kasus==='Selesai').length/c.length).toFixed(2)+'%':'Tidak ada kasus']],['Kasus menurut waktu dibuat; status dan riwayat terkait saat ekspor.']),sheet('Detail Kasus',['ID Kasus','Tanggal WITA','SKU','Produk','Stok Sistem','Stok Fisik','Selisih','Dugaan Penyebab','Kronologi','Status','Pelapor','PIC','Waktu Penugasan PIC'],c.map(x=>[x.id_kasus,date(x.created_at),x.sku_produk,x.nama_produk,num(x.stok_sistem),num(x.stok_fisik),num(x.selisih),x.dugaan_penyebab,x.kronologi,x.status_kasus,person(x.id_pelapor),x.pic_nama,date(x.pic_ditetapkan_pada)])),sheet('Tindak Lanjut',['ID Kasus','PIC','Status Kasus','Progres','Catatan Progres','Diperbarui Oleh','Waktu Pembaruan'],c.map(x=>{const t=p.find(y=>y.id_kasus===x.id_kasus)||{};return [x.id_kasus,x.pic_nama,x.status_kasus,t.progress_status||'Belum dicatat',t.progress_note,person(t.updated_by),date(t.updated_at)];})),sheet('Bukti',['ID Kasus','Nama Berkas','URL Drive','Pengunggah','Waktu Unggah'],e.map(x=>[x.id_kasus,x.nama_file_asli,x.drive_view_url,person(x.uploaded_by),date(x.waktu_unggah)])),sheet('Riwayat',['ID Kasus','Aksi','Catatan','Pengguna','Waktu WITA'],logs.map(x=>[x.id_kasus,x.aksi,x.catatan,person(x.id_user),date(x.waktu_aksi)]))];}\n",
  "function cashierReport(d,r){const c=d.cashier||[];return [summary('cashier',r,[['Jumlah permintaan',c.length],['Selesai dikonfirmasi',c.filter(x=>x.status_request==='Selesai (Dikonfirmasi)').length],['Belum selesai',c.filter(x=>x.status_request!=='Selesai (Dikonfirmasi)').length]],['Menurut tanggal pengajuan; status terkini. Koreksi resmi tetap di sistem kasir.']),sheet('Permintaan Koreksi',['ID Permintaan','SKU','Produk','Stok Sistem','Stok Fisik','Selisih','Alasan','Status','ID Kasus','ID Penerimaan','Pemohon','Dibuat WITA','Diperbarui WITA'],c.map(x=>[x.id_request,x.sku,x.product_name,num(x.qty_system),num(x.qty_physical),num(x.qty_difference),x.reason,x.status_request,x.id_kasus,x.id_intake,person(x.created_by),date(x.created_at),date(x.updated_at)])),sheet('Riwayat Tindak Lanjut',['ID Permintaan','Aksi','Catatan','Pengguna','Waktu WITA'],(d.cashierLogs||[]).map(x=>[x.id_request,x.action,x.note,person(x.id_user),date(x.created_at)]))];}\n",
  "function productsReport(d,r){const p=d.products||[],c=d.codes||[],m=new Map(p.map(x=>[x.id,x]));return [summary('products',r,[['Produk',p.length],['Kode produk',c.length]],['Daftar master saat ekspor; filter periode tidak berlaku.']),sheet('Daftar Produk',['SKU','Produk','Warna','Ukuran','Harga Jual (Rp)','Pembuat','Dibuat WITA','Pengubah','Diperbarui WITA'],p.map(x=>[x.sku,x.name,x.color,x.size,num(x.price),person(x.created_by),date(x.created_at),person(x.updated_by),date(x.updated_at)])),sheet('Kode Produk',['SKU','Produk','Kode','Pembuat','Waktu WITA'],c.map(x=>[m.get(x.product_id)?.sku,m.get(x.product_id)?.name,String(x.code),person(x.created_by),date(x.created_at)]))];}\n",
  "function inventoryReport(d,r){const m=new Map();const get=(sku,name)=>{const k=String(sku).trim().toUpperCase();if(!m.has(k))m.set(k,{sku:k,name,received:0,reject:0,sold:0,good:0,bad:0});return m.get(k);};for(const i of d.intakeItems||[]){const x=get(i.sku,i.product_name);x.received+=Number(i.qty_accepted);x.reject+=Number(i.qty_rejected);}for(const s of d.sales||[])if(!s.voided_at)for(const i of s.st_sale_items||[])get(i.sku,i.name).sold+=Number(i.qty);for(const t of d.returns||[]){const i=t.st_sale_items;if(!i?.st_sales||i.st_sales.voided_at||t.status!=='approved'||!inRange(t.decided_at,r))continue;get(i.sku,i.name)[t.condition==='layak'?'good':'bad']+=Number(t.qty);}const rows=[...m.values()].sort((a,b)=>a.sku.localeCompare(b.sku));const b=d.balances||[];return [summary('inventory',r,[['SKU bergerak',rows.length],['Masuk layak',sum(rows,'received')],['Terjual',sum(rows,'sold')],['Retur layak disetujui',sum(rows,'good')]],['Pergerakan mengikuti periode; saldo dan estimasi adalah snapshot saat ekspor, bukan saldo akhir historis.','Estimasi bukan stok resmi; kosong berarti saldo awal belum terverifikasi.']),sheet('Pergerakan Barang',['SKU','Produk','Masuk Layak','Reject Penerimaan','Terjual','Retur Layak','Retur Reject','Perubahan Stok'],rows.map(x=>[x.sku,x.name,x.received,x.reject,x.sold,x.good,x.bad,x.received-x.sold+x.good])),sheet('Saldo Awal',['SKU','Produk','Tanggal Saldo Awal','Qty Awal','Waktu Verifikasi'],b.map(x=>[x.sku,x.name,x.opening_on,num(x.opening_qty),date(x.verified_at)])),sheet('Estimasi Stok Saat Ekspor',['SKU','Produk','Qty Awal','Masuk Sejak Saldo','Terjual Sejak Saldo','Retur Layak Sejak Saldo','Estimasi Stok'],b.map(x=>[x.sku,x.name,num(x.opening_qty),num(x.received),num(x.sold),num(x.returned_good),num(x.estimated_qty)]))];}\n",
  "const builders={intake:intakeReport,sales:salesReport,returns:returnReport,inventory:inventoryReport,cases:casesReport,cashier:cashierReport,products:productsReport};\n",
  "function build(kind,d,r){if(kind!=='monthly'){if(!builders[kind])throw Error('Jenis laporan tidak valid.');return builders[kind](d,r);}const keys=['intake','sales','returns','inventory','cases','cashier'];const all=keys.map(k=>[k,builders[k](d,r)]);const metrics=all.flatMap(([k,s])=>s[0].rows.slice(5).filter(x=>x[0]!=='Catatan').map(x=>[kinds[k]+' — '+x[0],x[1]]));return [summary('monthly',r,metrics,['Rekap lintas modul menurut tanggal peristiwa masing-masing. Bukan laporan keuangan resmi.','Rincian lengkap dapat diunduh dari laporan masing-masing modul.']),...all.map(([k,s])=>({...s[0],name:kinds[k].slice(0,31)}))];}\n",
  "async function children(table,key,ids,order,active=false){const out=[];for(let n=0;n<ids.length;n+=80){const rows=await retailRead(table,'*',q=>{q=q.in(key,ids.slice(n,n+80));if(active)q=q.is('deleted_at',null);for(const k of order)q=q.order(k);return q;});out.push(...rows);if(out.length>20000)throw Error('Data detail terlalu banyak; pendekkan periode.');}return out;}\n",
  "async function collect(kind,r){const d={},needed=k=>kind===k||kind==='monthly'||(kind==='inventory'&&['intake','sales','returns'].includes(k));const bounded=(q,col)=>q.gte(col,r.start).lt(col,r.end);if(needed('intake')){d.intakes=await retailRead('stocktrace_intakes','*',q=>q.is('deleted_at',null).gte('received_on',r.from).lte('received_on',r.to).order('received_on').order('id_intake'));const ids=d.intakes.map(x=>x.id_intake);d.intakeItems=await children('stocktrace_intake_items','id_intake',ids,['id_item'],true);if(kind==='intake')d.intakeEvidence=await children('stocktrace_intake_evidence','id_intake',ids,['id_file'],true);}\n",
  "if(needed('sales')){d.sales=await retailRead('st_sales','*',q=>bounded(q,'created_at').order('created_at').order('id'));const items=await children('st_sale_items','sale_id',d.sales.map(x=>x.id),['id']);const by=group(items,x=>x.sale_id);d.sales.forEach(x=>x.st_sale_items=by.get(x.id)||[]);}\n",
  "if(needed('returns')){const cols='*,st_sale_items!inner(sku,name,st_sales!inner(id,receipt,pos_receipt,seller_name,created_at,voided_at))';const read=col=>retailRead('st_returns',cols,q=>bounded(q,col).order(col).order('id'));const [a,b]=await Promise.all([read('created_at'),read('decided_at')]);d.returns=[...new Map([...a,...b].map(x=>[x.id,x])).values()];}\n",
  "if(needed('cases')){d.cases=await retailRead('cases','*',q=>bounded(q,'created_at').is('deleted_at',null).order('created_at').order('id_kasus'));if(kind==='cases'){const ids=d.cases.map(x=>x.id_kasus);[d.caseEvidence,d.caseLogs,d.progress]=await Promise.all([children('evidence_files','id_kasus',ids,['id_file'],true),children('case_logs','id_kasus',ids,['waktu_aksi','id_log']),children('stocktrace_pic_progress','id_kasus',ids,['id_kasus'])]);}}\n",
  "if(needed('cashier')){d.cashier=await retailRead('stocktrace_cashier_requests','*',q=>bounded(q,'created_at').is('deleted_at',null).order('created_at').order('id_request'));if(kind==='cashier')d.cashierLogs=await children('stocktrace_cashier_logs','id_request',d.cashier.map(x=>x.id_request),['id_log']);}\n",
  "if(needed('inventory'))d.balances=await retailRpc('st_estimated_balances',{});\n",
  "if(kind==='products'){d.products=await retailRead('st_products','*',q=>q.order('sku').order('id'));d.codes=await retailRead('st_product_codes','*',q=>q.order('code'));}return d;}\n",
  "async function download(){const btn=el('reportCenterDownload'),status=el('reportCenterStatus'),kind=el('reportCenterKind').value;if(btn.disabled)return;btn.disabled=true;try{if(!activeUser||mustChangePassword)throw Error('Masuk terlebih dahulu.');if(!Object.hasOwn(kinds,kind)||restricted.has(kind)&&!canManageCases())throw Error('Akses laporan dibatasi.');const uid=activeUser.id;const r=kind==='products'?range(retailDay(),retailDay()):range(el('reportCenterFrom').value,el('reportCenterTo').value);if(kind==='monthly'&&(r.from.slice(0,7)!==r.to.slice(0,7)||!r.from.endsWith('-01')))throw Error('Laporan bulanan dimulai tanggal 1 dan berakhir dalam bulan yang sama.');status.textContent='Mengambil data terbaru…';const d=await collect(kind,r);if(!activeUser||activeUser.id!==uid||mustChangePassword||restricted.has(kind)&&!canManageCases())throw Error('Sesi atau hak akses berubah.');const sheets=build(kind,d,r);sheets[0].rows.splice(5,0,['Cakupan akses',canManageCases()?'Leader — data yang diizinkan RLS':'Staff — data yang diizinkan RLS']);const name=`StockTrace_${kind}_${kind==='products'?retailDay():r.from+'_'+r.to}`;StockTraceXlsx.save(sheets,name+'.xlsx');status.textContent='File disiapkan. Periksa folder unduhan.';}catch(e){status.textContent='Ekspor gagal: '+e.message;}finally{btn.disabled=false;}}\n",
  "function refresh(){const kind=el('reportCenterKind');if(!kind)return;for(const o of kind.options)o.disabled=restricted.has(o.value)&&!canManageCases();if(kind.selectedOptions[0]?.disabled)kind.value='intake';const dateOff=kind.value==='products';el('reportCenterFrom').disabled=dateOff;el('reportCenterTo').disabled=dateOff;el('reportCenterHint').textContent=kind.value==='inventory'?'Pergerakan sesuai periode; estimasi dan saldo awal adalah snapshot saat ekspor.':kind.value==='monthly'?'Mulai tanggal 1 sampai akhir periode dalam bulan yang sama. XLSX saja.':kind.value==='products'?'Snapshot master saat ekspor.': kind.value==='sales'?'Penjualan setelah diskon, sebelum retur. Rekap riwayat Penjualan & Retur memakai bulan transaksi awal.':kind.value==='returns'?'Pengajuan atau keputusan pada periode ini; nilai retur disetujui berdasarkan tanggal keputusan.':'Excel memuat seluruh worksheet laporan.';}\n",
  "root.StockTraceReportCenter={build,range,day,collect,refresh};\n",
  "if(typeof document!=='undefined'){el('reportCenterFrom').value=retailDay().slice(0,7)+'-01';el('reportCenterTo').value=retailDay();el('reportCenterKind').addEventListener('change',refresh);el('reportCenterDownload').addEventListener('click',download);}\n",
  "})(globalThis);\n",
  "\n",
].join('');

// ===== Public asset: assets/public.css =====
const asset_6 = [
  "/* StockTrace public information pages — independent of the logged-in app. */\n",
  ":root { color-scheme: light; --navy:#111e34;--navy2:#192b46;--blue:#386bc6;--ink:#20304c;--muted:#62718a;--line:#e3e8f1;--soft:#f5f7fb;--white:#ffffff; }\n",
  "*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;color:var(--ink);background:var(--soft);font-family:Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif;line-height:1.65}a{color:#245dc0}a:hover{text-decoration:none}a:focus-visible,button:focus-visible{outline:3px solid #87aef3;outline-offset:3px}.wrap{max-width:1060px;margin:0 auto;padding:0 25px}.topbar{background:var(--navy);color:#fff}.top-inner{display:flex;justify-content:space-between;align-items:center;gap:18px;min-height:76px}.brand{color:#fff;text-decoration:none;font-size:20px;font-weight:750;display:flex;align-items:center;gap:11px;letter-spacing:-.6px}.symbol{display:inline-grid;place-items:center;width:36px;height:36px;border:1px solid #6383ba;border-radius:10px;background:#233b62;color:#dfe9fb;font-weight:800}.nav{display:flex;gap:22px;flex-wrap:wrap;align-items:center}.nav a{color:#dfe8f7;font-size:14px;text-decoration:none}.nav a:hover{text-decoration:underline}.nav .signin{border:1px solid #8a9dbb;padding:7px 13px;border-radius:9px}.hero{background:linear-gradient(120deg,var(--navy) 0%,#253b61 100%);color:white;padding:76px 0 82px}.eyebrow{font-size:12px;letter-spacing:.13em;text-transform:uppercase;font-weight:700;color:#c6d9ff}.hero h1{font-size:clamp(2rem,4.5vw,3.45rem);line-height:1.13;letter-spacing:-.04em;max-width:830px;margin:14px 0 19px}.hero p{max-width:700px;color:#d7e3f6;font-size:17px}.actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:26px}.button{display:inline-block;background:white;color:#1a2d50;font-weight:700;padding:11px 18px;border-radius:10px;text-decoration:none}.button-alt{background:transparent;border:1px solid #839ec4;color:white}.content{padding:44px 0 80px}.section{margin:0 0 36px}.section h2{font-size:23px;line-height:1.25;margin:0 0 13px;letter-spacing:-.02em}.cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin:22px 0}.card{background:white;padding:24px;border:1px solid var(--line);border-radius:14px;box-shadow:0 2px 10px rgba(21,42,75,.025)}.card h3{margin:0 0 9px;font-size:18px;line-height:1.3}.card p{margin:0;color:var(--muted);font-size:14px}.copy{max-width:840px}.copy p,.copy li{color:#475973}.copy ul{padding-left:22px}.meta{color:var(--muted);font-size:13px}.notice{background:#eaf1fb;border-left:4px solid #5c82bc;padding:16px 20px;border-radius:8px;margin:24px 0}.notice p{margin:0;color:#30496e}.doc{background:#fff;border:1px solid var(--line);border-radius:16px;padding:clamp(22px,4vw,48px);max-width:940px;margin:auto}.doc h1{font-size:clamp(28px,4vw,38px);line-height:1.2;letter-spacing:-.03em;margin:0 0 12px}.doc h2{font-size:21px;margin:32px 0 10px;line-height:1.3}.doc h3{font-size:16px;margin:20px 0 9px}.doc p,.doc li{color:#44556e}.doc p{margin:10px 0 14px}.doc ul{padding-left:23px}.doc a{word-break:break-word}.footer{background:var(--navy);color:#cbd6e8;padding:28px 0;font-size:13px}.footer-inner{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;flex-wrap:wrap}.footer a{color:#dce8fb;margin-right:16px;text-decoration:none}.footer a:hover{text-decoration:underline}.tiny{color:#9fb4d0;margin-top:5px;max-width:640px}.skip{position:absolute;left:-9999px;top:0;background:white;padding:10px;z-index:10}.skip:focus{left:12px;top:12px}@media(max-width:720px){.top-inner{padding-top:17px;padding-bottom:17px;align-items:flex-start;flex-direction:column}.hero{padding:52px 0 56px}.cards{grid-template-columns:1fr}.nav{gap:15px}}\n",
].join('');


const apiRoutes = new Map([
  ['/api/account-password', handler_account_password],
  ['/api/drive-delete', handler_drive_delete],
  ['/api/drive-upload', handler_drive_upload],
  ['/api/evidence', handler_evidence],
  ['/api/id-login', handler_id_login],
  ['/api/integration-health', handler_integration_health],
  ['/api/public-config', handler_public_config],
  ['/api/report-docx', handler_report_docx],
  ['/api/report-download', handler_report_download],
  ['/api/sheets-sync', handler_sheets_sync],
  ['/api/upload', handler_upload],
]);

const publicRoutes = new Map([
  ["/login.html", [asset_0, "text/html; charset=utf-8"]],
  ["/about.html", [asset_1, "text/html; charset=utf-8"]],
  ["/privacy.html", [asset_2, "text/html; charset=utf-8"]],
  ["/terms.html", [asset_3, "text/html; charset=utf-8"]],
  ["/assets/style.css", [asset_4, "text/css; charset=utf-8"]],
  ["/assets/app-bundle.js", [asset_5, "text/javascript; charset=utf-8"]],
  ["/assets/public.css", [asset_6, "text/css; charset=utf-8"]],
  ["/assets/pages/about.html", [asset_1, "text/html; charset=utf-8"]],
  ["/assets/pages/privacy.html", [asset_2, "text/html; charset=utf-8"]],
  ["/assets/pages/terms.html", [asset_3, "text/html; charset=utf-8"]],
]);


// Section 4: explicit, allowlisted routing. Never return server source or arbitrary files.
const aliases = new Map([...apiRoutes.keys(), ...publicRoutes.keys()].map((path, i) => [`st${i+1}`, path]));
const noStore = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const notFound = () => Response.json({error:'Not found'}, {status:404,headers:noStore});
const router = {
  async fetch(request) {
    const url = new URL(request.url);
    let path = url.pathname;
    // Vercel rewrite may preserve the original pathname or expose the destination.
    if (path === '/api/router') {
      const keys = url.searchParams.getAll('__st_route');
      if (keys.length !== 1 || !aliases.has(keys[0])) return notFound();
      path = aliases.get(keys[0]);
    }
    if (publicRoutes.has(path)) {
      if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers:{...noStore,Allow:'GET, HEAD'}});
      const [body,type] = publicRoutes.get(path);
      const cache = type.startsWith('text/html')?'no-store':'public, max-age=300, s-maxage=600';
      return new Response(request.method==='HEAD'?null:body,{headers:{'Content-Type':type,'Cache-Control':cache,'X-Content-Type-Options':'nosniff'}});
    }
    if (!apiRoutes.has(path)) return notFound();
    // Each module retains its original authentication, validation and authorization.
    return apiRoutes.get(path).fetch(request);
  }
};
export default router;

// Section 5: offline smoke checks (run via npm test; not invoked during deployment).
export async function selfTest() {
  const {default:assert}=await import('node:assert/strict');
  const {readFile}=await import('node:fs/promises');
  const config=JSON.parse(await readFile(new URL('../vercel.json',import.meta.url),'utf8'));
  const handler=router;
  const origin='https://stocktrace-test.invalid';
  const request=(path,method='GET')=>new Request(origin+path,{method});
  let checks=0;
  for(const [path,[content,type]] of publicRoutes) {
    const r=await handler.fetch(request(path)); assert.equal(r.status,200); assert.equal(await r.text(),content);assert.equal(r.headers.get('content-type'),type);checks++;
    const h=await handler.fetch(request(path,'HEAD'));assert.equal(h.status,200);assert.equal(await h.text(),'');checks++;
    const p=await handler.fetch(request(path,'POST'));assert.equal(p.status,405);checks++;
  }
  for(const rewrite of config.rewrites) {
    const path=rewrite.source;
    assert.ok(apiRoutes.has(path)||publicRoutes.has(path));
    const marker=new URL(origin+rewrite.destination).searchParams.get('__st_route');assert.equal(aliases.get(marker),path);checks++;
    if(publicRoutes.has(path)) { const r=await handler.fetch(request(rewrite.destination));assert.equal(await r.text(),publicRoutes.get(path)[0]);checks++; }
  }
  assert.equal(config.rewrites.length,apiRoutes.size+publicRoutes.size);checks++;
  for(const path of ['/api/router','/api/router?__st_route=bad','/api/router?__st_route=st1&__st_route=st2','/api/unknown','/api/router.mjs','/package.json','/sql/reset.sql']) {assert.equal((await handler.fetch(request(path))).status,404);checks++;}
  for(const path of ['/api/id-login','/api/account-password','/api/sheets-sync','/api/report-docx','/api/public-config','/api/integration-health']) {
    const method=path==='/api/account-password'?'DELETE':['/api/public-config','/api/integration-health'].includes(path)?'POST':'GET';
    assert.equal((await handler.fetch(request(path,method))).status,405);checks++;
  }
  const index=await readFile(new URL('../index.html',import.meta.url),'utf8');
  assert.match(index,/id="retailBackToReports"/); assert.match(index,/id="reportCenterDownload"/); assert.doesNotMatch(index,/CSV \(Excel Indonesia\)|CSV \(koma\)/);checks++;
  assert.match(index,/id="retailSalesHistoryTitle"[^>]*>[^<]*<\/h2><button[^>]*id="retailBackToReports"[^>]* hidden /); checks++;
  assert.match(asset_4,/#retailBackToReports\[hidden\]\{display:none!important\}/); assert.doesNotMatch(asset_4,/\.st-sales-navigation\{/); checks++;
  const show=asset_5.slice(asset_5.indexOf('let salesReportReturn=null;'),asset_5.indexOf('async function checkAuth(){'));
  const nav=asset_5.slice(asset_5.indexOf('function reportScroller(){'),asset_5.indexOf('function retailLoadSellerOptions(){'));
  const nodes=new Map(), frames=[], scroller={scrollTop:0};
  const el=id=>{if(!nodes.has(id)){const flags=new Set(id==='view-reports'?[]:['hidden']); nodes.set(id,{hidden:true,classList:{contains:k=>flags.has(k),toggle:(k,v)=>v?flags.add(k):flags.delete(k)},querySelector:()=>el('archive-button'),focus(){this.focused=true;},scrollIntoView(){this.scrolled=true;}});}return nodes.get(id);};
  const context={el,canManageCases:()=>true,mustChangePassword:false,activeUser:null,document:{querySelector:()=>scroller,querySelectorAll:()=>[]},requestAnimationFrame:fn=>frames.push(fn),v21SelectedCashier:null};
  // Create the lexical state and functions once in a persistent VM context.
  const {createContext,runInContext}=await import('node:vm'); const vm=createContext(context); const run=code=>runInContext(code,vm);
  run(show+'\n'+nav);
  run("showView('sales')"); assert.equal(el('retailBackToReports').hidden,true); checks++;
  run("showView('reports')"); scroller.scrollTop=321; run('openSalesHistory()'); frames.splice(0).forEach(fn=>fn()); assert.equal(el('retailBackToReports').hidden,false); assert.equal(el('retailBackToReports').focused,true); assert.equal(el('retailSalesHistoryTitle').scrolled,true); checks++;
  run('returnToReports()'); frames.splice(0).forEach(fn=>fn()); assert.equal(el('retailBackToReports').hidden,true); assert.equal(scroller.scrollTop,321); assert.equal(el('reportSalesShortcut').focused,true); checks++;
  run('openSalesHistory()'); run("showView('sales')"); frames.splice(0).forEach(fn=>fn()); assert.equal(el('retailBackToReports').hidden,true); assert.equal(scroller.scrollTop,0); checks++;
  run("showView('reports');openSalesHistory();showView('dashboard');showView('sales')"); frames.splice(0).forEach(fn=>fn()); assert.equal(el('retailBackToReports').hidden,true); checks++;
  run("showView('reports');mustChangePassword=true;openSalesHistory()"); assert.equal(el('retailBackToReports').hidden,true); checks++;
  console.log(`${checks} compact routing, asset and navigation checks passed.`);
}
